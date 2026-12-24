import { EventEmitter } from 'node:events';
import { id, AgentError, originIsSecure } from './util.js';

const WAIT = 45_000, PROMPT_TTL = 180_000, APPROVAL_TTL = 120_000, DENY_COOLDOWN = 20_000;
const KIND = { login: 'passwords', card: 'cards' };
const NOUN = { login: 'passwords', card: 'cards' };
const min = (a, b) => (['off', 'ask', 'allow'].indexOf(a) <= ['off', 'ask', 'allow'].indexOf(b) ? a : b);

/**
 * The only path from an agent to a saved secret. Runs in the main process.
 * Prompts are answered through decide(), which only the browser's own window can call.
 */
export class Broker extends EventEmitter {
  #prompts = new Map(); #denied = new Map();
  constructor({ vault, registry, audit, redactor, wait = WAIT }) {
    super(); Object.assign(this, { vault, registry, audit, redactor, wait });
    registry.on('revoked', (a) => this.dropAgent(a.id));
    vault.on('change', () => { if (vault.unlocked) for (const p of this.prompts()) if (p.type === 'unlock') this.decide(p.id, true); });
  }

  // ---- prompts
  prompts() { return [...this.#prompts.values()].filter((p) => p.state === 'open').map(({ waiters, timer, key, ...p }) => p); }
  #close(p) { clearTimeout(p.timer); this.#prompts.delete(p.key); this.emit('prompts'); }
  dropAgent(agentId) { for (const p of [...this.#prompts.values()]) if (p.agentId === agentId) { p.state = 'denied'; this.#wake(p); this.#close(p); } }
  #wake(p) { for (const w of p.waiters.splice(0)) w(); }

  /** Called from the browser UI only. */
  decide(promptId, approve, { remember = false } = {}) {
    const p = [...this.#prompts.values()].find((x) => x.id === promptId && x.state === 'open');
    if (!p) return false;
    clearTimeout(p.timer);
    if (!approve) {
      p.state = 'denied'; this.#denied.set(p.key, Date.now()); this.#wake(p); this.#close(p);
    } else {
      p.state = 'approved'; p.remember = remember;
      p.timer = setTimeout(() => this.#close(p), APPROVAL_TTL); p.timer.unref?.();
      this.#wake(p); this.emit('prompts');
    }
    return true;
  }

  async #ask(key, info, signal) {
    const last = this.#denied.get(key);
    if (last && Date.now() - last < DENY_COOLDOWN) throw new AgentError('denied', 'The user said no to this. Do not ask again unless they tell you to.');
    let p = this.#prompts.get(key);
    if (!p) {
      if ([...this.#prompts.values()].some((x) => x.agentId === info.agentId && x.state === 'open')) throw new AgentError('busy', 'Another request from you is already waiting for the user.');
      p = { id: id('ask_'), key, state: 'open', created: Date.now(), waiters: [], ...info };
      p.timer = setTimeout(() => { p.state = 'denied'; this.#wake(p); this.#close(p); }, PROMPT_TTL); p.timer.unref?.();
      this.#prompts.set(key, p);
      this.emit('prompts');
    }
    if (p.state === 'open') {
      await new Promise((resolve) => {
        const t = setTimeout(resolve, this.wait);
        const done = () => { clearTimeout(t); signal?.removeEventListener('abort', done); resolve(); };
        p.waiters.push(done);
        signal?.addEventListener('abort', done);
      });
    }
    if (signal?.aborted) { if (p.state === 'open') { p.state = 'denied'; this.#wake(p); this.#close(p); } throw new AgentError('stopped', 'Stopped.'); }
    if (p.state === 'approved') { p.state = 'used'; this.#close(p); return { remember: p.remember }; } // each approval works once
    if (p.state === 'denied') throw new AgentError('denied', 'The user said no.');
    throw new AgentError('waiting_for_user', 'The browser is asking the user. Make the same call again to keep waiting for the answer.');
  }

  // ---- permission checks
  #off(agent, kind, action, extra = {}) {
    this.audit.add({ agent: agent.name, agentId: agent.id, action, kind, outcome: 'blocked: turned off', ...extra });
    return new AgentError('not_allowed', `The user has not given you access to saved ${NOUN[kind]}${action === 'reveal' ? ' values' : ''}. Only they can change this, in the browser's Agents settings.`);
  }
  level(agent, kind, action) {
    if (!this.registry.get(agent.id)) return 'off';
    const g = this.vault.grant(agent.tokenHash)[KIND[kind]];
    return action === 'reveal' ? min(g.access, g.reveal) : g.access;
  }
  async #ready(agent, kind, action, signal) {
    if (!this.registry.get(agent.id)) throw new AgentError('revoked', 'This agent was removed.');
    if (!this.vault.exists) throw this.#off(agent, kind, action);
    if (!this.vault.unlocked) {
      // The hint is not trusted for access. It only avoids unlock prompts from agents without access.
      if ((this.registry.get(agent.id).hint?.[KIND[kind]] ?? 'off') === 'off') throw this.#off(agent, kind, action);
      await this.#ask(`${agent.id}|unlock`, { type: 'unlock', agentId: agent.id, agentName: agent.name, kind }, signal);
      if (!this.vault.unlocked) throw new AgentError('locked', 'The vault is locked.');
    }
    const level = this.level(agent, kind, action);
    if (level === 'off') throw this.#off(agent, kind, action);
    return level;
  }

  /** Names only, never values. With "Ask every time", logins are limited to the current page's site. */
  async list(agent, kind, origin, signal) {
    const level = await this.#ready(agent, kind, 'list', signal);
    let items;
    if (kind === 'login') items = this.vault.logins().filter((l) => (level === 'allow' && !origin) || [origin].flat().includes(l.origin)).map((l) => ({ id: l.id, title: l.title, site: l.origin, username: l.username }));
    else items = this.vault.cards().map((c) => ({ id: c.id, label: c.label, brand: c.brand, last4: c.last4 }));
    this.audit.add({ agent: agent.name, agentId: agent.id, action: 'list', kind, site: [origin].flat()[0], outcome: `${items.length} shown` });
    return items;
  }

  #item(kind, itemId) {
    const item = kind === 'login' ? this.vault.login(itemId) : this.vault.card(itemId);
    if (!item) throw new AgentError('not_found', 'No saved item has that id.');
    return item;
  }

  /**
   * Fill a login or card into a page. `target` = { tabId, origin(), fill(origin, data) }.
   * The agent only learns which fields were filled.
   */
  async fill(agent, kind, itemId, target, signal) {
    let level = await this.#ready(agent, kind, 'fill', signal);
    let item = this.#item(kind, itemId);
    const origin = target.origin(item);
    const log = (outcome) => this.audit.add({ agent: agent.name, agentId: agent.id, action: 'fill', kind, item: item.title ?? item.label, itemId, site: origin, outcome });
    if (!origin || !originIsSecure(origin)) { log('blocked: page is not secure'); throw new AgentError('insecure_page', 'Saved items are only filled into secure (https) pages.'); }
    if (kind === 'login' && item.origin !== origin) { log('blocked: wrong site'); throw new AgentError('wrong_site', `That login belongs to ${item.origin}. This page is ${origin}. It was not filled.`); }
    const newSite = kind === 'card' && !item.origins.includes(origin);
    if (level === 'ask' || newSite) {
      let r;
      try {
        r = await this.#ask(`${agent.id}|fill|${itemId}|${target.tabId}|${origin}`, { type: 'fill', agentId: agent.id, agentName: agent.name, kind, item: item.title ?? item.label,
          detail: kind === 'login' ? item.username : `ending in ${item.number.slice(-4)}`, site: origin, newSite, canRemember: newSite && level === 'allow' }, signal);
      } catch (e) { if (e.code === 'denied') log('denied by user'); throw e; }
      // Everything may have changed while the prompt was open.
      if (!this.vault.unlocked) throw new AgentError('locked', 'The vault was locked.');
      if (this.level(agent, kind, 'fill') === 'off') throw this.#off(agent, kind, 'fill');
      if (target.origin(item) !== origin) { log('blocked: page changed'); throw new AgentError('wrong_site', 'The page changed to another site. Nothing was filled.'); }
      item = this.#item(kind, itemId);
      if (r.remember && newSite) this.vault.setCardSites(itemId, [...item.origins, origin]);
    }
    if (signal?.aborted) throw new AgentError('stopped', 'Stopped.');
    const data = kind === 'login' ? { username: item.username, password: item.password }
      : { number: item.number, exp: item.exp, cvc: item.cvc, holder: item.holder };
    this.redactor.add(item.password ?? item.number);
    let filled;
    try { filled = await target.fill(origin, data); } catch (e) { log('failed'); throw e; }
    log(filled.length ? `filled ${filled.join(', ')}` : 'no matching fields');
    if (!filled.length) throw new AgentError('no_fields', 'No matching fields are visible on this page.');
    return filled;
  }

  async reveal(agent, kind, itemId, field, signal) {
    const level = await this.#ready(agent, kind, 'reveal', signal);
    const allowed = kind === 'login' ? ['username', 'password'] : ['number', 'exp', 'cvc', 'holder'];
    if (!allowed.includes(field)) throw new AgentError('bad_field', `Field must be one of: ${allowed.join(', ')}.`);
    const item = this.#item(kind, itemId);
    const log = (outcome) => this.audit.add({ agent: agent.name, agentId: agent.id, action: 'reveal', kind, item: item.title ?? item.label, itemId, field, site: item.origin, outcome });
    if (level === 'ask') {
      try {
        await this.#ask(`${agent.id}|reveal|${itemId}|${field}`, { type: 'reveal', agentId: agent.id, agentName: agent.name, kind, item: item.title ?? item.label, field,
          detail: kind === 'login' ? item.username : `ending in ${item.number.slice(-4)}`, site: item.origin }, signal);
      } catch (e) { if (e.code === 'denied') log('denied by user'); throw e; }
      if (!this.vault.unlocked) throw new AgentError('locked', 'The vault was locked.');
      if (this.level(agent, kind, 'reveal') === 'off') throw this.#off(agent, kind, 'reveal');
    }
    if (signal?.aborted) throw new AgentError('stopped', 'Stopped.');
    log('value given to agent');
    return this.#item(kind, itemId)[field];
  }
}
