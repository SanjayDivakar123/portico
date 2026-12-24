import { EventEmitter } from 'node:events';
import { id, sha256, webOrigin, AgentError, originIsSecure } from './util.js';

const WAIT = 45_000, PROMPT_TTL = 180_000, APPROVAL_TTL = 120_000, DENY_COOLDOWN = 20_000;
const KIND = { login: 'passwords', card: 'cards' };
const NOUN = { login: 'passwords', card: 'cards' };
// Who is asking: the agent, or one of its tasks when it works on several.
const who = (a) => (a.taskId ? `${a.id}#${a.taskId}` : a.id), asker = (a) => ({ agentId: a.id, agentName: a.name, ...(a.taskId ? { taskId: a.taskId, taskText: a.taskText } : {}) });
const min = (a, b) => (['off', 'ask', 'allow'].indexOf(a) <= ['off', 'ask', 'allow'].indexOf(b) ? a : b);

/**
 * The only path from an agent to a saved secret. Runs in the main process.
 * Prompts are answered through decide(), which only the browser's own window can call.
 */
export class Broker extends EventEmitter {
  #prompts = new Map(); #denied = new Map(); #answers = new Map(); #rate = new Map();
  constructor({ vault, registry, audit, redactor, tasks = null, wait = WAIT }) {
    super(); Object.assign(this, { vault, registry, audit, redactor, tasks, wait });
    registry.on('revoked', (a) => this.dropAgent(a.id));
    vault.on('change', () => { if (vault.unlocked) for (const p of this.prompts()) if (p.type === 'unlock') this.decide(p.id, true); });
  }

