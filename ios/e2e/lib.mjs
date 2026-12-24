// Drives the app in a simulator through real taps (PorticoUITests/Puppet.swift). Needs a booted simulator and scripts/build.sh build-for-testing.
import http from 'node:http';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const IOS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const APP = 'io.github.sanjaydivakar123.portico.ios';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const UDID = process.env.UDID, SHOTS = process.env.SHOTS ?? '/tmp/portico-ios-shots';
if (!UDID) throw new Error('Set UDID to a booted simulator.');
export const sim = (...a) => execFileSync('xcrun', ['simctl', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
execFileSync('mkdir', ['-p', SHOTS]);
export const shot = (name) => { sim('io', UDID, 'screenshot', path.join(SHOTS, `${name}.png`)); };
export const face = (ok = true) => sim('spawn', UDID, 'notifyutil', '-p', `com.apple.BiometricKit_Sim.${ok ? 'pearl.match' : 'pearl.nomatch'}`);

let n = 0, bad = 0;
export const check = (name, ok, extra = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  ${String(extra).slice(0, 600)}`}`); return ok; };
export const totals = () => { console.log(`${n - bad}/${n} passed`); return bad; };

export async function puppet() {
  let give, got;
  const server = http.createServer(async (q, r) => {
    let b = ''; for await (const c of q) b += c;
    const cmd = new Promise((f) => { give = f; });
    got?.(JSON.parse(b));
    const c = await cmd; r.end(JSON.stringify(c)); if (c.op === 'quit') server.close();
  });
  await new Promise((f) => server.listen(0, '127.0.0.1', f));
  const first = new Promise((f) => { got = f; });
  const run = spawn('xcodebuild', ['test-without-building', '-project', 'Portico.xcodeproj', '-scheme', 'Portico', '-destination', `id=${UDID}`, '-derivedDataPath', '.dd', '-collect-test-diagnostics', 'never', '-only-testing:PorticoUITests/Puppet/testPuppet'],
    { cwd: IOS, env: { ...process.env, TEST_RUNNER_PUPPET: `http://127.0.0.1:${server.address().port}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; for (const s of [run.stdout, run.stderr]) s.on('data', (d) => { log = (log + d).slice(-20000); });
  run.on('exit', (c) => { if (!done) { console.error(log.slice(-3000)); process.exit(1); } });
  let done = false; await first;
  const raw = async (c) => { const p = new Promise((f) => { got = f; }); give(c); return p; };
  const ui = async (op, id, more = {}) => { const r = await raw({ op, id, ...more }); if (!r.ok && !['exists', 'gone'].includes(op)) throw new Error(`${op} ${id}: ${r.error}`); return r; };
  return { ui, tap: (id, m) => ui('tap', id, m), type: (text) => ui('type', '', { text }), has: async (id, m) => (await ui('exists', id, m)).ok, gone: async (id, m) => (await ui('gone', id, m)).ok, label: (id, m) => ui('label', id, m), tree: async () => (await ui('tree')).tree,
    quit: async () => { done = true; give({ op: 'quit' }); await Promise.race([new Promise((f) => run.on('exit', f)), sleep(8000)]); run.kill('SIGKILL'); } };
}
export async function go(p, address) { await p.tap('address'); await p.ui('exists', 'address-field'); await p.type(`${address}\n`); }
