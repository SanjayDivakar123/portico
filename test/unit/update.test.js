import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http'; import crypto from 'node:crypto'; import { execFileSync } from 'node:child_process';
import { tmp } from './helpers.js'; import { ID, make, pack } from '../update-fixtures.js'; import { Updater, signFeed, openFeed, newer, placeProblem } from '../../src/core/update.js';
const key = crypto.generateKeyPairSync('ed25519'), other = crypto.generateKeyPairSync('ed25519'), PUB = key.publicKey.export({ type: 'spki', format: 'pem' });
const until = async (f, ms = 15_000) => { for (const e = Date.now() + ms; ;) { const v = f(); if (v) return v; if (Date.now() > e) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 60)); } };

async function setup(t, { current = '0.2.0', ...o } = {}) {
  const root = fs.realpathSync(tmp()), www = path.join(root, 'www'), home = path.join(root, 'home'), apps = path.join(home, 'Applications'), dir = path.join(home, 'updates'); for (const d of [www, apps, dir]) fs.mkdirSync(d, { recursive: true });
  const app = make(apps, current), net = { feed: null, cut: 0, ranges: [], hits: 0, get: null };
  const s = http.createServer((q, r) => { net.hits++; if (q.url === '/feed.json') return r.end(typeof net.feed === 'string' ? net.feed : JSON.stringify(net.feed)); if (net.get) return net.get(q, r);
    let b = fs.readFileSync(path.join(www, path.basename(q.url.split('?')[0]))), from = +(/bytes=(\d+)-/.exec(q.headers.range)?.[1] ?? 0); net.ranges.push(from); r.writeHead(from ? 206 : 200, from ? { 'content-range': `bytes ${from}-${b.length - 1}/${b.length}`, 'content-length': b.length - from } : { 'content-length': b.length });
    b = b.subarray(from); if (net.cut > 0) { net.cut--; r.write(b.subarray(0, Math.floor(b.length / 2)), () => setTimeout(() => r.destroy(), 30)); } else r.end(b); });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); t.after(() => { s.closeAllConnections(); s.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const opener = path.join(root, 'open'); fs.writeFileSync(opener, `#!/bin/sh\napp=$1; shift; [ "$1" = --args ] && shift\nUPD="${dir}" "$app/Contents/MacOS/Portico" "$@" &\n`, { mode: 0o755 });
  const mk = (x = {}) => new Updater({ dir, current, bundleId: ID, arch: 'arm64', app, home, feed: `http://127.0.0.1:${s.address().port}/feed.json`, keys: [PUB], fetch, retry: 5, patience: 12, opener, ...o, ...x });
  const offer = (version, x = {}, k = key) => { const m = { ...pack(www, version, x), ...x.m }; net.feed = signFeed(m, k.privateKey); return m; };
  return { root, www, dir, home, app, net, mk, offer, version: () => /String>|<string>(\d[\d.]+)</.exec(fs.readFileSync(path.join(app, 'Contents/Info.plist'), 'utf8'))[1], runs: () => { try { return fs.readFileSync(path.join(dir, 'runs'), 'utf8').trim().split('\n'); } catch { return []; } } };
}
const dead = () => { const p = execFileSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' }); return +p; };

test('versions compare as numbers', () => { assert.ok(newer('0.10.0', '0.9.9')); assert.ok(!newer('0.2.0', '0.2.0')); assert.ok(!newer('0.1.9', '0.2.0')); });
test('a signed newer version downloads, verifies and waits; nothing restarts by itself', async (t) => {
  const w = await setup(t); w.offer('0.2.1'); const u = w.mk(); await u.begin(); await u.check(); const s = u.state(); assert.equal(s.status, 'ready', s.error); assert.deepEqual(s.found.notes, ['Better']); assert.ok(s.checked); assert.equal(w.version(), '0.2.0'); assert.equal(w.runs().length, 0);
  const again = w.mk(); await again.begin(); assert.equal(again.state().status, 'ready', 'still there after a restart'); const at = fs.readdirSync(w.www).length; await again.check(); assert.equal(again.state().status, 'ready'); assert.equal(w.net.ranges.length, 1, 'not downloaded twice'); assert.ok(at);
});
test('install swaps the app, opens the new one with the same arguments and keeps the old one', async (t) => {
  const w = await setup(t); w.offer('0.2.1'); const u = w.mk(); await u.begin(); await u.check(); await u.install(['--profile-dir=/x y'], dead());
  await until(() => fs.existsSync(path.join(w.dir, 'result.json'))); assert.equal(JSON.parse(fs.readFileSync(path.join(w.dir, 'result.json'))).status, 'updated'); assert.equal(w.version(), '0.2.1'); assert.deepEqual(w.runs(), ['0.2.1 --profile-dir=/x y']);
  assert.match(fs.readFileSync(path.join(w.dir, 'previous/Portico.app/Contents/Info.plist'), 'utf8'), /0\.2\.0/); assert.doesNotMatch(fs.readFileSync(path.join(w.dir, 'install.log'), 'utf8'), /two renames/);
});
test('the first start after an update leaves the old app for the installer', async (t) => { const w = await setup(t); w.offer('0.2.1'); const u = w.mk(); await u.begin(); await u.check(); const n = w.mk({ current: '0.2.1' }); await n.begin(); assert.ok(fs.existsSync(n.next)); assert.match(n.state().note, /updated to 0\.2\.1/); });
test('a new version that does not start is rolled back and not offered again by itself', async (t) => {
  const w = await setup(t); w.offer('0.2.1', { broken: true }); const u = w.mk(); await u.begin(); await u.check(); await u.install([], dead()); await until(() => fs.existsSync(path.join(w.dir, 'result.json')), 25_000); await until(() => w.runs().length >= 2);
  assert.equal(w.version(), '0.2.0'); assert.match(w.runs().at(-1), /^0\.2\.0/); const b = w.mk(); await b.begin(); assert.match(b.state().note, /0\.2\.1 did not start.*back to 0\.2\.0/); await b.check(); assert.equal(b.state().status, 'current'); await b.check({ manual: true }); assert.equal(b.state().status, 'ready');
});
test('bad signatures and altered lists are refused before anything is downloaded', async (t) => {
  const w = await setup(t), m = w.offer('0.2.1'), good = w.net.feed, u = w.mk(); await u.begin();
  for (const bad of [signFeed(m, other.privateKey), { ...good, signed: good.signed.replace('0.2.1', '9.9.9') }, { signed: good.signed }, { signed: good.signed, sig: '' }, {}, null, 'not json', m, { signed: good.signed, sig: crypto.sign(null, Buffer.from(good.signed), key.privateKey).toString('base64') }]) {
    w.net.feed = bad; await u.check(); assert.match(u.state().error, /not signed|not valid/); assert.notEqual(u.state().status, 'ready'); }
  assert.equal(w.net.ranges.length, 0);
});
test('older, equal and foreign versions are refused, even when signed', async (t) => {
  const w = await setup(t), u = w.mk(); await u.begin(); for (const v of ['0.1.0', '0.2.0', '0.1.99']) { w.offer(v); await u.check(); assert.equal(u.state().status, 'current', v); }
  for (const m of [{ id: 'other.app' }, { arch: 'x64' }, { version: '0.2.1-beta' }, { file: '../x.zip' }, { size: -1 }, { minSystem: '99.0.0' }]) { w.net.feed = signFeed({ ...pack(w.www, '0.2.1'), ...m }, key.privateKey); const x = w.mk({ system: '27.0' }); await x.check(); assert.match(x.state().error, /not meant|needs macOS 99/); }
  assert.equal(w.net.ranges.length, 0);
});
test('a tampered archive is thrown away', async (t) => {
  const w = await setup(t), m = w.offer('0.2.1'), f = path.join(w.www, m.file), b = fs.readFileSync(f); b[b.length >> 1] ^= 1; fs.writeFileSync(f, b); const u = w.mk(); await u.begin(); await u.check(); assert.match(u.state().error, /does not match/); assert.equal(u.state().status, 'available'); assert.ok(!fs.existsSync(u.next)); assert.ok(!fs.readdirSync(w.dir).some((x) => x.endsWith('.part')));
  fs.writeFileSync(f, Buffer.concat([b, b])); await u.check(); assert.match(u.state().error, /larger/);
});
test('right signature on the list but the wrong app inside is refused', async (t) => {
  const w = await setup(t); for (const x of [{ id: 'evil.app' }, { m: { cdhash: 'a'.repeat(40) } }]) { w.offer('0.2.1', x); const u = w.mk(); await u.begin(); await u.check(); assert.match(u.state().error, /different app|not the one/); assert.ok(!fs.existsSync(u.next)); }
});
test('an app without the right Apple team signature is refused', async (t) => { const w = await setup(t); w.offer('0.2.1'); const u = w.mk({ team: 'GB46WUD328' }); await u.begin(); await u.check(); assert.match(u.state().error, /not signed by the maker/); assert.ok(!fs.existsSync(u.next)); });
test('an app changed on disk after the download is not installed', async (t) => { const w = await setup(t); w.offer('0.2.1'); const u = w.mk(); await u.begin(); await u.check(); fs.appendFileSync(path.join(u.next, 'Contents/Resources/pad'), 'x'); await assert.rejects(u.install([], dead()), /damaged/); assert.equal(w.version(), '0.2.0'); assert.ok(!fs.existsSync(u.next)); });
test('a lost connection resumes where it stopped', async (t) => { const w = await setup(t); w.offer('0.2.1', { pad: 400_000 }); w.net.cut = 2; const u = w.mk(); await u.begin(); await u.check(); assert.equal(u.state().status, 'ready', u.state().error); assert.equal(w.net.ranges.length, 3); assert.ok(w.net.ranges[1] > 0 && w.net.ranges[2] > w.net.ranges[1]); });
test('a server that stays away gives a plain message, and the next check continues', async (t) => { const w = await setup(t); w.offer('0.2.1', { pad: 200_000 }); w.net.get = (q, r) => r.destroy(); const u = w.mk(); await u.begin(); await u.check(); assert.match(u.state().error, /connection was lost/); w.net.get = null; await u.check(); assert.equal(u.state().status, 'ready'); const off = w.mk({ feed: 'http://127.0.0.1:1/feed.json', current: '0.2.0' }); await off.check(); assert.match(off.state().error, /connection/); });
test('low disk space, downloads folder, no permission, switched off', async (t) => {
  const w = await setup(t); w.offer('0.2.1'); let u = w.mk({ free: () => 1e6 }); await u.begin(); await u.check(); assert.match(u.state().error, /Not enough free space.*0\.0 GB/);
  assert.equal(placeProblem('/private/var/folders/x/AppTranslocation/1/d/Portico.app', w.home), 'move'); assert.equal(placeProblem(`${w.home}/Downloads/Portico.app`, w.home), 'move'); fs.chmodSync(path.dirname(w.app), 0o500); assert.equal(placeProblem(w.app, w.home), 'permission');
  u = w.mk(); await u.begin(); await u.check(); assert.equal(u.state().status, 'available'); assert.equal(u.state().place, 'permission'); assert.equal(w.net.ranges.length, 0); fs.chmodSync(path.dirname(w.app), 0o700);
  u = w.mk({ auto: () => false }); await u.begin(); await u.check({ manual: true }); assert.equal(u.state().status, 'available'); assert.equal(w.net.ranges.length, 0); await u.download(); assert.equal(u.state().status, 'ready');
});
