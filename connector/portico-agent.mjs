#!/usr/bin/env node
// Portico connector: lets an agent on this computer use a paired Portico browser.
// One file, no dependencies, Node 18 or newer. The connection is TLS and the browser's key is pinned.
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const VERSION = 2; // 2: several tasks at once
const LISTENER = crypto.randomBytes(12).toString('hex'); // tells the browser which tasks belong to this run
const DIR = process.env.PORTICO_AGENT_DIR || path.join(os.homedir(), '.portico-agent');
const SELF = fileURLToPath(import.meta.url);
const [cmd, ...rest] = process.argv.slice(2);
const opts = {}, args = [];
for (let i = 0; i < rest.length; i++) { if (rest[i].startsWith('--')) opts[rest[i].slice(2)] = rest[++i]; else args.push(rest[i]); }

const HELP = `Portico connector

  pair <link>                     Pair with a browser. Copy the link from Agents > Pair an agent.
  mcp                             Run as an MCP server (stdio) for Claude Code, OpenClaw or any MCP client.
  listen --agent claude           Wait for tasks from the browser and run each one with Claude Code.
  listen --exec "<command>"       Same, with your own command. The task arrives on standard input;
                                  what the command prints becomes the result.
  status                          Check the connection.
  update                          Get the connector that comes with your browser. No new pairing.
  forget                          Delete the saved token from this computer.

  --profile <name>                Use when this computer is paired more than once (default: default).`;

const profile = String(opts.profile || 'default').replace(/[^\w.-]/g, '_');
const file = path.join(DIR, `${profile}.json`);
const die = (m) => { console.error(m); process.exit(1); };
const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return die(`Not paired yet (${file}). Run: portico-agent.mjs pair <link>`); } };
const log = (m) => console.error(`${new Date().toLocaleTimeString()}  ${m}`);

