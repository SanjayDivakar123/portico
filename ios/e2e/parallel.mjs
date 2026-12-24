// Several tasks at once for one agent, with the real connector: UDID=<booted simulator> node ios/e2e/parallel.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { puppet, check, totals, shot, sim, UDID, APP, sleep } from './lib.mjs';
import { site } from './site.mjs';
const s = await site(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portico-ios-e2e-'));
const env = { ...process.env, PORTICO_AGENT_DIR: path.join(dir, 'agent') }, tool = path.join(dir, 'portico-agent.mjs'); let l;
// A small made-up agent. It notes when it starts and ends, and which tabs it can see.
fs.writeFileSync(path.join(dir, 'fake.mjs'), `import {spawn} from 'node:child_process';import readline from 'node:readline';import fs from 'node:fs';
let task='';for await(const d of process.stdin)task+=d;const name=/job [a-z]+/.exec(task)[0];const id=process.env.PORTICO_TASK_ID;const note=(x)=>fs.appendFileSync(${JSON.stringify(path.join(dir, 'notes'))},JSON.stringify({name,id,at:Date.now(),...x})+'\\n');note({start:true});
const c=spawn('node',[${JSON.stringify(tool)},'mcp']);let n=0;const w=new Map();readline.createInterface({input:c.stdout}).on('line',l=>{const m=JSON.parse(l);w.get(m.id)?.(m)});
const call=(name,a)=>new Promise(f=>{w.set(++n,m=>f(m.result?.content[0].text??''));c.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method:'tools/call',params:{name,arguments:a}})+'\\n')});
await call('update_task',{task_id:id,text:'Working on '+name});const t=JSON.parse(await call('open_tab',{url:${JSON.stringify(s.url)}+'/long'}));
await new Promise(r=>setTimeout(r,/long/.test(task)?90000:32000));const tabs=JSON.parse(await call('list_tabs')).tabs.length;const page=await call('read_page',{tab_id:t.tab_id});note({end:true,tabs,read:/needle|Paragraph/.test(page)});
console.log('Finished '+name);process.exit(0)`);
const notes = () => { try { return fs.readFileSync(path.join(dir, 'notes'), 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; } };
const p = await puppet(), send = async (t) => { await p.tap('task-text'); await p.type(t); await p.tap('Send'); await sleep(500); };
try {
  try { sim('uninstall', UDID, APP); } catch {}
  sim('install', UDID, new URL('../.dd/Build/Products/Debug-iphonesimulator/Portico.app', import.meta.url).pathname);
  await p.ui('launch'); await sleep(1500); await p.tap('Menu'); await sleep(700); await p.tap('Agents', { type: 'button' }); await p.ui('flip', 'connect', { type: 'switch' }); await sleep(1500);
  await p.tap('pair'); await p.tap('agent-name'); await p.type('Claude\n'); const r = spawnSync('sh', ['-c', (await p.label('pair-command')).label], { cwd: dir, env, encoding: 'utf8' }); check('pairs', r.status === 0, r.stderr);
  await p.tap('Done', { type: 'button' }); await sleep(600); if (await p.has('pair', { wait: 1 })) await p.tap('Done', { type: 'button' });
  l = spawn('node', [tool, 'listen', '--exec', `node "${dir}/fake.mjs"`], { env }); let log = ''; l.stderr.on('data', (d) => { log += d; }); await sleep(4000);
  await p.tap('Tasks', { contains: true, type: 'button' });
  for (const t of ['job one', 'job two', 'job long', 'job four']) await send(t);
  await sleep(6000); shot('40-parallel'); let st = notes().filter((x) => x.start); check('three start together, the fourth waits', st.length === 3 && !st.some((x) => x.name === 'job four'), JSON.stringify(notes()) + log);
  await p.tap('job long', { contains: true }); await sleep(600); await p.tap('Stop This Task'); check('one of them can be stopped', await p.has('Stopped', { wait: 6 })); await sleep(5000);
  check('its place goes to the fourth', notes().some((x) => x.start && x.name === 'job four'), log);
  await sleep(48000); const end = notes().filter((x) => x.end); check('the others carry on and finish', ['job one', 'job two', 'job four'].every((n) => end.some((x) => x.name === n && x.read)) && !end.some((x) => x.name === 'job long'), JSON.stringify(notes()) + log);
  check('each saw only its own tab', end.length > 0 && end.every((x) => x.tabs === 1), JSON.stringify(end));
  await p.ui('at', '', { x: 0.08, y: 0.105 }); await sleep(800); shot('41-parallel-done'); for (const n of ['one', 'two', 'four']) check(`result of job ${n} is shown`, await p.has(`Finished job ${n}`, { contains: true, wait: 4 }));
} catch (e) { check('ran to the end', false, e.message); shot('error'); console.log((await p.tree().catch(() => '')).slice(0, 5000)); }
l?.kill('SIGINT'); await sleep(500); l?.kill('SIGKILL'); await p.quit(); s.close(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(totals() ? 1 : 0);