  // ---- prompts
  prompts() { return [...this.#prompts.values()].filter((p) => p.state === 'open').map(({ waiters, timer, key, items, ...p }) => (items ? { ...p, items: items.map(({ password, tag, ...i }) => i) } : p)); }
  #close(p) { clearTimeout(p.timer); this.#prompts.delete(p.key); this.emit('prompts'); }
  dropTask(taskId) { this.dropAgent(null, taskId); }
  dropAgent(agentId, taskId = null) { for (const p of [...this.#prompts.values()]) if (taskId ? p.taskId === taskId : p.agentId === agentId) { if (p.type === 'save') this.#decideSave(p, false); else { p.state = 'denied'; this.#wake(p); this.#close(p); } } }
  #wake(p) { for (const w of p.waiters.splice(0)) w(); }

  /** Called from the browser UI only. */
  decide(promptId, approve, { remember = false, keep = null } = {}) {
    const p = [...this.#prompts.values()].find((x) => x.id === promptId && x.state === 'open');
    if (!p) return false;
    if (p.type === 'save') return this.#decideSave(p, approve, keep);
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
      if ([...this.#prompts.values()].some((x) => x.agentId === info.agentId && x.taskId === info.taskId && x.state === 'open')) throw new AgentError('busy', 'Another request from you is already waiting for the user.');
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
    return new AgentError('not_allowed', `The user has not given you access to saved ${NOUN[kind]}${action === 'reveal' ? ' values' : ''}. Only they can change this. Tell them: in the browser, open Settings, Agents, find "${agent.name}" and change "${action === 'reveal' ? `See the actual ${kind === 'card' ? 'card details' : 'password'}` : kind === 'card' ? 'Cards' : 'Passwords'}".`);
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
      await this.#ask(`${who(agent)}|unlock`, { type: 'unlock', ...asker(agent), kind }, signal);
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
    // A card may go into the page itself or into a payment company's frame in it. The person is told which, and each pair is remembered on its own.
    const via = kind === 'card' ? await target.via?.() ?? null : null; if (via && !via.names.length && !via.page) { log('no card form'); throw new AgentError('no_fields', via.other ? 'The card form is in a frame from a company Portico does not know, so it was not filled. Ask the user to type the card in.' : 'No card fields are visible on this page.'); }
    const spots = [...(!via || via.page ? [origin] : []), ...(via?.names ?? []).map((n) => `${origin} via ${n}`)];
    // An extension that reads this page sees what is filled in. The question says so, and one added since the person agreed makes it ask again.
    const readers = target.readers?.(origin) ?? [];
    const newSite = kind === 'card' && (!spots.every((x) => item.origins.includes(x)) || readers.some((r) => !(item.seen ?? []).includes(r.id)));
    if (level === 'ask' || newSite) {
      let r;
      try {
        r = await this.#ask(`${who(agent)}|fill|${itemId}|${target.tabId}|${spots.join()}`, { type: 'fill', ...(via?.names.length ? { via: via.names } : {}), ...(readers.length ? { readers: readers.map((r) => r.name) } : {}), ...asker(agent), kind, item: item.title ?? item.label,
          detail: kind === 'login' ? item.username : `ending in ${item.number.slice(-4)}`, site: origin, newSite, canRemember: newSite && level === 'allow' }, signal);
      } catch (e) { if (e.code === 'denied') log('denied by user'); throw e; }
      // Everything may have changed while the prompt was open.
      if (!this.vault.unlocked) throw new AgentError('locked', 'The vault was locked.');
      if (this.level(agent, kind, 'fill') === 'off') throw this.#off(agent, kind, 'fill');
      if (target.origin(item) !== origin) { log('blocked: page changed'); throw new AgentError('wrong_site', 'The page changed to another site. Nothing was filled.'); }
      item = this.#item(kind, itemId);
      if (r.remember && newSite) this.vault.setCardSites(itemId, [...item.origins, ...spots], readers.map((r) => r.id));
    }
    if (signal?.aborted) throw new AgentError('stopped', 'Stopped.');
    const data = kind === 'login' ? { username: item.username, password: item.password }
      : { number: item.number, exp: item.exp, cvc: item.cvc, holder: item.holder, postal: item.postal ?? '' };
    this.redactor.add(item.password ?? item.number);
    let filled;
    try { filled = await target.fill(origin, data, via?.names ?? []); } catch (e) { log('failed'); throw e; }
    log(filled.length ? `filled ${filled.join(', ')}${via?.names.length ? ` (${via.names.join(', ')})` : ''}` : 'no matching fields');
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
        await this.#ask(`${who(agent)}|reveal|${itemId}|${field}`, { type: 'reveal', ...asker(agent), kind, item: item.title ?? item.label, field,
          detail: kind === 'login' ? item.username : `ending in ${item.number.slice(-4)}`, site: item.origin }, signal);
      } catch (e) { if (e.code === 'denied') log('denied by user'); throw e; }
      if (!this.vault.unlocked) throw new AgentError('locked', 'The vault was locked.');
      if (this.level(agent, kind, 'reveal') === 'off') throw this.#off(agent, kind, 'reveal');
    }
    if (signal?.aborted) throw new AgentError('stopped', 'Stopped.');
    log('value given to agent');
    return this.#item(kind, itemId)[field];
  }

  // ---- saving new logins. Its own permission: it gives no right to read or fill anything, and there is no way to delete.
  #where(agent) { return `Tell them: in the browser, open Settings, Agents, find "${agent.name}" and set "Save new passwords" to Ask every time or Allow.`; }
  saveLevel(agent) { return this.registry.get(agent.id) && this.vault.unlocked ? this.vault.grant(agent.tokenHash).passwords.save : 'off'; }
  #check(input) {
    const raw = String(input.site ?? '').trim(), url = /^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[^/]+:\d+(\/|$)/.test(raw) ? raw : `https://${raw}`; let u; try { u = new URL(url); } catch {}
    if (!u || u.protocol !== 'https:' || u.username || u.password || !webOrigin(url) || !/^(\[[\da-f:]+\]|[a-z0-9-]+(\.[a-z0-9-]+)+)$/.test(u.hostname)) throw new AgentError('bad_site', `"${raw.slice(0, 100)}" is not a secure website address. Give the exact address of the sign-in page, for example https://example.com.`);
    const username = String(input.username ?? '').trim(), password = String(input.password ?? ''), clean = (s) => s.replace(/[\p{C}]/gu, '');
    if (!password || password.length > 2000 || /[\r\n\0]/.test(password)) throw new AgentError('bad_password', 'Give the password as one line of text.');
    if (username.length > 300 || clean(username) !== username) throw new AgentError('bad_username', 'That user name is not valid.');
    return { site: u.origin, username, password, title: clean(String(input.title ?? '')).trim().slice(0, 120) };
  }
  #existing(i) { return this.vault.logins().find((l) => l.origin === i.site && l.username.toLowerCase() === i.username.toLowerCase()) ?? null; }
  #store(agent, i) {
    const old = this.#existing(i); this.vault.saveLogin({ id: old?.id, title: i.title || old?.title, origin: i.site, username: old?.username ?? i.username, password: i.password });
    this.audit.add({ agent: agent.name, agentId: agent.id, action: 'save', kind: 'login', item: i.title || i.username || new URL(i.site).hostname, site: i.site, outcome: old ? 'password changed, earlier one kept' : 'saved' });
    this.redactor.add(i.password); const short = i.password.length >= 4 && i.password.length < 6; this.tasks?.redact((s) => { const c = this.redactor.clean(s); return short ? c.split(i.password).join('[hidden secret]') : c; });
    return old ? 'changed' : 'saved';
  }
  /** Saves logins an agent was given. Returns one line per login, never a password. */
  async save(agent, inputs, signal) {
    const log = (outcome) => this.audit.add({ agent: agent.name, agentId: agent.id, action: 'save', kind: 'login', outcome });
    if (!this.registry.get(agent.id)) throw new AgentError('revoked', 'This agent was removed.');
    if (!this.vault.exists) { log('blocked: no vault'); throw new AgentError('no_vault', `The user has no password vault yet. Ask them to open Settings, Passwords and Cards, and create one. Then they have to give you permission. ${this.#where(agent)}`); }
    const off = () => { log('blocked: turned off'); return new AgentError('not_allowed', `The user has not allowed you to save passwords. ${this.#where(agent)}`); };
    if (!this.vault.unlocked) {
      if ((this.registry.get(agent.id).hint?.save ?? 'off') === 'off') throw off();
      await this.#ask(`${who(agent)}|unlock`, { type: 'unlock', ...asker(agent), kind: 'save' }, signal);
      if (!this.vault.unlocked) throw new AgentError('locked', 'The vault is locked. Ask the user to unlock it.');
    }
    const level = this.saveLevel(agent); if (level === 'off') throw off();
    if (!inputs.length) throw new AgentError('bad_request', 'Give at least one login.');
    const items = inputs.map((x) => this.#check(x)), now = Date.now(), recent = (this.#rate.get(agent.id) ?? []).filter((t) => now - t < 3600_000);
    const tagOf = (i) => sha256(`${agent.id}\n${i.site}\n${i.username}\n${i.password}`), out = new Map(), ask = [];
    for (const [k, v] of this.#answers) if (now - v.t > (v.r === 'no' ? DENY_COOLDOWN : APPROVAL_TTL)) this.#answers.delete(k);
    for (const i of items) {
      i.tag = tagOf(i); const done = this.#answers.get(i.tag); if (done) { out.set(i.tag, done.r); continue; } // the answer to a call that stopped waiting too early
      if (level === 'allow' && !this.#existing(i)) { if (recent.length >= 200) throw new AgentError('slow_down', 'You have saved many logins in the last hour. Wait before saving more.'); recent.push(now); this.#rate.set(agent.id, recent); out.set(i.tag, this.#store(agent, i)); } else ask.push(i);
    }
    if (ask.length) {
      const key = `${who(agent)}|save`; let p = this.#prompts.get(key);
      if (!p) { p = { id: id('ask_'), key, type: 'save', state: 'open', created: now, waiters: [], ...asker(agent), items: [], n: 0 }; p.timer = setTimeout(() => this.#decideSave(p, false), PROMPT_TTL); p.timer.unref?.(); this.#prompts.set(key, p); }
      // Calls that come in while the list is open join it, so the person reviews them together.
      for (const i of ask) if (!p.items.some((x) => x.tag === i.tag)) { if (p.items.length >= 200) throw new AgentError('busy', 'Too many logins are waiting for the user.'); p.items.push({ ...i, n: ++p.n, change: !!this.#existing(i) }); }
      this.emit('prompts');
      await new Promise((resolve) => { const t = setTimeout(resolve, this.wait), end = () => { clearTimeout(t); signal?.removeEventListener('abort', end); resolve(); }; p.waiters.push(end); signal?.addEventListener('abort', end); });
      if (signal?.aborted) throw new AgentError('stopped', 'Stopped.');
      if (p.state === 'open') throw new AgentError('waiting_for_user', `The browser is asking the user to review ${p.items.length === 1 ? 'this login' : `${p.items.length} logins`}. Make the same call again to keep waiting for the answer.`);
      for (const i of ask) out.set(i.tag, this.#answers.get(i.tag)?.r ?? 'no');
    }
    const say = { saved: 'Saved', changed: 'Changed the password, the earlier one is kept', no: 'Not saved, the user said no' }, lines = items.map((i) => `${i.site} ${i.username || '(no user name)'}: ${say[out.get(i.tag)]}.`);
    if ([...out.values()].every((r) => r === 'no')) throw new AgentError('denied', `The user said no. Nothing was saved. Do not ask again unless they tell you to.`);
    return lines;
  }
  /** `keep`: numbers of the items still ticked. Null means all. */
  #decideSave(p, approve, keep = null) {
    if (p.state !== 'open') return false; const agent = this.registry.get(p.agentId), done = (r, i) => this.#answers.set(i.tag, { r, t: Date.now() });
    if (approve && !this.vault.unlocked) throw new Error('Unlock the vault first.');
    if (approve && (!agent || this.saveLevel(agent) === 'off')) approve = false;
    for (const i of p.items) {
      if (approve && (!Array.isArray(keep) || keep.includes(i.n))) done(this.#store(agent, i), i);
      else { done('no', i); this.audit.add({ agent: p.agentName, agentId: p.agentId, action: 'save', kind: 'login', item: i.title || i.username || new URL(i.site).hostname, site: i.site, outcome: 'not saved' }); }
      i.password = '';
    }
    p.state = approve ? 'approved' : 'denied'; this.#wake(p); this.#close(p); return true;
  }
  /** For the Show button in the browser's own prompt. */
  peek(promptId, n) { return [...this.#prompts.values()].find((p) => p.id === promptId && p.type === 'save' && p.state === 'open')?.items.find((i) => i.n === n)?.password ?? ''; }
}
