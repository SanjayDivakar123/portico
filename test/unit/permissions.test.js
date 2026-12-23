import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path';
import { world, SECRET, CARD, code, PASS } from './helpers.js'; import { AgentRegistry } from '../../src/core/agents.js';
const S = 'https://shop.example'; const soon = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('a new agent has no access at all', async () => {
  const w = await world(), { agent } = w.pair(), p = w.page(S);
  for (const [k, i] of [['login', w.login], ['card', w.card]]) {
    await assert.rejects(w.broker.fill(agent, k, i, p), code('not_allowed')); await assert.rejects(w.broker.list(agent, k, S), code('not_allowed'));
    await assert.rejects(w.broker.reveal(agent, k, i, k === 'login' ? 'password' : 'number'), code('not_allowed'));
  }
  assert.equal(p.got, null); assert.equal(w.broker.prompts().length, 0);
});

// Full matrix: access x reveal, for both kinds.
for (const kind of ['login', 'card']) for (const access of ['off', 'ask', 'allow']) for (const reveal of ['off', 'ask', 'allow'])
  test(`matrix ${kind} access=${access} reveal=${reveal}`, async () => {
    const w = await world({ wait: 60 }), { agent } = w.pair(), p = w.page(S), item = kind === 'login' ? w.login : w.card, field = kind === 'login' ? 'password' : 'number', value = kind === 'login' ? SECRET : CARD;
    if (kind === 'card') w.vault.setCardSites(w.card, [S]);
    w.allow(agent, kind === 'login' ? 'passwords' : 'cards', access, reveal);
    const other = kind === 'login' ? 'card' : 'login'; // the other kind stays off
    await assert.rejects(w.broker.fill(agent, other, other === 'login' ? w.login : w.card, p), code('not_allowed'));
    const expect = async (fn, level, ok) => {
      if (level === 'off') { await assert.rejects(fn(), code('not_allowed')); assert.equal(w.broker.prompts().length, 0); }
      if (level === 'allow') { ok(await fn()); assert.equal(w.broker.prompts().length, 0); }
      if (level === 'ask') {
        await assert.rejects(fn(), code('waiting_for_user')); assert.equal(w.broker.prompts().length, 1);
        w.broker.decide(w.broker.prompts()[0].id, true); ok(await fn()); // approval given between two calls
        await assert.rejects(fn(), code('waiting_for_user')); // and it worked once only
        w.broker.decide(w.broker.prompts()[0].id, false); await assert.rejects(fn(), code('denied'));
      }
    };
    const order = ['off', 'ask', 'allow'], eff = order[Math.min(order.indexOf(access), order.indexOf(reveal))];
    await expect(() => w.broker.fill(agent, kind, item, p), access, (r) => { assert.ok(!JSON.stringify(r).includes(value)); assert.ok(p.got); });
    await expect(() => w.broker.reveal(agent, kind, item, field), eff, (r) => assert.equal(r, value));
    const log = fs.readFileSync(w.audit.file, 'utf8'); assert.ok(!log.includes(SECRET) && !log.includes(CARD)); assert.ok(log.trim().split('\n').length >= 2);
  });

test('logins never fill on another site, even with Allow', async () => {
  const w = await world(), { agent } = w.pair(); w.allow(agent, 'passwords', 'allow', 'off');
  for (const o of ['https://evil.example', 'http://shop.example', 'https://shop.example.evil.com', 'https://www.shop.example', 'https://shop.example:8443', null]) {
    const p = w.page(o); await assert.rejects(w.broker.fill(agent, 'login', w.login, p), (e) => ['wrong_site', 'insecure_page'].includes(e.code)); assert.equal(p.got, null);
  }
});
test('page that changes site while the prompt is open gets nothing', async () => {
  const w = await world(), { agent } = w.pair(), p = w.page(S); w.allow(agent, 'passwords', 'ask');
  const r = w.broker.fill(agent, 'login', w.login, p); await soon(); p.url = 'https://evil.example'; w.broker.decide(w.broker.prompts()[0].id, true);
  await assert.rejects(r, code('wrong_site')); assert.equal(p.got, null);
});
test('cards ask on a new site even with Allow, and can remember it', async () => {
  const w = await world(), { agent } = w.pair(), p = w.page(S); w.allow(agent, 'cards', 'allow');
  const r = w.broker.fill(agent, 'card', w.card, p); await soon(); assert.equal(w.broker.prompts()[0].newSite, true); w.broker.decide(w.broker.prompts()[0].id, true, { remember: true }); await r;
  await w.broker.fill(agent, 'card', w.card, p); const evil = w.page('https://evil.example'); await assert.rejects(w.broker.fill(agent, 'card', w.card, evil), code('waiting_for_user')); assert.equal(evil.got, null);
});
test('revoke and permission change win over an open prompt', async () => {
  for (const how of ['revoke', 'off', 'lock']) {
    const w = await world(), { agent } = w.pair(), p = w.page(S); w.allow(agent, 'passwords', 'ask');
    const r = w.broker.fill(agent, 'login', w.login, p); r.catch(() => {}); await soon(); const id = w.broker.prompts()[0].id;
    if (how === 'revoke') w.registry.revoke(agent.id); if (how === 'off') w.allow(agent, 'passwords', 'off'); if (how === 'lock') w.vault.lock();
    w.broker.decide(id, true); await assert.rejects(r); assert.equal(p.got, null);
  }
});
test('two identical waiting calls share one approval, only one succeeds', async () => {
  const w = await world(), { agent } = w.pair(), p = w.page(S); w.allow(agent, 'passwords', 'ask');
  const rs = Promise.allSettled([1, 2].map(() => w.broker.fill(agent, 'login', w.login, p))); await soon(); w.broker.decide(w.broker.prompts()[0].id, true);
  assert.equal((await rs).filter((r) => r.status === 'fulfilled').length, 1);
});
test('locked vault: prompts to unlock only for agents with access', async () => {
  const w = await world(), a = w.pair('A').agent, b = w.pair('B').agent, p = w.page(S); w.allow(a, 'passwords', 'allow'); w.vault.lock();
  await assert.rejects(w.broker.fill(b, 'login', w.login, p), code('not_allowed')); assert.equal(w.broker.prompts().length, 0);
  const r = w.broker.fill(a, 'login', w.login, p); await soon(); assert.equal(w.broker.prompts()[0].type, 'unlock'); await w.vault.unlock(PASS); await r; assert.equal(p.got.password, SECRET);
});
test('editing agents.json cannot grant vault access', async () => {
  const w = await world(), { agent } = w.pair(), f = path.join(w.dir, 'agents.json'); const j = JSON.parse(fs.readFileSync(f));
  Object.assign(j[0], { hint: { passwords: 'allow', cards: 'allow' }, passwords: { access: 'allow' }, tabs: 'all' }); fs.writeFileSync(f, JSON.stringify(j));
  const reg = new AgentRegistry(f); w.broker.registry = reg; await assert.rejects(w.broker.fill(reg.get(agent.id), 'login', w.login, w.page(S)), code('not_allowed'));
});
test('a denied request cannot be repeated at once', async () => {
  const w = await world(), { agent } = w.pair(), p = w.page(S); w.allow(agent, 'passwords', 'ask');
  const r = w.broker.fill(agent, 'login', w.login, p); r.catch(() => {}); await soon(); w.broker.decide(w.broker.prompts()[0].id, false); await assert.rejects(r, code('denied'));
  await assert.rejects(w.broker.fill(agent, 'login', w.login, p), code('denied')); assert.equal(w.broker.prompts().length, 0);
});
