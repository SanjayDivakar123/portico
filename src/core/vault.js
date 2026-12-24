import fs from 'node:fs';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import { id, writeJson, webOrigin, originIsSecure } from './util.js';

const scrypt = promisify(crypto.scrypt);
const MIN_PASSPHRASE = 10;

const seal = (key, plain, aad) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { iv: iv.toString('base64'), ct: ct.toString('base64'), tag: c.getAuthTag().toString('base64') };
};
const open = (key, box, aad) => {
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'), { authTagLength: 16 });
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(box.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(box.ct, 'base64')), d.final()]);
};

export const NO_ACCESS = Object.freeze({ access: 'off', reveal: 'off' });
const LEVELS = ['off', 'ask', 'allow'];

/**
 * Passwords, cards and the per-agent permissions for them.
 *
 * A random data key encrypts the contents; a passphrase (scrypt) wraps the data key.
 * The permissions live INSIDE the ciphertext, keyed by the hash of the agent's token. A program
 * that can edit files on this Mac (many agents can) therefore cannot grant itself access.
 */
export class Vault extends EventEmitter {
  #dek = null; #data = null; #file; #head = null; #kdf;
  constructor(file, { N = 2 ** 17 } = {}) { super(); this.#file = file; this.#kdf = { N, r: 8, p: 1 }; }

  get exists() { return fs.existsSync(this.#file); }
  get unlocked() { return !!this.#dek; }

  async #kek(pass, kdf) {
    return scrypt(pass.normalize('NFKC'), Buffer.from(kdf.salt, 'base64'), 32,
      { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * kdf.N * kdf.r });
  }
  #checkNew(pass) {
    if (typeof pass !== 'string' || pass.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters.`);
  }
  async #wrap(pass) {
    const kdf = { name: 'scrypt', ...this.#kdf, salt: crypto.randomBytes(16).toString('base64') };
    this.#head = { v: 1, kdf, wrap: seal(await this.#kek(pass, kdf), this.#dek, `vault-key-v1|${JSON.stringify(kdf)}`) };
  }
  async create(pass) {
    if (this.exists) throw new Error('A vault already exists.');
    this.#checkNew(pass);
    this.#dek = crypto.randomBytes(32);
    this.#data = { logins: [], cards: [], grants: {} };
    await this.#wrap(pass);
    this.#save();
  }
  async #openWith(pass) {
    const f = JSON.parse(fs.readFileSync(this.#file, 'utf8'));
    if (f.v !== 1 || f.kdf?.name !== 'scrypt' || !(f.kdf.N <= 2 ** 20) || !(f.kdf.r <= 16)) throw new Error('Unsupported vault file.');
    let dek;
    try { dek = open(await this.#kek(String(pass), f.kdf), f.wrap, `vault-key-v1|${JSON.stringify(f.kdf)}`); }
    catch { throw new Error('That passphrase is not right.'); }
    return { f, dek, data: JSON.parse(open(dek, f.body, 'vault-body-v1').toString('utf8')) };
  }
  async unlock(pass) {
    if (this.unlocked) return;
    const { f, dek, data } = await this.#openWith(pass);
    this.#dek = dek; this.#data = data; this.#head = { v: f.v, kdf: f.kdf, wrap: f.wrap };
    this.emit('change');
  }
  async changePassphrase(oldPass, newPass) {
    this.#checkNew(newPass);
    await this.#openWith(oldPass);
    this.#need();
    await this.#wrap(newPass);
    this.#save();
  }
  lock() {
    if (!this.#dek) return;
    this.#dek.fill(0); this.#dek = null; this.#data = null; this.#head = null;
    this.emit('change'); this.emit('locked');
  }
  #need() { if (!this.#dek) throw new Error('The vault is locked.'); }
  #save() {
    writeJson(this.#file, { ...this.#head, body: seal(this.#dek, Buffer.from(JSON.stringify(this.#data)), 'vault-body-v1') });
    this.emit('change');
  }

  // Permissions
  grant(agentKey) {
    this.#need();
    const g = Object.hasOwn(this.#data.grants, agentKey) ? this.#data.grants[agentKey] : null;
    return { passwords: { ...NO_ACCESS, save: 'off', ...g?.passwords }, // save: may add logins. Separate from using them
      cards: { ...NO_ACCESS, ...g?.cards } };
  }
  setGrant(agentKey, kind, field, level) {
    this.#need();
    if (!['passwords', 'cards'].includes(kind) || !(kind === 'passwords' ? ['access', 'reveal', 'save'] : ['access', 'reveal']).includes(field) || !LEVELS.includes(level)) throw new Error('Bad permission.');
    const g = this.grant(agentKey);
    g[kind][field] = level;
    this.#data.grants[agentKey] = g;
    this.#save();
    return g;
  }
  dropGrants(keep) {
    this.#need();
    const gone = Object.keys(this.#data.grants).filter((k) => !keep.has(k));
    if (!gone.length) return;
    for (const k of gone) delete this.#data.grants[k];
    this.#save();
  }

  // Items. list* never include secrets.
  logins() { this.#need(); return this.#data.logins.map(({ password, past, ...m }) => ({ ...m, hasPassword: !!password, past: (past ?? []).map((x) => x.until) })); }
  cards() {
    this.#need();
    return this.#data.cards.map(({ number, cvc, ...m }) => ({ ...m, last4: number.slice(-4), brand: brand(number), hasCvc: !!cvc }));
  }
  login(itemId) { this.#need(); return this.#data.logins.find((l) => l.id === itemId) ?? null; }
  card(itemId) { this.#need(); return this.#data.cards.find((c) => c.id === itemId) ?? null; }

  saveLogin(input) {
    this.#need();
    const raw = String(input.origin ?? '').trim();
    const origin = webOrigin(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!origin || !originIsSecure(origin)) throw new Error('Enter the website address, for example https://example.com.');
    const old = input.id ? this.login(input.id) : null;
    const password = input.password || old?.password || '';
    if (!password) throw new Error('Enter a password.');
    const item = { id: old?.id ?? id('login_'), title: String(input.title || new URL(origin).hostname.replace(/^www\./, '')).slice(0, 120),
      origin, username: String(input.username ?? '').slice(0, 300), password: String(password).slice(0, 2000), updated: Date.now() };
    // A replaced password stays recoverable: someone may have saved over it by mistake.
    const past = old?.password && old.password !== item.password ? [{ password: old.password, until: Date.now() }, ...(old.past ?? [])].slice(0, 5) : old?.past; if (past?.length) item.past = past;
    this.#put('logins', item);
    return item.id;
  }
  saveCard(input) {
    this.#need();
    const old = input.id ? this.card(input.id) : null;
    const number = String(input.number || old?.number || '').replace(/[\s-]/g, '');
    if (!/^\d{12,19}$/.test(number) || !luhn(number)) throw new Error('That card number is not valid.');
    const m = /^(\d{1,2})\s*\/\s*(?:20)?(\d{2})$/.exec(String(input.exp ?? old?.exp ?? '').trim());
    if (!m || +m[1] < 1 || +m[1] > 12) throw new Error('Enter the expiry as MM/YY.');
    const cvc = String(input.cvc || old?.cvc || '').trim();
    if (cvc && !/^\d{3,4}$/.test(cvc)) throw new Error('The security code is 3 or 4 digits.');
    const item = { id: old?.id ?? id('card_'), label: String(input.label || `${brand(number)} ${number.slice(-4)}`).slice(0, 120),
      holder: String(input.holder ?? '').slice(0, 200), postal: String(input.postal ?? old?.postal ?? '').trim().slice(0, 20), number, exp: `${m[1].padStart(2, '0')}/${m[2]}`, cvc,
      origins: old?.origins ?? [], seen: old?.seen ?? [], updated: Date.now() };
    this.#put('cards', item);
    return item.id;
  }
  // Sync. Its notes on logins and cards live in here, encrypted, because they are about passwords.
  get syncNotes() { this.#need(); return this.#data.sync ??= {}; }
  saveSyncNotes() { this.#need(); this.#save(); }
  clearSyncNotes() { this.#need(); if (this.#data.sync) { delete this.#data.sync; this.#save(); } }
  /** Logins and cards from another Mac, already checked. Permissions are not touched. A replaced password is kept with the login. */
  applySync(logins, cards) {
    this.#need();
    for (const [itemId, v] of logins) {
      const old = this.login(itemId); if (!v) { this.#data.logins = this.#data.logins.filter((l) => l.id !== itemId); continue; }
      const twin = !old && this.#data.logins.find((l) => l.origin === v.origin && l.username === v.username && l.password === v.password); if (twin) this.#data.logins = this.#data.logins.filter((l) => l !== twin); // saved on both Macs before they knew each other
      const past = [...(old && old.password !== v.password ? [{ password: old.password, until: Date.now() }] : []), ...(v.past ?? []), ...(old?.past ?? [])].filter((p, i, a) => p.password !== v.password && a.findIndex((q) => q.password === p.password) === i).slice(0, 5);
      const item = { id: itemId, title: v.title, origin: v.origin, username: v.username, password: v.password, updated: Date.now(), ...(past.length ? { past } : {}) }, i = this.#data.logins.findIndex((l) => l.id === itemId); if (i < 0) this.#data.logins.push(item); else this.#data.logins[i] = item;
    }
    for (const [itemId, v] of cards) {
      const old = this.card(itemId); if (!v) { this.#data.cards = this.#data.cards.filter((c) => c.id !== itemId); continue; }
      const twin = !old && this.#data.cards.find((c) => c.number === v.number); if (twin) this.#data.cards = this.#data.cards.filter((c) => c !== twin);
      const from = old ?? twin, item = { id: itemId, label: v.label, holder: v.holder, postal: v.postal ?? '', number: v.number, exp: v.exp, cvc: v.cvc ?? '', origins: from?.origins ?? [], seen: from?.seen ?? [], updated: Date.now() }, i = this.#data.cards.findIndex((c) => c.id === itemId); if (i < 0) this.#data.cards.push(item); else this.#data.cards[i] = item;
    }
    this.#save();
  }
  /** Swaps the current password with the one it replaced. */
  restoreLogin(itemId) { const l = this.login(itemId); if (!l?.past?.length) throw new Error('There is no earlier password.'); return this.saveLogin({ ...l, password: l.past[0].password }); }
  setCardSites(cardId, origins, seen = null) {
    const c = this.card(cardId);
    if (!c) throw new Error('No such card.');
    // "https://shop.example", or "https://shop.example via Stripe" when the card goes into that company's frame there.
    c.origins = [...new Set(origins.map((x) => { const [o, via] = String(x).split(' via '), site = webOrigin(o); return site && originIsSecure(site) ? (via ? `${site} via ${via.slice(0, 40)}` : site) : null; }).filter(Boolean))];
    if (seen) c.seen = [...new Set([...(c.seen ?? []), ...seen])].slice(-200); // extensions that could read the page when the person agreed
    this.#save();
  }
  importLogins(rows) {
    this.#need();
    let added = 0, skipped = 0;
    for (const r of rows) {
      const origin = webOrigin(r.url ?? '');
      if (!origin || !originIsSecure(origin) || !r.password) { skipped++; continue; }
      if (this.#data.logins.some((l) => l.origin === origin && l.username === (r.username ?? '') && l.password === r.password)) { skipped++; continue; }
      this.#data.logins.push({ id: id('login_'), title: (r.name || new URL(origin).hostname).slice(0, 120), origin, username: r.username ?? '', password: r.password, updated: Date.now() });
      added++;
    }
    this.#save();
    return { added, skipped };
  }
  remove(kind, itemId) {
    this.#need();
    const key = kind === 'card' ? 'cards' : 'logins';
    this.#data[key] = this.#data[key].filter((i) => i.id !== itemId);
    this.#save();
  }
  #put(key, item) {
    const i = this.#data[key].findIndex((x) => x.id === item.id);
    if (i >= 0) this.#data[key][i] = item; else this.#data[key].push(item);
    this.#save();
  }
}

function luhn(n) {
  let sum = 0;
  [...n].reverse().forEach((c, i) => { let d = +c; if (i % 2) { d *= 2; if (d > 9) d -= 9; } sum += d; });
  return sum % 10 === 0;
}
export function brand(n) {
  if (/^4/.test(n)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(n)) return 'Mastercard';
  if (/^3[47]/.test(n)) return 'Amex';
  if (/^(6011|65|64[4-9])/.test(n)) return 'Discover';
  return 'Card';
}

/** Small RFC 4180 reader for password exports (name,url,username,password). */
export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
