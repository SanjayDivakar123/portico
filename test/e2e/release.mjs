// The agent's tag leaves a tab, and its access ends, once the agent is done with it.
import assert from 'node:assert/strict'; import fs from 'node:fs';
import { launch, step, finish, sleep, until, tmpdir, agent, refFor } from './lib.mjs'; import { site } from './site.mjs';
const profile = tmpdir('release'), shop = await site(); let a = await launch(profile), c, d;
const tags = async () => (await a.ui('state')).tabs.filter((t) => t.ownerName).map((t) => t.ownerName).sort().join(), shown = () => a.inUi('shell', "[...document.querySelectorAll('.side .own')].map(e=>e.textContent).join()");
const task = async (g, text) => { const w = g.call('wait_for_task', { seconds: 10 }); await sleep(100); await a.ui('sendTask', g.id, text, false); return JSON.parse((await w).text).task_id; };
let one, pop;
try {
  await a.open(`${shop.url}/`); c = await agent(a, 'Claude'); d = await agent(a, 'Scout');
  await step('tag shows while the task runs, on the tab and on a popup it opens', async () => { const k = await task(c, 'look'); one = JSON.parse(await c.good('open_tab', { url: `${shop.url}/` })).tab_id;
    const r = await c.good('click', { tab_id: one, ref: refFor(await c.good('read_page', { tab_id: one }), 'Open in new tab') }); pop = /new tab: (tab_\w+)/.exec(r)[1]; assert.equal(await tags(), 'Claude,Claude'); await until(async () => (await shown()) === 'Claude,Claude', 'tags drawn'); await a.shot('tag-on');
    await d.good('open_tab', { url: `${shop.url}/login` }); await c.good('finish_task', { task_id: k, result: 'done' }); });
  await step('task finished: tags gone, tabs still open, the other agent keeps its own', async () => { assert.equal(await tags(), 'Scout'); await until(async () => (await shown()) === 'Scout', 'tags drawn'); const s = await a.ui('state'); assert.ok(s.tabs.some((t) => t.id === one) && s.tabs.some((t) => t.id === pop)); await a.shot('tag-off');
    for (const t of [one, pop]) assert.match((await c.call('read_page', { tab_id: t })).text, /^no_tab: .*ask the user to share/); assert.equal(JSON.parse(await c.good('list_tabs')).tabs.length, 0); });
  await step('the user can share the released tab again', async () => { await a.ui('activate', one); const w = c.call('wait_for_task', { seconds: 10 }); await sleep(100); await a.ui('sendTask', c.id, 'again', true); const t = JSON.parse((await w).text); assert.equal(t.attached_tab.tab_id, one); assert.match(await c.good('read_page', { tab_id: one }), /Test Shop/); await c.good('finish_task', { task_id: t.task_id, result: 'ok' }); assert.match((await c.call('read_page', { tab_id: one })).text, /^no_tab/); });
  await step('Stop releases too', async () => { await task(c, 'slow'); await c.good('open_tab', { url: `${shop.url}/checkout` }); assert.equal(await tags(), 'Claude,Scout'); await a.ui('stop', c.id); assert.equal(await tags(), 'Scout'); await a.ui('resume', c.id); });
  await step('restart: a running task keeps its tab, an ended one does not', async () => { await task(c, 'long'); const keep = JSON.parse(await c.good('open_tab', { url: `${shop.url}/popup-target` })).tab_id; await sleep(900); await a.close(); const f = `${profile}/session.json`, s = JSON.parse(fs.readFileSync(f)); s.tabs.find((t) => t.id === one).owner = c.id; s.tabs.find((t) => t.id === one).forTasks = ['task_old']; fs.writeFileSync(f, JSON.stringify(s));
    a = await launch(profile); const now = (await a.ui('state')).tabs; assert.equal(now.find((t) => t.id === keep).ownerName, 'Claude'); assert.equal(now.find((t) => t.id === one).ownerName, null); await c.reconnect(); assert.match(await c.good('read_page', { tab_id: keep }), /Popup page/); assert.match((await c.call('read_page', { tab_id: one })).text, /^no_tab/); });
} finally { await c?.close(); await d?.close(); await a.close().catch(() => {}); shop.close(); fs.rmSync(profile, { recursive: true, force: true }); }
finish();
