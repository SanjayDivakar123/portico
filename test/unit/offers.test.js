import test from 'node:test'; import assert from 'node:assert/strict'; import { world, PASS } from './helpers.js'; import { Offers } from '../../src/core/offers.js'; import { sameSite } from '../../src/core/util.js';
const S = 'https://accounts.example', nap = (ms = 40) => new Promise((r) => setTimeout(r, ms));
async function setup(o = {}) { const w = await world(), page = { state: { password: false }, loading: false, never: [] }; const f = new Offers({ vault: w.vault, wait: 5, loading: () => page.loading, probe: async () => page.state, never: () => page.never, ...o }); return { ...w, f, page, sign: async (username, password, site = S) => { f.report('t', site, site, { step: 'password', username, password }); f.report('t', site, site, { step: 'gone' }); await nap(); return f.view(); } }; }
test('name on one page, password on the next, across redirects', async () => {
  const w = await setup(); w.f.report('t', S, S, { step: 'user', username: 'me@example.com' }); w.f.report('t', S, S, { step: 'password', password: 'fake-pw-1' }); assert.equal(w.f.view(), null, 'not before anything happened');
  w.page.loading = true; w.f.navigated('t'); w.f.loaded('t'); await nap(); assert.equal(w.f.view(), null, 'waits for the redirects'); w.f.navigated('t'); w.page.loading = false; w.f.loaded('t'); await nap();
  assert.deepEqual(w.f.view(), { site: S, username: 'me@example.com', act: 'save', vault: 'open' }); assert.ok(!JSON.stringify(w.f.view()).includes('fake-pw')); w.f.navigated('t'); w.f.navigated('t'); assert.ok(w.f.view(), 'survives more pages');
  w.f.save(); assert.equal(w.f.view(), null); assert.equal(w.vault.login(w.vault.logins().at(-1).id).password, 'fake-pw-1');
});
test('update when changed, silence when the same, old password kept', async () => {
  const w = await setup(); await w.sign('a', 'fake-one-1'); w.f.save(); assert.equal(await w.sign('a', 'fake-one-1'), null); assert.equal((await w.sign('A', 'fake-two-2')).act, 'update'); w.f.save(); const l = w.vault.logins().filter((x) => x.origin === S); assert.equal(l.length, 1); assert.equal(l[0].past.length, 1); assert.ok(!JSON.stringify(l).includes('fake-')); assert.equal(w.vault.login(l[0].id).past[0].password, 'fake-one-1');
  assert.equal((await w.sign('', 'fake-three')).username, 'a', 'only one login there, so it is that one');
});
test('failed sign-ins are not offered, and an offer goes away if the site then says no', async () => {
  const w = await setup({ wait: 20 }); w.page.state = { password: true, error: true }; assert.equal(await w.sign('a', 'bad-password'), null); w.page.state = { password: true, empty: true }; assert.equal(await w.sign('a', 'bad-password'), null);
  w.f.report('t', S, S, { step: 'password', username: 'a', password: 'x-password' }); w.f.report('t', S, S, { step: 'failed' }); await nap(); assert.equal(w.f.view(), null);
  w.page.state = { password: false }; assert.ok(await w.sign('a', 'x-password')); w.page.state = { password: true, error: true }; await nap(120); assert.equal(w.f.view(), null);
});
test('no vault and locked vault still offer, then save without typing again', async () => {
  const w = await setup(); w.vault.lock(); assert.equal((await w.sign('a', 'fake-pw-9')).vault, 'locked'); await w.vault.unlock(PASS); w.f.save(); assert.equal(w.vault.logins().at(-1).username, 'a');
  const n = await setup(); Object.defineProperty(n.f, 'vault', { value: { exists: false, unlocked: false } }); assert.equal((await n.sign('a', 'fake-pw-9')).vault, 'none');
});
test('never for this site, insecure pages, strangers in frames, closed tabs', async () => {
  const w = await setup(); w.page.never = [S]; assert.equal(await w.sign('a', 'pw-pw-pw'), null); w.page.never = []; assert.equal(await w.sign('a', 'pw-pw-pw', 'http://plain.example'), null);
  w.f.report('t', 'https://ads.test', S, { step: 'password', username: 'a', password: 'pw' }); w.f.report('t', 'https://ads.test', S, { step: 'gone' }); await nap(); assert.equal(w.f.view(), null); assert.ok(await w.sign('a', 'pw-pw-pw')); w.f.closed('t'); assert.equal(w.f.view(), null);
  w.f.report('t', 'https://other.test', 'https://other.test', { step: 'user', username: 'wrong@example.com' }); assert.equal((await w.sign('', 'pw-pw-pw')).username, '', 'a name from another site is not used');
});
test('same site', () => { for (const [a, b, r] of [['https://a.example.com', 'https://b.example.com', true], ['https://a.co.uk', 'https://b.co.uk', false], ['https://x.shop.co.uk', 'https://shop.co.uk', true], ['https://a.github.io', 'https://b.github.io', false], ['http://a.com', 'https://a.com', true], ['http://a.a.com', 'https://b.a.com', false], ['http://1.2.3.4', 'http://9.2.3.4', false], ['https://com', 'https://a.com', false]]) assert.equal(sameSite(a, b), r, `${a} ${b}`); });
