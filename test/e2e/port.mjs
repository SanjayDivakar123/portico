// Another app holds the usual port. Paired agents reconnect by themselves when it is free again.
import assert from 'node:assert/strict'; import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path';
import { launch, step, finish, sleep, until, tmpdir, agent } from './lib.mjs';
const profile = tmpdir('port'); let a = await launch(profile); const g = await agent(a, 'Claude'), port = (await a.ui('state')).remote.port; let block;
try {
  await step('the port is remembered', async () => { await sleep(900); assert.equal(JSON.parse(fs.readFileSync(path.join(profile, 'session.json'))).settings.port, port); });
  await step('taken by something else: says so, then takes it back', async () => { await a.close(); block = http.createServer((q, r) => r.end('other')); await new Promise((r) => block.listen(port, '127.0.0.1', r)); a = await launch(profile); const s = await a.ui('state'); assert.notEqual(s.remote.port, port); assert.match(s.remote.error, new RegExp(`port ${port}`)); await a.ui('view', 'agents'); await until(async () => /Another app is using port/.test(await a.text('shell')), 'shown'); block.closeAllConnections(); await new Promise((r) => block.close(r)); await until(async () => (await a.ui('state')).remote.port === port, 'back', 25_000); assert.equal((await a.ui('state')).remote.error, null); await g.reconnect(); assert.ok(JSON.parse(await g.good('list_tabs')).tabs); });
} finally { await g.close(); await a.close().catch(() => {}); fs.rmSync(profile, { recursive: true, force: true }); }
finish();
