import test from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http'; import https from 'node:https'; import path from 'node:path'; import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js'; import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { world, serve, SECRET, CARD, code, tmp } from './helpers.js';
import { AgentRegistry } from '../../src/core/agents.js';

const req = (port, { method = 'POST', url = '/mcp', headers = {}, body = '{}', tls = false } = {}) => new Promise((res, rej) => {
  const r = (tls ? https : http).request({ host: '127.0.0.1', port, method, path: url, rejectUnauthorized: false, headers: { 'content-type': 'application/json', ...headers } }, (x) => { let t = ''; x.on('data', (d) => (t += d)); x.on('end', () => res({ status: x.statusCode, text: t })); });
  r.on('error', rej); r.end(method === 'GET' ? undefined : body);
});
const client = async (port, token) => { const c = new Client({ name: 't', version: '1' }); await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } })); return c; };
const call = async (c, name, args = {}) => { const r = await c.callTool({ name, arguments: args }); return { err: !!r.isError, text: r.content[0].text }; };

test('pairing: single use, expiry, guess limit', async () => {
  let t = 1000; const file = path.join(tmp(), 'a.json'); const reg = new AgentRegistry(file, { now: () => t, ttl: 5000 });
  const a = reg.createCode('X'); const r = reg.redeem(a.code.toLowerCase()); assert.ok(r.token); assert.throws(() => reg.redeem(a.code), code('bad_code')); // replay
  const b = reg.createCode('Y'); t += 5000; assert.throws(() => reg.redeem(b.code), code('bad_code')); // expired
  const c = reg.createCode('Z'); for (let i = 0; i < 5; i++) assert.throws(() => reg.redeem('AAAAA-AAAAA')); assert.throws(() => reg.redeem(c.code), code('bad_code')); // burned
  const d = reg.createCode('1'); reg.createCode('2'); assert.throws(() => reg.redeem(d.code)); // replaced
  assert.ok(reg.authenticate(r.token)); assert.equal(reg.authenticate('ptk_x'), null); assert.ok(!fs.readFileSync(file, 'utf8').includes(r.token));
});
test('no token, bad token, web pages and rebinding are refused on every listener', async (t) => {
  const w = await world(), { server } = await serve(w); t.after(() => server.stop()); const { token } = w.pair(); const p = server.port, ok = { authorization: `Bearer ${token}` };
  for (const [port, tls] of [[p, false], [p + 1, true]]) {
    for (const url of ['/', '/mcp', '/tasks', '/vault', '/settings', '/connector']) assert.equal((await req(port, { url, tls })).status, 401);
    assert.equal((await req(port, { tls, headers: { authorization: 'Bearer ptk_wrong' } })).status, 401);
    assert.equal((await req(port, { tls, headers: { ...ok, host: `evil.example:${port}` } })).status, 421);
    for (const h of [{ origin: 'https://evil.example' }, { origin: 'null' }, { origin: `http://127.0.0.1:${port}` }, { 'sec-fetch-site': 'same-origin' }, { referer: 'http://x' }]) assert.equal((await req(port, { tls, headers: { ...ok, ...h } })).status, 403);
    assert.equal((await req(port, { tls, url: '/pair', body: '{"code":"AAAAAAAAAA"}' })).status, 403); assert.equal((await req(port, { tls, url: '/connector', method: 'GET', headers: { 'x-pair-code': 'nope' } })).status, 403);
    assert.equal((await req(port, { tls, method: 'GET', headers: ok })).status, 405); assert.equal((await req(port, { tls, url: '/settings', headers: ok })).status, 404);
  }
  await assert.rejects(server.setRemote('0.0.0.0'));
});
test('agent tools: scope, no settings tools, redaction, stop, revoke', async (t) => {
  const w = await world(), { server, driver } = await serve(w); t.after(() => server.stop()); const { token, agent } = w.pair(); const c = await client(server.port, token);
  const names = (await c.listTools()).tools.map((x) => x.name); for (const n of names) assert.doesNotMatch(n, /permission|approve|grant|setting|unlock|pair|eval|script/i);
  const mine = JSON.parse((await call(c, 'list_tabs')).text); assert.equal(mine.tabs.length, 0); assert.match(mine.note, /1 other/); assert.ok(!JSON.stringify(mine).includes('private.example'));
  for (const [n, a] of [['read_page', {}], ['close_tab', {}], ['navigate', { url: 'https://x.example' }]]) assert.match((await call(c, n, { tab_id: 'user1', ...a })).text, /^no_tab/);
  for (const url of ['file:///etc/passwd', 'portico-ui://app/shell.html', 'javascript:alert(1)', 'chrome://gpu', 'devtools://x', 'data:text/html,x']) assert.match((await call(c, 'open_tab', { url })).text, /^bad_url/);
  const tab = JSON.parse((await call(c, 'open_tab', { url: 'https://shop.example/' })).text).tab_id;
  assert.match((await call(c, 'fill_saved_item', { kind: 'login', item_id: w.login, tab_id: tab })).text, /^not_allowed/); w.allow(agent, 'passwords', 'allow');
  const f = await call(c, 'fill_saved_item', { kind: 'login', item_id: w.login, tab_id: tab }); assert.equal(f.err, false); assert.ok(!f.text.includes(SECRET)); assert.equal(driver.filled.password, SECRET);
  assert.match((await call(c, 'reveal_saved_item', { kind: 'login', item_id: w.login, field: 'password' })).text, /^not_allowed/);
  driver.text = `you typed ${SECRET} or ${encodeURIComponent(SECRET)}`; const page = await call(c, 'read_page', { tab_id: tab }); assert.ok(!page.text.includes(SECRET) && !page.text.includes(encodeURIComponent(SECRET))); assert.match(page.text, /hidden secret/);
  w.redactor.add(CARD); driver.text = '4242 4242-4242 4242'; assert.ok(!(await call(c, 'read_page', { tab_id: tab })).text.includes('4242'));
  // Stop
  const slow = call(c, 'wait_for', { tab_id: tab, text: 'x', seconds: 20 }); await new Promise((r) => setTimeout(r, 100)); const t0 = Date.now(); w.activity.stop(agent.id); assert.match((await slow).text, /^stopped/); assert.ok(Date.now() - t0 < 300);
  assert.match((await call(c, 'list_tabs')).text, /^stopped/); w.activity.resume(agent.id); assert.equal((await call(c, 'list_tabs')).err, false);
  // Revoke while a call is running
  const running = call(c, 'wait_for', { tab_id: tab, text: 'x', seconds: 20 }).then(() => 'answered', () => 'cut'); await new Promise((r) => setTimeout(r, 100)); w.registry.revoke(agent.id); assert.equal(await running, 'cut');
  assert.equal((await req(server.port, { headers: { authorization: `Bearer ${token}` } })).status, 401);
});
test('tasks go only to the chosen agent; attached tab is shared only while the task is open', async (t) => {
  const w = await world(), { server } = await serve(w); t.after(() => server.stop()); const a = w.pair('A'), b = w.pair('B'); const ca = await client(server.port, a.token), cb = await client(server.port, b.token);
  const waiting = call(ca, 'wait_for_task', { seconds: 10 }); await new Promise((r) => setTimeout(r, 50)); const task = w.tasks.create(a.agent.id, 'Do it', { id: 'user1', title: 'Private', url: 'https://private.example/' });
  assert.equal(JSON.parse((await waiting).text).task_id, task.id); assert.equal(JSON.parse((await call(cb, 'wait_for_task', { seconds: 0 })).text).none, true); assert.match((await call(cb, 'finish_task', { task_id: task.id, result: 'x' })).text, /^not_found/);
  assert.equal((await call(ca, 'read_page', { tab_id: 'user1' })).err, false); assert.match((await call(cb, 'read_page', { tab_id: 'user1' })).text, /^no_tab/);
  await call(ca, 'update_task', { task_id: task.id, text: 'half' }); await call(ca, 'finish_task', { task_id: task.id, result: 'Done it' }); assert.equal(w.tasks.get(task.id).status, 'done'); assert.match((await call(ca, 'read_page', { tab_id: 'user1' })).text, /^no_tab/);
});

