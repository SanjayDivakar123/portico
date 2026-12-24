import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { id, sha256, readJson, writeJson, AgentError } from './util.js';

const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'; // no look-alikes
const CODE_LEN = 10; // about 49 bits, single use, five minutes, five guesses
const eq = (a, b) => crypto.timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
const normalize = (c) => String(c).toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Paired agents and one-time pairing codes. Only a hash of each token is stored. */
export class AgentRegistry extends EventEmitter {
  #file; #agents; #code = null; #now; #timer = null;
  constructor(file, { now = Date.now, ttl = 5 * 60_000 } = {}) {
    super(); this.#file = file; this.#now = now; this.ttl = ttl;
    this.#agents = readJson(file, []).filter((a) => a?.id && /^[0-9a-f]{64}$/.test(a.tokenHash));
  }
  #save() { writeJson(this.#file, this.#agents); this.emit('change'); }

  list() { return this.#agents.map((a) => ({ ...a })); }
  get(agentId) { return this.#agents.find((a) => a.id === agentId) ?? null; }

  createCode(name) {
    const clean = String(name ?? '').replace(/[\p{C}]/gu, '').trim().slice(0, 40);
    if (!clean) throw new Error('Give the agent a name.');
    const code = Array.from({ length: CODE_LEN }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
    this.#code = { code, name: clean, expires: this.#now() + this.ttl, tries: 0 };
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => { this.cancelCode(); }, this.ttl); this.#timer.unref?.();
    this.emit('change');
    return { code: `${code.slice(0, 5)}-${code.slice(5)}`, expires: this.#code.expires, name: clean };
  }
  cancelCode() { if (this.#code) { this.#code = null; this.emit('change'); } }
  get pendingCode() { return this.#live() ? { name: this.#code.name, expires: this.#code.expires } : null; }
  #live() { if (this.#code && this.#now() >= this.#code.expires) this.#code = null; return this.#code; }

  /** Throws unless the code is right. Five wrong guesses destroy it. */
  checkCode(input) {
    const c = this.#live();
    if (c && eq(normalize(input), c.code)) return c;
    if (c && ++c.tries >= 5) { this.#code = null; this.emit('change'); }
    throw new AgentError('bad_code', 'That pairing code is wrong, used or expired. Create a new one in the browser.');
  }
  redeem(input, { addr = '' } = {}) {
    const c = this.checkCode(input);
    this.#code = null;
    const token = `ptk_${crypto.randomBytes(32).toString('base64url')}`;
    const agent = { id: id('agent_'), name: c.name, tokenHash: sha256(token), created: this.#now(), lastSeen: this.#now(), lastAddr: addr, tabs: 'own', paused: false, hint: { passwords: 'off', cards: 'off' } };
    this.#agents.push(agent);
    this.#save();
    this.emit('paired', agent);
    return { token, agent };
  }

  authenticate(token, addr = '') {
    if (typeof token !== 'string' || !token.startsWith('ptk_') || token.length > 100) return null;
    const h = Buffer.from(sha256(token));
    const a = this.#agents.find((x) => crypto.timingSafeEqual(Buffer.from(x.tokenHash), h));
    if (!a) return null;
    const stale = this.#now() - a.lastSeen > 30_000 || a.lastAddr !== addr;
    a.lastSeen = this.#now(); a.lastAddr = addr;
    if (stale) this.#save();
    return a;
  }
  update(agentId, patch) {
    const a = this.get(agentId);
    if (!a) throw new Error('No such agent.');
    if (patch.tabs !== undefined) { if (!['own', 'all'].includes(patch.tabs)) throw new Error('Bad value.'); a.tabs = patch.tabs; }
    if (patch.paused !== undefined) a.paused = !!patch.paused;
    if (patch.parallel !== undefined) { if (!Number.isInteger(patch.parallel) || patch.parallel < 1 || patch.parallel > 10) throw new Error('Choose 1 to 10.'); a.parallel = patch.parallel; }
    if (patch.connector !== undefined) a.connector = patch.connector;
    if (patch.hint) a.hint = patch.hint;
    if (patch.name) a.name = String(patch.name).replace(/[\p{C}]/gu, '').trim().slice(0, 40) || a.name;
    this.#save();
  }
  revoke(agentId) {
    const a = this.get(agentId);
    if (!a) return;
    this.#agents = this.#agents.filter((x) => x !== a);
    this.#save();
    this.emit('revoked', a);
  }
}
