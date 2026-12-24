import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path';
import { world, PASS, SECRET, CARD, tmp } from './helpers.js'; import { Vault, parseCsv } from '../../src/core/vault.js'; import { writeJson } from '../../src/core/util.js';

test('nothing readable on disk, owner-only file, reopens with the passphrase only', async () => {
  const w = await world(); const f = path.join(w.dir, 'vault.json'); const raw = fs.readFileSync(f, 'utf8');
  for (const s of [SECRET, CARD, 'shop.example', 'fake@example.com', 'grants']) assert.ok(!raw.includes(s));
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  const v = new Vault(f);
  await assert.rejects(v.unlock('wrong passphrase'), /not right/); assert.equal(v.unlocked, false);
  assert.throws(() => v.logins(), /locked/);
  await v.unlock(PASS); assert.equal(v.login(w.login).password, SECRET);
  assert.ok(!JSON.stringify([v.logins(), v.cards()]).includes(SECRET)); assert.ok(!JSON.stringify(v.cards()).includes(CARD));
});
test('tampering is detected', async () => {
  const w = await world(); const f = path.join(w.dir, 'vault.json'); const j = JSON.parse(fs.readFileSync(f));
  const b = Buffer.from(j.body.ct, 'base64'); b[3] ^= 1; j.body.ct = b.toString('base64'); fs.writeFileSync(f, JSON.stringify(j));
  await assert.rejects(new Vault(f).unlock(PASS));
});
test('passphrase change', async () => {
  const w = await world(); await assert.rejects(w.vault.changePassphrase('nope nope nope', 'another good one'));
  await w.vault.changePassphrase(PASS, 'another good one'); w.vault.lock();
  await assert.rejects(w.vault.unlock(PASS)); await w.vault.unlock('another good one'); assert.equal(w.vault.login(w.login).password, SECRET);
});
test('short passphrases, bad cards and insecure sites are refused', async () => {
  await assert.rejects(new Vault(path.join(tmp(), 'v')).create('short')); const w = await world();
  assert.throws(() => w.vault.saveCard({ number: '4242424242424241', exp: '12/30' })); assert.throws(() => w.vault.saveLogin({ origin: 'http://shop.example', password: 'x' }));
});
test('csv import', async () => {
  const w = await world(); const rows = parseCsv('name,url,username,password\r\n"A, Inc",https://a.example/login,u,"p""q,1"\r\nbad,http://b.example,u,p\n');
  assert.deepEqual(w.vault.importLogins(rows), { added: 1, skipped: 1 }); assert.equal(w.vault.logins().find((l) => l.title === 'A, Inc').origin, 'https://a.example');
});
test('writing survives a temp file that vanishes, and leaves nothing behind when it cannot write', () => {
  const d = tmp(), f = path.join(d, 'a.json'), real = fs.renameSync; let n = 0; fs.renameSync = (a, b) => { if (!n++) fs.rmSync(a); return real(a, b); };
  try { writeJson(f, { ok: 1 }); } finally { fs.renameSync = real; } assert.equal(JSON.parse(fs.readFileSync(f)).ok, 1); assert.equal(n, 2);
  fs.chmodSync(d, 0o500); assert.throws(() => writeJson(f, { ok: 2 })); fs.chmodSync(d, 0o700); assert.deepEqual(fs.readdirSync(d), ['a.json']); assert.equal(JSON.parse(fs.readFileSync(f)).ok, 1);
});