const run = (args, dir, input) => new Promise((res) => { const p = spawn(process.execPath, [new URL('../../connector/portico-agent.mjs', import.meta.url).pathname, ...args], { env: { ...process.env, PORTICO_AGENT_DIR: dir } }); let o = ''; p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (o += d)); p.on('close', (c) => res({ c, o })); p.stdin.end(input); });
test('connector: pins the key, pairs once, runs a task, stops its process', async (t) => {
  const w = await world(), { server } = await serve(w); t.after(() => server.stop()); const dir = tmp(); const link = (code, pin = server.identity.pin) => `portico://127.0.0.1:${server.port + 1}?code=${code}&pin=${Buffer.from(pin, 'base64').toString('base64url')}`;
  const { code: c1 } = w.registry.createCode('Remote'); const bad = await run(['pair', link(c1, Buffer.alloc(32).toString('base64'))], dir); assert.equal(bad.c, 1); assert.match(bad.o, /key mismatch/); assert.ok(w.registry.pendingCode); // the code was not sent
  const ok = await run(['pair', link(c1)], dir); assert.equal(ok.c, 0, ok.o); assert.equal(fs.statSync(path.join(dir, 'default.json')).mode & 0o777, 0o600); assert.equal((await run(['pair', link(c1)], tmp())).c, 1); // replay
  const m = await run(['mcp'], dir, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n'); assert.match(m.o, /fill_saved_item/);
  const agent = w.registry.list()[0]; const p = spawn(process.execPath, [new URL('../../connector/portico-agent.mjs', import.meta.url).pathname, 'listen', '--exec', 'read l; if [ "$l" = slow ]; then sleep 30; fi; echo "got $l"'], { env: { ...process.env, PORTICO_AGENT_DIR: dir } }); t.after(() => p.kill());
  const until = async (f) => { for (let i = 0; i < 100; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 100)); } assert.fail('timeout'); };
  const t1 = w.tasks.create(agent.id, 'hello'); await until(() => t1.status === 'done'); assert.equal(t1.result, 'got hello');
  let err = ''; p.stderr.on('data', (d) => (err += d)); const t2 = w.tasks.create(agent.id, 'slow'); await until(() => t2.status === 'running'); w.tasks.stop((x) => x.id === t2.id); await until(() => /Stopped by the user/.test(err)); assert.equal(t2.status, 'stopped');
});
test('a busy port: stands in elsewhere, and goes back to the usual one when it is free', async (t) => {
  const w = await world(), port = 41000 + Math.floor(Math.random() * 2000) * 2, block = (await import('node:http')).createServer(); await new Promise((r) => block.listen(port, '127.0.0.1', r)); const { server } = await serve(w, { port }); t.after(() => server.stop());
  assert.equal(server.port, port + 2); assert.equal(server.usual, port); assert.equal(await server.reclaim(), false); await new Promise((r) => block.close(r)); assert.equal(await server.reclaim(), true); assert.equal(server.port, port);
  const { token } = w.pair(), r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }); assert.equal(r.status, 200); assert.equal(await server.reclaim(), false);
});