/** POST over TLS. The certificate is self-signed; its public key must match the pin from the pairing link. */
function post(conn, url, body, headers = {}, onReq) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request({ host: conn.host, port: conn.port, path: url, method: 'POST', rejectUnauthorized: false, agent: false,
      headers: { host: `${conn.host}:${conn.port}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } });
    onReq?.(req);
    // Nothing is written until the pin matches, so an impostor never sees the code, token or request.
    req.on('socket', (s) => s.once('secureConnect', () => {
      let pin = '';
      try { pin = crypto.createHash('sha256').update(new crypto.X509Certificate(s.getPeerCertificate(true).raw).publicKey.export({ type: 'spki', format: 'der' })).digest('base64'); } catch {}
      if (pin !== conn.pin) return req.destroy(new Error('This is not the browser you paired with (key mismatch). Nothing was sent.'));
      req.end(data);
    }));
    req.on('error', reject);
    req.on('response', (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('error', reject); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') })); });
  });
}
const auth = (c, id = {}) => ({ authorization: `Bearer ${c.token}`, 'x-portico-connector': String(VERSION), ...id });
const AS_LISTENER = { 'x-portico-listener': LISTENER };

let rpc = 0;
async function call(conn, name, params = {}) {
  const r = await post(conn, '/mcp', { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: params } }, auth(conn, cmd === 'listen' ? AS_LISTENER : {}));
  if (r.status === 401) die('The browser no longer accepts this agent. It was removed there. Pair again to continue.');
  const m = JSON.parse(r.text);
  if (m.error) throw new Error(m.error.message);
  const text = m.result.content?.[0]?.text ?? '';
  if (m.result.isError) throw Object.assign(new Error(text), { code: text.split(':')[0] });
  return JSON.parse(text);
}

async function pair() {
  let u;
  try { u = new URL(args[0]); } catch { die(HELP); }
  const conn = { host: u.hostname, port: +u.port, pin: Buffer.from(u.searchParams.get('pin') || '', 'base64url').toString('base64') };
  const code = u.searchParams.get('code');
  if (u.protocol !== 'portico:' || !conn.port || !code || conn.pin.length !== 44) die('That is not a complete pairing link. Copy the whole line from the browser.');
  const r = await post(conn, '/pair', { code });
  const m = JSON.parse(r.text);
  if (r.status !== 200) die(m.message || `Pairing failed (${m.error}).`);
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ ...conn, token: m.token, name: m.name }, null, 1), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  const p = profile === 'default' ? '' : ` --profile ${profile}`;
  console.log(`Paired as "${m.name}".

Use the browser from Claude Code:
  claude mcp add --scope user portico -- node "${SELF}" mcp${p}

Do tasks you send from the browser's Tasks panel:
  node "${SELF}" listen --agent claude${p}`);
}

function mcp() {
  const conn = load(), open = new Map();
  // Set by listen for each task's own process, so the browser can keep the tasks apart.
  const as = process.env.PORTICO_TASK_ID ? { 'x-portico-task': process.env.PORTICO_TASK_ID } : {};
  let version = null;
  const out = (o) => process.stdout.write(`${typeof o === 'string' ? o : JSON.stringify(o)}\n`);
  const rl = readline.createInterface({ input: process.stdin });
  let busy = 0, closed = false;
  const maybeExit = () => { if (closed && !busy) process.exit(0); };
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.method === 'notifications/cancelled') { open.get(m.params?.requestId)?.destroy(); return; }
    busy++;
    try {
      const r = await post(conn, '/mcp', m, { ...auth(conn, as), ...(version ? { 'mcp-protocol-version': version } : {}) }, (req) => m.id !== undefined && open.set(m.id, req));
      if (m.id === undefined) return;
      if (r.status === 401) return out({ jsonrpc: '2.0', id: m.id, error: { code: -32001, message: 'The browser no longer accepts this agent. Pair again.' } });
      const reply = JSON.parse(r.text);
      if (m.method === 'initialize') version = reply.result?.protocolVersion ?? null;
      out(JSON.stringify(reply));
    } catch (e) {
      if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: `Browser not reachable: ${e.message}` } });
    } finally { busy--; open.delete(m.id); maybeExit(); }
  });
  rl.on('close', () => { closed = true; setTimeout(() => process.exit(0), 3000).unref(); maybeExit(); });
}

async function listen() {
  const conn = load();
  let command, argv, prompt;
  if (opts.exec) {
    command = opts.exec; argv = null; prompt = (t) => t.task + tabNote(t);
  } else if (opts.agent === 'claude') {
    // One settings file per task, so each agent process tells the browser which task it is working on.
    const cfg = (t) => { const f = path.join(DIR, `${profile}.${t.task_id}.mcp.json`); fs.writeFileSync(f, JSON.stringify({ mcpServers: { portico: { command: process.execPath, args: [SELF, 'mcp', '--profile', profile], env: { PORTICO_AGENT_DIR: DIR, PORTICO_TASK_ID: t.task_id } } } }), { mode: 0o600 }); return f; };
    for (const f of fs.readdirSync(DIR)) if (/\.task_\w+\.mcp\.json$/.test(f)) fs.rmSync(path.join(DIR, f), { force: true }); // left by a run that was cut off
    command = opts.bin || 'claude';
    // Claude gets the browser and nothing else: no shell, no files.
    argv = (t) => ['-p', '--mcp-config', cfg(t), '--strict-mcp-config', '--tools', '', '--allowedTools', 'mcp__portico', ...(opts.model ? ['--model', opts.model] : [])];
    prompt = (t) => `The person using the Portico browser sent you this task from its Tasks panel (task_id ${t.task_id}). Do it with the portico browser tools. Use update_task for short progress lines. Do not call wait_for_task or finish_task; your final message is shown to them as the result, so make it short and direct.\n\nTask:\n${t.task}${tabNote(t)}`;
  } else die(HELP);
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(s, () => { for (const k of kills) k(); process.exit(130); });

  log(`Listening for tasks as "${conn.name}". Leave this running. Ctrl+C to quit.`);
  let quiet = false; const running = new Set(); // each task has its own process. The browser decides how many run at once.
  for (;;) {
    while (running.size >= 10) await Promise.race(running);
    let t;
    try { t = await call(conn, 'wait_for_task', { seconds: 25 }); if (quiet) { quiet = false; log('Connected again.'); } }
    catch (e) {
      if (!quiet) { quiet = true; log(e.code === 'stopped' ? 'Stopped by the user. Waiting to be resumed.' : `Browser not reachable, retrying. (${e.message})`); }
      await new Promise((r) => setTimeout(r, 3000)); continue;
    }
    if (t.none) continue;
    log(`Task: ${t.task.split('\n')[0].slice(0, 90)}`);
    const job = run(conn, t, command, argv, prompt(t)).catch((e) => log(`Task failed: ${e.message}`)).finally(() => running.delete(job)); running.add(job);
    if (!t.separate) await job; // an older browser cannot keep tasks apart
  }
}
const tabNote = (t) => (t.attached_tab ? `\n\nAttached tab: ${t.attached_tab.tab_id} (${t.attached_tab.title}, ${t.attached_tab.url})` : '');

const kills = new Set();
function run(conn, t, command, argv, input) {
  return new Promise((resolve) => {
    const env = { ...process.env, PORTICO_TASK_ID: t.task_id };
    const list = argv?.(t), child = argv ? spawn(command, list, { env, detached: true }) : spawn(command, { env, detached: true, shell: true });
    let stdout = '', stderr = '', stopped = false, over = false;
    const kill = () => { stopped = true; try { process.kill(-child.pid, 'SIGTERM'); } catch {} setTimeout(() => { if (!over) try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 2000); };
    kills.add(kill);
    // The Stop button in the browser also ends the agent's process here.
    const watch = setInterval(async () => {
      try { if ((await call(conn, 'get_task', { task_id: t.task_id })).status !== 'running') kill(); }
      catch (e) { if (e.code === 'stopped') kill(); }
    }, 2000);
    child.stdout.on('data', (d) => { stdout = (stdout + d).slice(-200_000); });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    const done = async (code, err) => {
      if (over) return; over = true;
      clearInterval(watch); kills.delete(kill); if (list) fs.rmSync(list[list.indexOf('--mcp-config') + 1], { force: true });
      if (stopped) { log('Stopped by the user.'); return resolve(); }
      const ok = code === 0;
      const result = stdout.trim().slice(-50_000) || (ok ? 'Done.' : `The agent command failed. ${err?.message ?? stderr.trim().slice(-500)}`);
      try { await call(conn, 'finish_task', { task_id: t.task_id, result, success: ok }); } catch (e) { log(`Could not send the result: ${e.message}`); }
      log(ok ? 'Finished.' : 'Failed.');
      resolve();
    };
    child.on('error', (e) => done(1, e));
    child.on('close', (code) => done(code));
  });
}

/** Replaces this file with the browser's copy. The connection is pinned like every other. */
async function update() {
  const conn = load(), r = await new Promise((resolve, reject) => {
    const req = https.request({ host: conn.host, port: conn.port, path: '/connector', method: 'GET', rejectUnauthorized: false, agent: false, headers: { host: `${conn.host}:${conn.port}`, ...auth(conn) } });
    req.on('socket', (s) => s.once('secureConnect', () => { let pin = ''; try { pin = crypto.createHash('sha256').update(new crypto.X509Certificate(s.getPeerCertificate(true).raw).publicKey.export({ type: 'spki', format: 'der' })).digest('base64'); } catch {} if (pin !== conn.pin) return req.destroy(new Error('This is not the browser you paired with (key mismatch).')); req.end(); }));
    req.on('error', reject); req.on('response', (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('error', reject); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') })); });
  });
  if (r.status !== 200 || !r.text.startsWith('#!/usr/bin/env node') || !r.text.includes('Portico connector')) die('The browser did not send a connector. Update Portico first.');
  if (r.text === fs.readFileSync(SELF, 'utf8')) return console.log('Already up to date.');
  fs.writeFileSync(`${SELF}.new`, r.text, { mode: 0o755 }); fs.renameSync(`${SELF}.new`, SELF); console.log('Updated. Stop the running "listen" command and start it again.');
}

if (cmd === 'pair') pair().catch((e) => die(e.message));
else if (cmd === 'mcp') mcp();
else if (cmd === 'listen') listen().catch((e) => die(e.message));
else if (cmd === 'status') { const c = load(); call(c, 'list_tabs').then((r) => console.log(`Connected as "${c.name}". ${r.tabs.length} tab(s) open to you.`), (e) => die(e.message)); }
else if (cmd === 'update') update().catch((e) => die(e.message));
else if (cmd === 'forget') { fs.rmSync(file, { force: true }); console.log('Forgotten on this computer. Also remove the agent in the browser to cancel its access.'); }
else console.log(HELP);
