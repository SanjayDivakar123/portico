import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import selfsigned from 'selfsigned';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { readJson, writeJson } from './util.js';
import { buildMcpServer } from './tools.js';
import { SyncError } from './sync.js';

const MAX_BODY = 1024 * 1024;
export const spkiPin = (cert) => crypto.createHash('sha256').update(new crypto.X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');

export async function loadIdentity(file) {
  const old = readJson(file, null);
  if (old?.key && old?.cert) return { ...old, pin: spkiPin(old.cert) };
  const pem = await selfsigned.generate([{ name: 'commonName', value: 'portico-browser' }], {
    keyType: 'ec', curve: 'P-256', algorithm: 'sha256', notAfterDate: new Date(Date.now() + 10 * 365 * 864e5) });
  const made = { key: pem.private, cert: pem.cert };
  writeJson(file, made);
  return { ...made, pin: spkiPin(made.cert) };
}

/**
 * Three listeners share one handler:
 *   http  127.0.0.1:port      for MCP clients on this Mac
 *   https 127.0.0.1:port+1    for the connector on this Mac
 *   https <address>:port+1    for other computers. Off until the user turns it on. Never 0.0.0.0.
 * Everything except pairing needs an agent token. Pairing needs a live one-time code.
 */
export class AgentServer extends EventEmitter {
  #servers = new Map(); #live = new Map(); #pairHits = [];
  constructor({ registry, tasks, activity, broker, driver, redactor, dir, connectorFile, port = 7810 }) {
    super(); Object.assign(this, { registry, tasks, activity, broker, driver, redactor, dir, connectorFile, port });
    registry.on('revoked', (a) => { for (const res of this.#live.get(a.id) ?? []) res.destroy(); });
  }
  async start() {
    this.identity = await loadIdentity(path.join(this.dir, 'server-identity.json'));
    this.usual = this.port; // agents and other Macs were told this one
    for (let i = 0, wait = 0; i < 20; i++) {
      try {
        await this.#listen('http', '127.0.0.1', this.port);
        await this.#listen('local', '127.0.0.1', this.port + 1);
        return;
      } catch (e) {
        await this.#close('http'); await this.#close('local');
        if (e.code !== 'EADDRINUSE') throw e;
        if (i === 0 && wait++ < 4) { i--; await new Promise((r) => setTimeout(r, 400)); continue; } // the copy that is just closing
        this.port += 2;
      }
    }
    throw new Error('No free port for the agent server.');
  }
  /** Running on a stand-in port? Go back to the usual one as soon as it is free, so that what is paired finds this browser again. */
  async reclaim() {
    if (this.port === this.usual || this.moving) return false; this.moving = true;
    const free = (p) => new Promise((ok) => { const s = http.createServer().once('error', () => ok(false)); s.listen(p, '127.0.0.1', () => s.close(() => ok(true))); });
    try {
      if (!await free(this.usual) || !await free(this.usual + 1)) return false; const now = this.port, remote = this.remote; await this.stop(); this.remote = null;
      try { this.port = this.usual; await this.#listen('http', '127.0.0.1', this.port); await this.#listen('local', '127.0.0.1', this.port + 1); } catch { await this.stop(); this.port = now; await this.#listen('http', '127.0.0.1', now); await this.#listen('local', '127.0.0.1', now + 1); }
      if (remote) await this.setRemote(remote).catch(() => {}); this.emit('change'); return this.port === this.usual;
    } finally { this.moving = false; }
  }
  async setRemote(address) {
    await this.#close('remote');
    this.remote = null;
    if (address) {
      if (['0.0.0.0', '::', ''].includes(address)) throw new Error('Pick one network address.');
      await this.#listen('remote', address, this.port + 1);
      this.remote = address;
    }
    this.emit('change');
  }
  async stop() { for (const k of [...this.#servers.keys()]) await this.#close(k); }

  #listen(key, host, port) {
    const allowed = new Set([`${host.includes(':') ? `[${host}]` : host}:${port}`]);
    if (host === '127.0.0.1') allowed.add(`localhost:${port}`);
    const handler = (req, res) => this.#handle(req, res, allowed).catch(() => { if (!res.headersSent) this.#send(res, 500, { error: 'internal' }); else res.destroy(); });
    const s = key === 'http' ? http.createServer(handler) : https.createServer({ key: this.identity.key, cert: this.identity.cert, minVersion: 'TLSv1.2' }, handler);
    s.maxHeadersCount = 50; s.headersTimeout = 10_000; s.requestTimeout = 20_000; s.maxConnections = 200;
    return new Promise((resolve, reject) => {
      s.once('error', reject);
      s.listen(port, host, () => { s.off('error', reject); s.on('error', () => {}); this.#servers.set(key, s); resolve(); });
    });
  }
  #close(key) {
    const s = this.#servers.get(key);
    if (!s) return Promise.resolve();
    this.#servers.delete(key);
    return new Promise((r) => { s.close(() => r()); s.closeAllConnections(); });
  }

  #send(res, status, obj, headers = {}) {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
    res.end(JSON.stringify(obj));
  }
  async #body(req, max) {
    const parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > max) throw Object.assign(new Error('too large'), { status: 413 }); parts.push(c); }
    return JSON.parse(Buffer.concat(parts).toString('utf8') || 'null');
  }
  #pairAllowed() {
    const now = Date.now();
    this.#pairHits = this.#pairHits.filter((t) => now - t < 60_000);
    return this.#pairHits.length < 30 && this.#pairHits.push(now);
  }

  async #handle(req, res, allowed) {
    // A web page (including one using DNS rebinding) always sends one of these; agents never do.
    if (!allowed.has(String(req.headers.host).toLowerCase())) return this.#send(res, 421, { error: 'wrong_host' });
    if (req.headers.origin !== undefined || req.headers['sec-fetch-site'] !== undefined || req.headers.referer !== undefined) return this.#send(res, 403, { error: 'browser_requests_refused' });

    const url = req.url.split('?')[0];
    const addr = req.socket.remoteAddress ?? '';
    if (url === '/pair' && req.method === 'POST') {
      if (!this.#pairAllowed()) return this.#send(res, 429, { error: 'slow_down' });
      let body; try { body = await this.#body(req, 4096); } catch { return this.#send(res, 400, { error: 'bad_request' }); }
      try {
        const { token, agent } = this.registry.redeem(body?.code ?? '', { addr });
        return this.#send(res, 200, { token, id: agent.id, name: agent.name });
      } catch (e) { return this.#send(res, 403, { error: e.code ?? 'bad_code', message: e.message }); }
    }
    if (url === '/connector' && req.method === 'GET' && req.headers['x-pair-code']) {
      if (!this.#pairAllowed()) return this.#send(res, 429, { error: 'slow_down' });
      try { this.registry.checkCode(req.headers['x-pair-code']); } catch (e) { return this.#send(res, 403, { error: e.code }); }
      res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(this.connectorFile));
    }

    // The person's other Macs. Their tokens open nothing else, and an agent's token does not open this.
    if (this.sync && req.method === 'POST' && url.startsWith('/sync/')) {
      const t = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1], pair = url === '/sync/pair'; if (!pair && !this.sync.knows(t)) return this.#send(res, 401, { message: 'This Mac was removed from sync there.' });
      const gone = new AbortController(); res.on('close', () => gone.abort());
      try { return this.#send(res, 200, await this.sync.answer(url, t, await this.#body(req, pair ? 4096 : 64 * MAX_BODY), gone.signal)); } catch (e) { return this.#send(res, e instanceof SyncError ? e.status : e.status ?? 400, { message: e instanceof SyncError ? e.message : 'That request was not understood.' }); }
    }

    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    const agent = token && this.registry.authenticate(token, addr);
    if (!agent) return this.#send(res, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' });
    if (url === '/connector' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); return res.end(fs.readFileSync(this.connectorFile)); } // for updating it without pairing again
    if (url !== '/mcp') return this.#send(res, 404, { error: 'not_found' });
    if (req.method !== 'POST') return this.#send(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' });

    let body;
    try { body = await this.#body(req, MAX_BODY); } catch (e) { return this.#send(res, e.status ?? 400, { error: 'bad_request' }); }
    if (!this.registry.get(agent.id)) return this.#send(res, 401, { error: 'unauthorized' }); // revoked while uploading

    const live = this.#live.get(agent.id) ?? new Set();
    this.#live.set(agent.id, live); live.add(res);
    const gone = new AbortController();
    const head = (n, re) => (re.test(req.headers[n] ?? '') ? req.headers[n] : null);
    // Which of its tasks the agent is working on, as told by the connector. tools.js checks that it is really one of them.
    const via = { taskId: req.headers['x-portico-task'] === undefined ? null : head('x-portico-task', /^task_[0-9a-f]{4,40}$/) ?? 'none', listener: head('x-portico-listener', /^[\w-]{8,60}$/), version: +(head('x-portico-connector', /^\d{1,4}$/) ?? 1) };
    const mcp = buildMcpServer({ agent, via, gone: gone.signal, ...this });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { live.delete(res); if (!res.writableFinished) gone.abort(); transport.close(); mcp.close(); });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  }
}
