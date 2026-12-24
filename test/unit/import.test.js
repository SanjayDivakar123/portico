import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { tmp } from './helpers.js'; import { fakeHome, snssFile, mozLz4File, NOW } from '../fixtures.js';
import { Importer, SOURCES } from '../../src/core/importers.js'; import { snss, mozLz4, bplist } from '../../src/core/formats.js'; import { Bookmarks } from '../../src/core/bookmarks.js'; import { parseCsv } from '../../src/core/vault.js'; import { world } from './helpers.js';

const home = tmp(), done = fakeHome(home), scratch = path.join(tmp(), 's'), imp = new Importer({ home, scratch }); test.after(done);
const files = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : e.isFile() ? [path.join(d, e.name)] : []));
const print = () => files(home).map((f) => `${f} ${fs.statSync(f).mtimeMs} ${crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex')}`).join('\n');

test('finds every supported browser and its profiles', () => {
  assert.deepEqual(imp.detect().map((s) => s.id), SOURCES.map((s) => s.id)); assert.deepEqual(new Importer({ home: tmp(), scratch }).detect(), []);
  const c = imp.profiles('chrome'); assert.deepEqual(c.profiles, [{ id: 'Default', name: 'Person 1' }, { id: 'Profile 1', name: 'Work' }]); assert.equal(c.open, true); assert.equal(imp.profiles('edge').open, false); assert.deepEqual(imp.profiles('firefox').profiles.map((p) => p.name), ['default-release']); assert.equal(imp.profiles('opera').profiles.length, 1);
});
test('reads every Chromium-type browser, changes nothing in it, and leaves no copy behind', () => {
  const before = print();
  for (const id of ['chrome', 'edge', 'brave', 'vivaldi', 'opera', 'chromium']) {
    const r = imp.read(id, id === 'opera' ? '.' : 'Default'); assert.deepEqual(r.problems, [], id);
    assert.deepEqual(r.bookmarks.map((b) => [b.folder, b.url]), [['', `https://${id}.example/bar`], ['Work / Design', `https://${id}.example/deep`], ['Other', `https://${id}.example/other`]]);
    assert.equal(r.history.length, 1); assert.equal(r.history[0].n, 7); assert.ok(Math.abs(r.history[0].t - NOW) < 2); // chrome's rows are only in its -wal file
    assert.deepEqual(r.spaces[0].tabs.map((t) => [t.url, t.pinned]), [['https://pinned.example/', true], ['https://open.example/page', false]]); assert.equal(r.spaces[0].tabs[1].title, 'Open page é');
    assert.deepEqual(r.extensions, [{ id: 'a'.repeat(32), name: 'Nice Blocker', on: true, store: true }]); assert.ok(!JSON.stringify(r).includes('SECRET'));
  }
  assert.equal(print(), before); assert.deepEqual(fs.readdirSync(scratch), []);
});
test('Arc: spaces, favorites, folders, split pairs and today tabs, per profile', () => {
  const r = imp.read('arc', 'Default'); assert.deepEqual(r.problems, []); assert.deepEqual(r.spaces.map((s) => s.name), ['Personal', 'Empty one']);
  assert.deepEqual(r.spaces[0].tabs.map((t) => [t.title, t.pinned, t.folder]), [['Favorite', true, ''], ['My mail', true, ''], ['News', true, 'Reading'], ['Later page', true, 'Reading / Later'], ['Left', true, ''], ['Right', true, ''], ['Today', false, '']]);
  const w = imp.read('arc', 'Profile 1'); assert.deepEqual(w.spaces.map((s) => [s.name, s.part, s.tabs.length]), [['Client work', 'arc-profile-1', 1]]); assert.equal(w.bookmarks[0].url, 'https://arc-work.example/bar');
});
test('Firefox and Safari', () => {
  const f = imp.read('firefox', 'Profiles/abc.default-release'); assert.deepEqual(f.problems, []); assert.deepEqual(f.bookmarks.map((b) => [b.folder, b.title]), [['', 'Fox home'], ['Recipes', 'Soup']]); assert.equal(f.history.length, 1); assert.ok(Math.abs(f.history[0].t - NOW) < 2);
  assert.deepEqual(f.spaces[0].tabs.map((t) => [t.url, t.pinned]), [['https://fox.example/second', false], ['https://fox.example/pin', true]]); assert.deepEqual(f.extensions.map((e) => [e.name, e.store]), [['Fox Blocker', false]]);
  const s = imp.read('safari', 'main'); assert.deepEqual(s.problems, []); assert.deepEqual(s.bookmarks.map((b) => [b.folder, b.title]), [['', 'Compass ★ page'], ['Trips', 'Lisbon'], ['Reading List', 'Long read']]); assert.equal(s.history[0].title, 'Compass'); assert.ok(Math.abs(s.history[0].t - NOW) < 2); assert.equal(s.spaces[0].tabs[0].url, 'https://tab-one.example/');
});
test('blocked files say so; missing profiles and damaged files do not stop the rest', () => {
  const h = tmp(); const end = fakeHome(h), i = new Importer({ home: h, scratch }); fs.chmodSync(path.join(h, 'Library/Safari'), 0); try { assert.throws(() => i.profiles('safari'), (e) => e.code === 'needs_access'); } finally { fs.chmodSync(path.join(h, 'Library/Safari'), 0o700); }
  const p = path.join(h, 'Library/Application Support/Microsoft Edge/Default'); fs.writeFileSync(path.join(p, 'Bookmarks'), '{oops'); fs.writeFileSync(path.join(p, 'History'), 'not a database at all, clearly'); const r = i.read('edge', 'Default'); assert.equal(r.problems.length, 2); assert.equal(r.spaces[0].tabs.length, 2); assert.deepEqual(fs.readdirSync(scratch), []); end();
  for (const bad of ['../../etc', 'Profile 9', '']) assert.throws(() => imp.read('chrome', bad), /not found/); assert.throws(() => imp.read('nope', 'x'), /not found/);
});
test('file readers refuse damaged input', () => {
  const s = mozLz4File({ a: 'hello hello hello hello hello', b: 'x'.repeat(5000) }); assert.equal(mozLz4(s).b.length, 5000); for (let i = 0; i < 300; i++) { const b = Buffer.from(s); b[12 + (i % (b.length - 12))] ^= 1 + (i % 255); try { mozLz4(b); } catch {} } assert.throws(() => mozLz4(Buffer.from('nothing here at all')));
  assert.throws(() => snss(Buffer.from('nope'))); const n = snssFile(); for (let i = 8; i < n.length; i++) snss(n.subarray(0, i)); assert.throws(() => bplist(Buffer.alloc(64)));
  const p = fs.readFileSync(path.join(home, 'Library/Safari/Bookmarks.plist')); for (let i = 0; i < 400; i++) { const b = Buffer.from(p); b[(i * 7) % b.length] ^= 0x55; try { bplist(b); } catch {} }
});
test('bookmarks merge without duplicates', () => {
  const f = path.join(tmp(), 'b.json'), b = new Bookmarks(f), list = imp.read('chrome', 'Default').bookmarks; assert.deepEqual(b.merge(list), { added: 3, skipped: 0 }); assert.deepEqual(new Bookmarks(f).merge(list), { added: 0, skipped: 3 }); assert.throws(() => b.add({ url: 'javascript:1' }));
});
test('password exports from Chrome, Firefox and Safari', async () => {
  const w = await world(); for (const [csv, user] of [['name,url,username,password,note\nA,https://c.example/login,cu,cp,\n', 'cu'], ['"url","username","password","httpRealm","formActionOrigin","guid"\n"https://f.example","fu","fp","","","{1}"\n', 'fu'], ['Title,URL,Username,Password,Notes,OTPAuth\nS,https://s.example/,su,sp,,\n', 'su']]) { const rows = parseCsv(csv); assert.deepEqual(w.vault.importLogins(rows), { added: 1, skipped: 0 }); assert.deepEqual(w.vault.importLogins(rows), { added: 0, skipped: 1 }); assert.ok(w.vault.logins().some((l) => l.username === user)); }
});
