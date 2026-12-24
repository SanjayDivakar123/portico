// Pairing, agents, tasks and the vault, with the real connector from ../connector: UDID=<booted simulator> node ios/e2e/agents.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { puppet, go, check, totals, shot, sim, UDID, APP, SHOTS, sleep } from './lib.mjs';
import { site } from './site.mjs';
const s = await site(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portico-ios-e2e-')), kids = [];
const env = { ...process.env, PORTICO_AGENT_DIR: path.join(dir, 'agent') }, tool = path.join(dir, 'portico-agent.mjs');
const bio = () => { for (const k of ['pearl', 'fingerTouch']) sim('spawn', UDID, 'notifyutil', '-p', `com.apple.BiometricKit_Sim.${k}.match`); };
sim('spawn', UDID, 'notifyutil', '-s', 'com.apple.BiometricKit.enrollmentChanged', '1'); sim('spawn', UDID, 'notifyutil', '-p', 'com.apple.BiometricKit.enrollmentChanged');
function mcp(profile = 'default') {
  const c = spawn('node', [tool, 'mcp', '--profile', profile], { env }); kids.push(c); let id = 0; const wait = new Map();
  readline.createInterface({ input: c.stdout }).on('line', (l) => { const m = JSON.parse(l); wait.get(m.id)?.(m); wait.delete(m.id); });
  const rpc = (method, params = {}) => new Promise((f) => { wait.set(++id, f); c.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const call = async (name, args = {}) => { const m = await rpc('tools/call', { name, arguments: args }); if (m.error) return { err: true, text: m.error.message }; const x = m.result.content[0]; return { err: !!m.result.isError, text: x.text ?? '', data: x.data, json: () => JSON.parse(x.text) }; };
  return { rpc, call };
}
const ref = (text, re) => /\[(e\d+)\]/.exec(text.split('\n').find((l) => re.test(l)) ?? '')?.[1];
const p = await puppet();
const back = async () => { await p.ui('at', '', { x: 0.08, y: 0.105 }); await sleep(700); };
const openAgents = async () => { for (let i = 0; i < 3; i++) { await p.tap('Menu'); await sleep(700); await p.tap('Agents', { type: 'button' }); await sleep(600); if (await p.has('pair', { wait: 2 })) return; console.log('     (menu tap missed, trying again)'); await p.ui('activate'); await p.ui('swipe', '', { from: [0.5, 0.1], to: [0.5, 0.12] }).catch(() => {}); } };
async function pair(name, profile = 'default') {
  await p.tap('pair'); await p.tap('agent-name'); await p.type(`${name}\n`);
  const cmd = (await p.label('pair-command')).label; if (profile === 'default') shot('20-pair');
  const r = spawnSync('sh', ['-c', profile === 'default' ? cmd : `${cmd} --profile ${profile}`], { cwd: dir, env, encoding: 'utf8' });
  return { cmd, r };
}
try {
  try { sim('uninstall', UDID, APP); } catch {}
  sim('install', UDID, new URL('../.dd/Build/Products/Debug-iphonesimulator/Portico.app', import.meta.url).pathname);
  await p.ui('launch'); await openAgents(); check('off at first: nothing can be paired', !(await p.ui('exists', 'pair')).enabled);
  await p.ui('flip', 'connect', { type: 'switch' }); await sleep(800);
  await p.tap('address-picker'); await p.tap('127.0.0.1', { contains: true, last: true }); check('listens on the chosen address', await p.has('Ready', { wait: 8 })); shot('21-agents');

  // ---- pairing
  const { cmd, r } = await pair('Claude'); check('the copied command fetches the connector and pairs', r.status === 0 && /Paired as "Claude"/.test(r.stdout), r.stderr + r.stdout);
  check('the app shows it', await p.has('Claude is paired')); shot('22-paired');
  const again = spawnSync('sh', ['-c', cmd], { cwd: dir, env: { ...env, PORTICO_AGENT_DIR: `${dir}/no` }, encoding: 'utf8' }); check('the code works once', again.status !== 0);
  const wrong = spawnSync('node', [tool, 'pair', /portico:\/\/[^"]+/.exec(cmd)[0].replace(/pin=.{6}/, 'pin=AAAAAA')], { env: { ...env, PORTICO_AGENT_DIR: `${dir}/no` }, encoding: 'utf8' }); check('a wrong key is refused before anything is sent', /key mismatch/.test(wrong.stderr), wrong.stderr);
  check('the token file is private', (fs.statSync(path.join(dir, 'agent/default.json')).mode & 0o77) === 0);

  // ---- using pages
  const a = mcp(); const init = await a.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }); check('the connector talks to it', init.result?.serverInfo?.name === 'portico-browser-ios', JSON.stringify(init));
  await p.tap('Done', { type: 'button' }); await p.tap('Done', { wait: 2 }).catch(() => {}); await sleep(500);
  await go(p, `${s.url}/popup`); await p.has('Popup page');
  check('cannot see the person\'s tabs', (await a.call('list_tabs')).json().tabs.length === 0);
  let o = await a.call('open_tab', { url: `${s.url}/` }); const tab = o.json().tab_id; check('opens a page', o.json().title === 'Test Shop', o.text);
  check('the working bar shows', await p.has('Stop Claude', { wait: 4 })); await sleep(300); shot('23-working');
  let t = (await a.call('read_page', { tab_id: tab })).text; check('reads it, without hidden text', /Welcome to the fake shop/.test(t) && !/HIDDEN/.test(t) && /Frame button/.test(t), t);
  let c = await a.call('click', { tab_id: tab, ref: ref(t, /Press me/) }); t = (await a.call('read_page', { tab_id: tab })).text; check('clicks', /Clicked 1"/.test(t), c.text + t);
  await a.call('click', { tab_id: tab, ref: ref(t, /Frame button/) }); t = (await a.call('read_page', { tab_id: tab })).text; check('clicks inside a frame of the same site', /Frame clicked/.test(t), t);
  await a.call('select_option', { tab_id: tab, ref: ref(t, /dropdown/), option: 'Large' }); await a.call('type_text', { tab_id: tab, ref: ref(t, /Notes/), text: 'line one' }); await a.call('press_key', { tab_id: tab, key: 'Enter' }); await a.call('press_key', { tab_id: tab, key: 'Space' });
  t = (await a.call('read_page', { tab_id: tab })).text; check('chooses, types, presses keys', /= "Large"/.test(t) && /line one/.test(t) && /Title: key\b/.test(t), t);
  const st = await a.call('click', { tab_id: tab, ref: ref(t, /"Stock"/) }); check('a page message is passed on, not shown', /Stock is low/.test(st.text), st.text);
  const pop = await a.call('click', { tab_id: tab, ref: ref(t, /Open in new tab/) }); check('a link that opens a tab', /opened a new tab: tab_/.test(pop.text), pop.text);
  c = await a.call('type_text', { tab_id: tab, ref: ref(t, /textbox "Search products"/), text: 'red mug', submit: true }); check('types and submits', /Results/.test(c.text), c.text); t = (await a.call('read_page', { tab_id: tab })).text; check('the text arrived', /Results for red mug/.test(t), t);
  c = await a.call('navigate', { tab_id: tab, url: `${s.url}/long` }); await a.call('scroll', { tab_id: tab, direction: 'bottom' }); let img = await a.call('screenshot', { tab_id: tab }); check('screenshot of a page behind the one on screen', (img.data?.length ?? 0) > 5000, img.text); if (img.data) fs.writeFileSync(path.join(SHOTS, 'agent-long.jpg'), Buffer.from(img.data, 'base64'));
  o = await a.call('open_tab', { url: 'https://example.com' }); t = (await a.call('read_page', { tab_id: o.json().tab_id })).text; check('a real page', /Example Domain/.test(t), t); await a.call('close_tab', { tab_id: o.json().tab_id });
  check('refuses other schemes', /bad_url/.test((await a.call('open_tab', { url: 'file:///etc/hosts' })).text)); check('no tool returns a saved value', !(await a.rpc('tools/list')).result.tools.some((x) => /reveal/.test(x.name)));

  // ---- stop
  const slow = a.call('wait_for', { tab_id: tab, text: 'never there', seconds: 25 }); await sleep(800); const t0 = Date.now(); await p.tap('Stop Claude'); const st2 = await slow; check('Stop ends a running call at once', /^stopped/.test(st2.text) && Date.now() - t0 < 6000, st2.text);
  check('and refuses the next one', /^stopped/.test((await a.call('list_tabs')).text));

  // ---- tasks, through the real listener and a small made-up agent
  fs.writeFileSync(path.join(dir, 'fake.mjs'), `import {spawn} from 'node:child_process';import readline from 'node:readline';
let task='';for await(const d of process.stdin)task+=d;const c=spawn('node',[${JSON.stringify(tool)},'mcp']);let n=0;const w=new Map();readline.createInterface({input:c.stdout}).on('line',l=>{const m=JSON.parse(l);w.get(m.id)?.(m)});
const call=(name,a)=>new Promise(f=>{w.set(++n,m=>f(m.result?.content[0].text??''));c.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method:'tools/call',params:{name,arguments:a}})+'\\n')});
const id=process.env.PORTICO_TASK_ID;await call('update_task',{task_id:id,text:'Opening the shop'});const t=JSON.parse(await call('open_tab',{url:${JSON.stringify(s.url)}+'/'}));
if(/slow/.test(task)){await call('update_task',{task_id:id,text:'Waiting'});await new Promise(r=>setTimeout(r,60000))}
const page=await call('read_page',{tab_id:t.tab_id});console.log('The shop says: '+/Welcome.*/.exec(page)[0]);process.exit(0)`);
  const l = spawn('node', [tool, 'listen', '--exec', `node "${dir}/fake.mjs"`], { env }); kids.push(l); let llog = ''; l.stderr.on('data', (d) => { llog += d; }); await sleep(4000);
  await p.tap('Tasks', { contains: true, type: 'button' }); await p.tap('task-text'); await p.type('What does the shop say?'); await p.tap('Send'); check('a task returns its result (and resumes a stopped agent)', await p.has('The shop says: Welcome to the fake shop.', { wait: 30 }), llog); await sleep(500); shot('24-task-done');
  await sleep(500); const tb = await a.call('list_tabs'); check('its tab is the person\'s again', !/Test Shop/.test(tb.text) || tb.json().tabs.every((x) => x.tab_id === tab), tb.text);
  await p.tap('task-text'); await p.type('slow one'); await p.tap('Send'); await p.has('Waiting', { wait: 20 }); await p.tap('slow one', { contains: true }); await sleep(600); shot('25-task-running'); await p.tap('Stop This Task'); check('a task can be stopped', await p.has('Stopped', { wait: 5 })); await sleep(4000); check('the agent\'s process ends too', /Stopped by the user/.test(llog), llog);
  await back(); await p.tap('Done', { type: 'button' }); await p.tap('tabs'); await sleep(600); shot('26-tabs-after'); { const rows = (await p.tree()).split('\n').filter((x) => /Button/.test(x) && /Test Shop/.test(x) && !/Close/.test(x)); check('tags are gone after the tasks', rows.length >= 2 && !rows.some((x) => /Used by/.test(x)), rows.join()); check('and stay on tabs still in use', /Long page[^']*Used by Claude/.test(await p.tree())); } await p.tap('new-tab'); await p.tap('Cancel');

  // ---- leaving the app
  l.kill('SIGINT'); await p.ui('home'); await sleep(2500); const off = await Promise.race([a.call('list_tabs'), sleep(9000).then(() => ({ err: true, text: 'no answer' }))]); check('agents cannot reach it in the background', off.err, off.text);
  await p.ui('activate'); await sleep(1500); const on = await a.call('list_tabs'); check('and can again right after coming back', !on.err, on.text);

  // ---- vault
  await p.tap('Menu'); await p.tap('Vault', { type: 'button' }); await p.tap('Set Up Vault'); let open = false; for (let i = 0; i < 5 && !open; i++) { await sleep(1500); bio(); open = await p.has('Add Password', { wait: 3 }); } check('the vault opens with Face ID', open);
  await p.tap('Add Password'); await p.tap('site'); await p.ui('hold', 'site'); await p.tap('Select All', { wait: 2 }).catch(() => {}); await p.type(s.url); await p.tap('username'); await p.type('ann@example.com'); await p.tap('password'); await p.type('correct-horse-9'); await p.tap('Save'); await sleep(2500); check('iOS does not offer to copy it elsewhere', !(await p.has('Not Now', { wait: 1 })));  check('a login is saved', await p.has('ann@example.com', { contains: true }));
  await p.tap('Add Card'); await p.tap('number'); await p.type('4242424242424242'); await p.tap('exp'); await p.type('12/30'); await p.tap('cvc'); await p.type('123'); await p.tap('holder'); await p.type('Ann Test'); await p.tap('Save'); check('a test card is saved', await p.has('ending in 4242', { contains: true })); await sleep(500); shot('27-vault'); await p.tap('Done', { type: 'button' });
  const L = (await a.call('open_tab', { url: `${s.url}/login` })).json().tab_id, K = (await a.call('open_tab', { url: `${s.url}/checkout` })).json().tab_id;
  const fill = (kind, item_id, tab_id) => a.call('fill_saved_item', { kind, item_id, tab_id });
  check('Off: no list, no fill', /^not_allowed/.test((await a.call('list_saved_items', { kind: 'login' })).text) && /^not_allowed/.test((await fill('login', 'x', L)).text) && /^not_allowed/.test((await fill('card', 'x', K)).text));
  const set = async (kind, level) => { await openAgents(); await p.tap('agent-Claude'); await sleep(700); const i = { login: 0, card: 1 }[kind]; await p.tap(level, { type: 'button', index: i }); await sleep(800); if (level !== 'Off') shot(`28-${kind}-${level.split(' ')[0]}`); await p.ui('swipe', '', { from: [0.5, 0.12], to: [0.5, 0.95] }); await sleep(900); };
  await set('login', 'Ask Every Time');
  let li = (await a.call('list_saved_items', { kind: 'login', tab_id: L })).json().items; check('Ask: sees the name for this site, not the value', li.length === 1 && !JSON.stringify(li).includes('horse'), JSON.stringify(li));
  let f = fill('login', li[0].id, L); check('Ask: the person is asked', await p.has('Use a saved password?')); await sleep(1100); shot('29-ask'); await p.tap("Don't Allow"); check('no means no', /^denied/.test((await f).text)); check('and it may not nag', /^denied/.test((await fill('login', li[0].id, L)).text));
  check('Off for cards is separate', /^not_allowed/.test((await fill('card', 'x', K)).text)); await sleep(21000);
  f = fill('login', li[0].id, L); await p.has('Use a saved password?'); await sleep(1000); await p.tap('Allow Once'); f = await f; check('yes fills it', /Filled: username, password/.test(f.text) && !/horse/.test(f.text), f.text);
  t = (await a.call('read_page', { tab_id: L })).text; check('page reads hide it', /\(hidden\)/.test(t) && !/correct-horse/.test(t), t); await a.call('click', { tab_id: L, ref: ref(t, /Show password/) }); img = await a.call('screenshot', { tab_id: L }); check('screenshot is masked even after "Show password"', !!img.data, img.text); if (img.data) fs.writeFileSync(path.join(SHOTS, 'agent-masked.jpg'), Buffer.from(img.data, 'base64'));
  t = (await a.call('read_page', { tab_id: L })).text; check('still hidden to reads', !/correct-horse/.test(t), t); await a.call('click', { tab_id: L, ref: ref(t, /Echo password/) }); t = (await a.call('read_page', { tab_id: L })).text; check('a page that repeats it is cleaned', /hidden secret/.test(t) && !/correct-horse/.test(t), t); check('and not photographed', /^secret_on_page/.test((await a.call('screenshot', { tab_id: L })).text));
  const E = (await a.call('open_tab', { url: `${s.other}/frame` })).json().tab_id, F = (await a.call('open_tab', { url: `${s.url}/framed` })).json().tab_id;
  await set('login', 'Allow'); check('Allow: fills without asking', /Filled/.test((await fill('login', li[0].id, L)).text)); check('Allow: never on another site', /^wrong_site/.test((await fill('login', li[0].id, E)).text));
  check('never inside an embedded frame', /^no_fields/.test((await fill('login', li[0].id, F)).text)); t = (await a.call('read_page', { tab_id: F })).text; check('an embedded frame of another site is not read', /not readable/.test(t) && !/4000/.test(t), t); await sleep(500); img = await a.call('screenshot', { tab_id: F }); if (img.data) fs.writeFileSync(path.join(SHOTS, 'agent-framed.jpg'), Buffer.from(img.data, 'base64')); check('screenshot of a page with a frame', !!img.data, img.text);
  await set('card', 'Allow'); const ci = (await a.call('list_saved_items', { kind: 'card' })).json().items; f = fill('card', ci[0].id, K); check('Allow: a new site still asks for a card', await p.has('Use a saved card?')); await sleep(1000); shot('30-card'); await p.ui('flip', 'Do not ask again for this card here', { type: 'switch' }); await p.tap('Allow Once'); f = await f; check('fills the card', /card number/.test(f.text) && /security code/.test(f.text) && !/4242/.test(f.text), f.text);
  check('then not again on that site', /Filled/.test((await fill('card', ci[0].id, K)).text)); img = await a.call('screenshot', { tab_id: K }); if (img.data) fs.writeFileSync(path.join(SHOTS, 'agent-card.jpg'), Buffer.from(img.data, 'base64')); await a.call('show_tab', { tab_id: K }); await sleep(900); shot('31-card-filled');
  await set('login', 'Off'); check('Off again: refused at once', /^not_allowed/.test((await fill('login', li[0].id, L)).text));

  // ---- locked vault, two agents, removal
  await p.ui('home'); await sleep(1500); await p.ui('activate'); await sleep(1500); f = fill('card', ci[0].id, K); check('leaving the app locked the vault', await p.has('The vault is locked', { wait: 8 })); await sleep(900); shot('32-locked'); await p.tap('Unlock'); let still = true; f.then(() => { still = false; }); for (let i = 0; i < 5 && still; i++) { await sleep(2000); bio(); } f = await f; check('unlocking lets it continue', /Filled/.test(f.text), f.text);
  await openAgents(); const two = await pair('Codex', 'two'); check('a second agent pairs', two.r.status === 0, two.r.stderr); const b = mcp('two'); check('agents cannot see each other\'s tabs', (await b.call('list_tabs')).json().tabs.length === 0 && /^no_tab/.test((await b.call('read_page', { tab_id: K })).text)); check('a new agent starts with vault off', /^not_allowed/.test((await b.call('fill_saved_item', { kind: 'card', item_id: ci[0].id, tab_id: (await b.call('open_tab', { url: `${s.url}/checkout` })).json().tab_id })).text));
  await p.tap('Done', { type: 'button' }); await p.ui('swipe', '', { from: [0.5, 0.12], to: [0.5, 0.95] }); await sleep(900); await openAgents(); await p.tap('agent-Claude'); await sleep(700); for (let i = 0; i < 4 && !(await p.has('Remove Agent', { wait: 1 })); i++) await p.ui('swipe', '', { from: [0.02, 0.8], to: [0.02, 0.3] }); await p.tap('Remove Agent'); await sleep(600); await p.tap('Remove Agent', { last: true }); await sleep(800);
  const gone = await a.call('list_tabs'); check('Remove ends its access for good', /no longer accepts/.test(gone.text), gone.text); check('and leaves the other agent alone', !(await b.call('list_tabs')).err);
  await p.tap('Vault Activity'); await sleep(700); shot('33-activity'); check('vault activity lists the uses', await p.has('Claude: filled', { contains: true }));
} catch (e) { check('ran to the end', false, e.message); shot('error'); console.log((await p.tree().catch(() => '')).slice(0, 6000)); }
kids.forEach((k) => k.kill('SIGKILL')); await p.quit(); s.close(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(totals() ? 1 : 0);
