import test from 'node:test'; import assert from 'node:assert/strict'; import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js'; import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { world, serve } from './helpers.js'; import { Leases } from '../../src/core/leases.js'; import { Tasks } from '../../src/core/tasks.js';
const MIN = 60_000;
async function setup() {
  const w = await world({ wait: 80 }); let t = Date.now(); const tabs = new Map(), clock = { skip: (ms) => { t += ms; } };
  const make = (o = {}) => new Leases({ ...w, tabs: () => tabs.values(), now: () => t, ...o }); const leases = make(); let n = 0;
  const open = (owner) => { const x = { id: `x${++n}`, owner: owner?.id ?? null, last: 0 }; leases.stamp(x); tabs.set(x.id, x); return x; };
  const run = async (agent, text = 'go') => { w.tasks.create(agent.id, text); return w.tasks.next(agent.id, 0); };
  return { ...w, tabs, clock, make, leases, open, run };
}
for (const how of ['done', 'failed', 'stopped']) test(`a tab opened in a task is released when it is ${how}`, async () => {
  const w = await setup(), { agent } = w.pair(), k = await w.run(agent), tab = w.open(agent), popup = w.open(agent), mine = w.open(null);
  w.leases.sweep(); assert.equal(tab.owner, agent.id); w.clock.skip(60 * MIN); w.leases.sweep(); assert.equal(tab.owner, agent.id, 'kept for as long as the task runs');
  if (how === 'stopped') w.tasks.stop((x) => x.id === k.id); else w.tasks.finish(agent.id, k.id, how === 'done', 'ok');
  assert.equal(tab.owner, null); assert.equal(popup.owner, null); assert.equal(mine.owner, null); assert.equal(w.tabs.size, 3);
});
test('outside a task: five minutes without a call, and polling for tasks is not a call', async () => {
  const w = await setup(), { agent } = w.pair(), tab = w.open(agent); w.activity.begin(agent, 'x').end();
  w.clock.skip(4 * MIN); w.leases.sweep(); assert.equal(tab.owner, agent.id);
  const poll = w.activity.begin(agent, 'wait', undefined, false, false); w.clock.skip(2 * MIN); w.leases.sweep(); assert.equal(tab.owner, null); poll.end();
});
test('not while a call is running or a question is open', async () => {
  const w = await setup(), { agent } = w.pair(), k = await w.run(agent), tab = w.open(agent), op = w.activity.begin(agent, 'Reading');
  w.tasks.finish(agent.id, k.id, true, ''); assert.equal(tab.owner, agent.id); op.end(); assert.equal(tab.owner, null);
  const t2 = w.open(agent); w.allow(agent, 'passwords', 'ask'); await assert.rejects(w.broker.fill(agent, 'login', w.login, w.page('https://shop.example')));
  w.clock.skip(6 * MIN); w.leases.sweep(); assert.equal(t2.owner, agent.id); w.broker.decide(w.broker.prompts()[0].id, false); assert.equal(t2.owner, null);
});
test('two agents: one finishing does not touch the other', async () => {
  const w = await setup(), a = w.pair('A').agent, b = w.pair('B').agent, ka = await w.run(a); await w.run(b); const ta = w.open(a), tb = w.open(b);
  w.tasks.finish(a.id, ka.id, true, ''); assert.equal(ta.owner, null); assert.equal(tb.owner, b.id);
});
test('two tasks at once: a tab waits for both', async () => {
  const w = await setup(), { agent } = w.pair(), k1 = await w.run(agent), k2 = await w.run(agent), tab = w.open(agent);
  w.tasks.finish(agent.id, k2.id, true, ''); assert.equal(tab.owner, agent.id); w.tasks.finish(agent.id, k1.id, true, ''); assert.equal(tab.owner, null);
});
test('after a restart: ended tasks and long-silent agents give tabs back, running tasks keep them', async () => {
  const w = await setup(), { agent } = w.pair(), k = await w.run(agent), kept = w.open(agent), old = { id: 'o', owner: agent.id, forTasks: ['task_gone'] }; w.tabs.set('o', old);
  w.make({ tasks: new Tasks(path.join(w.dir, 'tasks.json')) }).sweep(); assert.equal(old.owner, null); assert.equal(kept.owner, agent.id);
  w.tasks.finish(agent.id, k.id, true, ''); const from010 = w.open(agent); w.clock.skip(6 * MIN); w.leases.sweep(); assert.equal(from010.owner, null);
});
test('removing the agent releases its tabs', async () => { const w = await setup(), { agent } = w.pair(), tab = w.open(agent); w.registry.revoke(agent.id); assert.equal(tab.owner, null); });
test('over the real server: a released tab is refused with a useful reason; "All tabs" keeps access', async () => {
  const w = await world(), { token, agent } = w.pair(), { server, driver } = await serve(w); const leases = new Leases({ ...w, tabs: () => driver.tabs() });
  const open = driver.open; driver.open = async (...a) => { const t = await open(...a); leases.stamp(t); return t; };
  const c = new Client({ name: 't', version: '1' }); await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  const call = async (name, a = {}) => { const r = await c.callTool({ name, arguments: a }); return r.content[0].text; };
  try {
    w.tasks.create(agent.id, 'go'); const task = JSON.parse(await call('wait_for_task', { seconds: 1 })), tab = JSON.parse(await call('open_tab', { url: 'https://a.example/' })).tab_id;
    assert.match(await call('read_page', { tab_id: tab }), /hello/); await call('finish_task', { task_id: task.task_id, result: 'ok' });
    assert.ok(driver.tab(tab)); assert.equal(driver.tab(tab).owner, null); const e = await call('read_page', { tab_id: tab }); assert.match(e, /^no_tab: .*open_tab.*ask the user to share/); assert.equal(e, await call('read_page', { tab_id: 'nope' }), 'no hint that the tab exists');
    w.registry.update(agent.id, { tabs: 'all' }); assert.match(await call('read_page', { tab_id: tab }), /hello/); assert.equal(driver.tab(tab).owner, null);
  } finally { await c.close(); await server.stop(); }
});
