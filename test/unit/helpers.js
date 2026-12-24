import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { Vault } from '../../src/core/vault.js'; import { AgentRegistry } from '../../src/core/agents.js';
import { Audit } from '../../src/core/audit.js'; import { Broker } from '../../src/core/broker.js';
import { Redactor } from '../../src/core/redact.js'; import { Tasks } from '../../src/core/tasks.js';
import { Activity } from '../../src/core/activity.js'; import { AgentServer } from '../../src/core/server.js';

export const PASS = 'test passphrase only', SECRET = 'fake-P@ss w0rd/1', CARD = '4242424242424242';
export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'portico-test-'));

export async function world({ wait = 300, now, ttl } = {}) {
  const dir = tmp();
  const vault = new Vault(path.join(dir, 'vault.json'), { N: 2 ** 12 });
  await vault.create(PASS);
  const login = vault.saveLogin({ origin: 'https://shop.example', username: 'fake@example.com', password: SECRET });
  const card = vault.saveCard({ number: CARD, exp: '12/30', cvc: '123', holder: 'Test Person' });
  const registry = new AgentRegistry(path.join(dir, 'agents.json'), { now, ttl });
  const audit = new Audit(path.join(dir, 'audit.jsonl')), redactor = new Redactor();
  const broker = new Broker({ vault, registry, audit, redactor, wait });
  const tasks = new Tasks(path.join(dir, 'tasks.json')), activity = new Activity(registry);
  activity.on('stopped', (id) => { for (const a of registry.list()) if (!id || a.id === id) broker.dropAgent(a.id); });
  const pair = (name = 'Tester') => { const { code } = registry.createCode(name); const r = registry.redeem(code); return { token: r.token, agent: r.agent }; };
  const allow = (agent, kind, access, reveal = 'off') => {
    vault.setGrant(agent.tokenHash, kind, 'access', access); vault.setGrant(agent.tokenHash, kind, 'reveal', reveal);
    const g = vault.grant(agent.tokenHash); registry.update(agent.id, { hint: { passwords: g.passwords.access, cards: g.cards.access } });
  };
  const page = (origin) => { const p = { tabId: 't1', url: origin, got: null, origin: () => p.url, fill: async (o, d) => { p.got = d; return ['username', 'password']; } }; return p; };
  return { dir, vault, login, card, registry, audit, redactor, broker, tasks, activity, pair, allow, page };
}

export function fakeDriver() {
  const tabs = new Map([['user1', { id: 'user1', owner: null, title: 'Private', url: 'https://private.example/', space: 'Home' }]]);
  const d = { text: 'hello', filled: null, tab: (i) => tabs.get(i) ?? null, tabs: () => [...tabs.values()],
    open: async (url, a) => { const t = { id: `t${tabs.size}`, owner: a.id, task: a.taskId ?? null, title: 'T', url, space: 'Home' }; tabs.set(t.id, t); return t; },
    close: (i) => tabs.delete(i), activate() {}, navigate: async (i, { url }) => { tabs.get(i).url = url; return tabs.get(i); },
    origin: (i) => new URL(tabs.get(i).url).origin, read: async (i) => ({ title: 'T', url: tabs.get(i).url, text: d.text }), type: async (i, r, { text }) => { d.typed = [...(d.typed ?? []), [i, text]]; await new Promise((ok) => setTimeout(ok, 50)); return 'Typed.'; },
    fill: async (i, k, o, data) => { d.filled = data; return ['username', 'password']; },
    waitFor: (i, t, ms) => new Promise((r) => setTimeout(() => r('ok'), ms)) };
  return d;
}
export async function serve(w, opts = {}) {
  const driver = fakeDriver();
  const server = new AgentServer({ ...w, driver, connectorFile: new URL('../../connector/portico-agent.mjs', import.meta.url).pathname, port: 20000 + Math.floor(Math.random() * 20000), ...opts });
  await server.start();
  return { server, driver };
}
export const code = (c) => (e) => e.code === c;
