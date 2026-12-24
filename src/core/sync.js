import crypto from 'node:crypto'; import https from 'node:https'; import { EventEmitter } from 'node:events';
import { id, sha256, readJson, writeJson } from './util.js';

const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789', FORGET = 180 * 864e5, AHEAD = 864e5, MAX = 60_000;
const SECRET = { login: 'passwords', card: 'cards' }; // kinds that only travel when switched on, on both sides
const kindOf = (key) => key.slice(0, key.indexOf(':')), eq = (a, b) => crypto.timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
const canon = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)), digestOf = (v) => (v === undefined ? '' : sha256(canon(v)).slice(0, 24));
export class SyncError extends Error { constructor(status, message) { super(message); this.status = status; } }

/**
 * Keeps things the same on a person's own Macs. Everything is a record with a stamp; the later stamp wins, also for deletes. Stamps are clocks that
 * never run backwards and never fall behind what was seen from another Mac, so an edit made after seeing another always wins over it.
 *
 * `data` = { kinds(): Set, read(): Map key->value, write(Map key->value|null) }. Its kinds never include agents, their permissions or approvals,
 * so there is nothing to send and nothing to accept for them.
 * Notes on passwords and cards (not the values) are kept in the vault, because a hash of a password on disk could be guessed at.
 */
export class Sync extends EventEmitter {
  #s; #code = null; #clock = { ms: 0, n: 0 }; #waiters = new Set(); #loops = new Map(); #hits = [];
  constructor({ file, data, vault = null, name = 'Mac', now = Date.now, retry = 5000, hold = 45_000 }) {
    super(); Object.assign(this, { file, data, vault, now, retry, hold }); const s = readJson(file, null);
    this.#s = { device: s?.device ?? id('mac_'), name: s?.name ?? name, peers: s?.peers ?? [], records: s?.records ?? {}, share: { passwords: false, cards: false, ...s?.share }, removed: s?.removed ?? null };
    for (const r of Object.values(this.#s.records)) this.#seen(r.s);
  }
  #save() { writeJson(this.file, this.#s); }
  get active() { return this.#s.peers.length > 0; }

  // ---- stamps: time, counter, device. Compared as text.
  #seen(s) { const [ms, n] = s.split('.').map((x) => parseInt(x, 36)); if (ms > this.#clock.ms || (ms === this.#clock.ms && n > this.#clock.n)) this.#clock = { ms, n }; }
  #stamp() { const t = this.now(), c = this.#clock; this.#clock = t > c.ms ? { ms: t, n: 0 } : { ms: c.ms, n: c.n + 1 }; return `${this.#clock.ms.toString(36).padStart(9, '0')}.${this.#clock.n.toString(36).padStart(5, '0')}.${this.#s.device}`; }
  static valid(s, now) { return typeof s === 'string' && /^[0-9a-z]{9}\.[0-9a-z]{5}\.mac_[0-9a-f]{10}$/.test(s) && parseInt(s, 36) >= 0 && parseInt(s.slice(0, 9), 36) < now + AHEAD; }

  // ---- records
  #kinds(theirs = null) { return new Set([...this.data.kinds()].filter((k) => !SECRET[k] || (this.#s.share[SECRET[k]] && this.vault?.unlocked && (!theirs || theirs[SECRET[k]])))); }
  #box(key) { return SECRET[kindOf(key)] ? this.vault.syncNotes : this.#s.records; }
  #all(kinds) { const o = {}; for (const [k, r] of Object.entries(this.#s.records)) if (kinds.has(kindOf(k))) o[k] = r; if (kinds.has('login') || kinds.has('card')) for (const [k, r] of Object.entries(this.vault.syncNotes)) if (kinds.has(kindOf(k))) o[k] = r; return o; }
  /**
   * Finds what changed here since the last look and stamps it. `keep` leaves missing things alone instead of deleting them everywhere. `base` is for a
   * Mac that is just joining: what it has gets the oldest possible stamp, so its factory settings do not replace what the others chose.
   */
  scan({ keep = false, base = false } = {}) {
    if (!this.active) return false; const kinds = this.#kinds(), now = this.data.read(), notes = this.#all(kinds), stamp = () => (base ? `000000001.00000.${this.#s.device}` : this.#stamp()); let plain = false, secret = false; const mark = (key) => { if (SECRET[kindOf(key)]) secret = true; else plain = true; };
    for (const [key, v] of now) { if (!kinds.has(kindOf(key))) continue; const r = notes[key], h = digestOf(v); if (r && r.h === h) continue; this.#box(key)[key] = { s: stamp(), h, ...(SECRET[kindOf(key)] ? {} : { v }) }; mark(key); }
    if (!keep) for (const [key, r] of Object.entries(notes)) if (!r.d && r.h && !now.has(key)) { this.#box(key)[key] = { s: this.#stamp(), h: '', d: 1 }; mark(key); }
    for (const [key, r] of Object.entries(this.#s.records)) if (r.d && this.now() - parseInt(r.s, 36) > FORGET) delete this.#s.records[key];
    if (plain) this.#save(); if (secret) this.vault.saveSyncNotes(); if (plain || secret) this.#wake(); return plain || secret;
  }
  /** Takes records from another Mac. Only later ones count. */
  merge(incoming, theirs = null) {
    const kinds = this.#kinds(theirs), change = new Map(); let n = 0;
    for (const [key, r] of Object.entries(incoming ?? {})) {
      if (++n > MAX) throw new SyncError(413, 'Too much at once.'); if (key.length > 200 || !kinds.has(kindOf(key))) continue; if (!r || !Sync.valid(r.s, this.now())) throw new SyncError(400, 'The clock on one of your Macs is wrong. Set both to the right time, then try again.');
      const box = this.#box(key), mine = box[key]; if (mine && mine.s >= r.s) continue; if (!r.d && !this.data.check(key, r.v)) continue; this.#seen(r.s);
      change.set(key, r.d ? null : r.v); box[key] = { s: r.s, h: '', ...(r.d ? { d: 1 } : SECRET[kindOf(key)] ? {} : { v: r.v }) };
    }
    if (!change.size) return 0; this.data.write(change);
    // Remember what it looks like here after writing. If that differs a little from what was sent, it is not a new edit and must not bounce back.
    const now = this.data.read(); let secret = false; for (const key of change.keys()) { this.#box(key)[key].h = now.has(key) ? digestOf(now.get(key)) : ''; secret ||= !!SECRET[kindOf(key)]; }
    this.#save(); if (secret) this.vault.saveSyncNotes(); this.#wake(); this.emit('change'); return change.size;
  }
  #digest(kinds) { return sha256(Object.entries(this.#all(kinds)).map(([k, r]) => `${k} ${r.s}`).sort().join('\n')); }
  #export(keys, kinds) { const now = this.data.read(), all = this.#all(kinds), out = {}; for (const k of keys) { const r = all[k]; if (!r) continue; if (r.d) out[k] = { s: r.s, d: 1 }; else { const v = SECRET[kindOf(k)] ? now.get(k) : r.v; if (v !== undefined) out[k] = { s: r.s, v }; } } return out; }
  #wake() { for (const w of [...this.#waiters]) w(); this.emit('dirty'); }

  /** This Mac lost its tabs (a new or damaged profile) but still has the records: put them back instead of telling the others to delete theirs. */
  restore() { const m = new Map(Object.entries(this.#s.records).filter(([, r]) => !r.d).map(([k, r]) => [k, r.v])); if (m.size) this.data.write(m); this.scan({ keep: true }); }
  knows(token) { return typeof token === 'string' && this.#s.peers.some((p) => p.tokenHash === sha256(token)); }

  // ---- answering another Mac. Called by the server for /sync/ addresses.
  createCode() { const code = Array.from({ length: 10 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join(''); this.#code = { code, expires: this.now() + 5 * 60_000, tries: 0 }; return { code, expires: this.#code.expires }; }
  cancelCode() { this.#code = null; }
  async answer(path, token, body, signal) {
    if (path === '/sync/pair') {
      const now = this.now(); this.#hits = this.#hits.filter((t) => now - t < 60_000); if (this.#hits.push(now) > 30) throw new SyncError(429, 'Slow down.'); const c = this.#code && this.#code.expires > now ? this.#code : null;
      if (!c || !eq(String(body?.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''), c.code)) { if (c && ++c.tries >= 5) this.#code = null; throw new SyncError(403, 'That code is wrong, used or expired. Create a new one on the other Mac.'); }
      if (!/^mac_[0-9a-f]{10}$/.test(body.device ?? '') || body.device === this.#s.device) throw new SyncError(400, 'A Mac cannot be paired with itself.'); this.#code = null;
      const t = `pts_${crypto.randomBytes(32).toString('base64url')}`; this.#s.peers = [...this.#s.peers.filter((p) => p.device !== body.device), { device: body.device, name: clean(body.name), tokenHash: sha256(t), added: now, last: null }]; this.#save(); this.scan(); this.emit('change'); return { token: t, device: this.#s.device, name: this.#s.name };
    }
    const h = typeof token === 'string' && token.startsWith('pts_') ? Buffer.from(sha256(token)) : null, p = h && this.#s.peers.find((x) => x.tokenHash && crypto.timingSafeEqual(Buffer.from(x.tokenHash), h)); if (!p) throw new SyncError(401, 'This Mac was removed from sync there.');
    p.last = this.now(); const theirs = { passwords: body?.share?.passwords === true, cards: body?.share?.cards === true }, kinds = this.#kinds(theirs);
    if (path === '/sync/bye') { this.remove(p.device); return {}; }
    if (path === '/sync/wait') { this.scan(); if (this.#digest(kinds) !== body.digest) return { changed: true }; await new Promise((ok) => { const end = () => { clearTimeout(t); this.#waiters.delete(end); signal?.removeEventListener('abort', end); ok(); }, t = setTimeout(end, this.hold); this.#waiters.add(end); signal?.addEventListener('abort', end); }); return { changed: this.#digest(this.#kinds(theirs)) !== body.digest }; }
    if (path === '/sync/hello') { this.scan(); const all = this.#all(kinds), st = body?.stamps ?? {}, newer = Object.keys(all).filter((k) => !(st[k] >= all[k].s)), want = Object.keys(st).filter((k) => kinds.has(kindOf(k)) && Sync.valid(st[k], Infinity) && !(all[k]?.s >= st[k])); this.emit('change'); return { records: this.#export(newer, kinds), want: want.slice(0, MAX), share: this.#s.share, open: !!this.vault?.unlocked, name: this.#s.name }; }
    if (path === '/sync/push') this.scan(); if (path === '/sync/push') return { n: this.merge(body?.records, theirs), digest: this.#digest(this.#kinds(theirs)) };
    throw new SyncError(404, 'Not found.');
  }

  // ---- calling the Mac that gave us the code
  async join(link) {
    let u; try { u = new URL(String(link).trim()); } catch {} const code = u?.searchParams.get('code'), pin = Buffer.from(u?.searchParams.get('pin') ?? '', 'base64url').toString('base64'); if (u?.protocol !== 'portico-sync:' || !u.port || !code || pin.length !== 44) throw new Error('That is not a complete sync code. Copy the whole line from the other Mac.');
    const first = !this.active, to = { host: u.hostname, port: +u.port, pin }, r = await this.#post(to, '/sync/pair', { code, device: this.#s.device, name: this.#s.name }); this.#s.peers = [...this.#s.peers.filter((p) => p.device !== r.device), { device: r.device, name: clean(r.name), ...to, token: r.token, added: this.now(), last: null }]; this.#s.removed = null; this.#save(); this.scan({ base: first }); this.emit('change'); this.start(); return r.name;
  }
  /** One full round with a Mac we call: get what is newer there, send what is newer here. */
  async round(p) {
    this.scan(); const all = this.#all(this.#kinds()), share = this.#share(), r = await this.#post(p, '/sync/hello', { stamps: Object.fromEntries(Object.entries(all).map(([k, x]) => [k, x.s])), share }), theirs = { passwords: r.share?.passwords && r.open, cards: r.share?.cards && r.open };
    let moved = this.merge(r.records, theirs); const kinds = this.#kinds(theirs), send = this.#export((r.want ?? []).filter((k) => kinds.has(kindOf(k))), kinds); moved += Object.keys(send).length; if (Object.keys(send).length) await this.#post(p, '/sync/push', { records: send, share });
    p.last = this.now(); p.name = clean(r.name ?? p.name); p.error = null; p.theirs = theirs; this.#save(); this.emit('change'); return { kinds, moved };
  }
  #share() { const o = !!this.vault?.unlocked; return { passwords: this.#s.share.passwords && o, cards: this.#s.share.cards && o }; }
  start() { for (const p of this.#s.peers) if (p.host && !this.#loops.has(p.device)) this.#loop(p); }
  async #loop(p) {
    const me = { stop: false, poke: () => {} }; this.#loops.set(p.device, me); let fails = 0, still = 0; const dirty = () => me.poke(); this.on('dirty', dirty);
    while (!me.stop && this.#s.peers.includes(p)) {
      try { const { kinds, moved } = await this.round(p); fails = 0; still = moved ? 0 : still + 1; if (still > 3) await new Promise((r) => { const t = setTimeout(r, Math.min(60_000, 500 * 2 ** still)); me.wake = () => { clearTimeout(t); r(); }; me.poke = () => { still = 0; me.wake(); }; }); const ctl = new AbortController(); let poked = false; me.poke = () => { poked = true; ctl.abort(); }; await this.#post(p, '/sync/wait', { digest: this.#digest(kinds), share: this.#share() }, ctl.signal).catch((e) => { if (!poked) throw e; }); me.poke = () => {}; if (poked) await new Promise((r) => setTimeout(r, 400)); }
      catch (e) {
        if (me.stop) break; if (e.status === 401) { this.#s.peers = this.#s.peers.filter((x) => x !== p); this.#s.removed = p.name; this.#save(); this.emit('change'); break; }
        const say = e.status ? e.message : /key mismatch/.test(e.message) ? 'Another computer answered at its address, so nothing was sent. Pair again if you reinstalled it.' : 'Not reachable right now. Changes are kept and sent later.'; if (p.error !== say) { p.error = say; this.emit('change'); }
        fails++; await new Promise((r) => { const t = setTimeout(r, Math.min(60_000, this.retry * fails)); me.poke = () => {}; me.wake = () => { clearTimeout(t); r(); }; });
      }
    }
    this.off('dirty', dirty); this.#loops.delete(p.device);
  }
  /** Tries now instead of waiting. */
  nudge() { this.scan(); for (const l of this.#loops.values()) { l.wake?.(); l.poke(); } this.start(); }
  stop() { for (const l of this.#loops.values()) { l.stop = true; l.wake?.(); l.poke(); } for (const w of [...this.#waiters]) w(); }
  remove(device) {
    const p = this.#s.peers.find((x) => x.device === device); if (!p) return; const l = this.#loops.get(device); if (l) { l.stop = true; l.wake?.(); l.poke(); } this.#s.peers = this.#s.peers.filter((x) => x !== p); if (p.token) this.#post(p, '/sync/bye', {}).catch(() => {});
    if (!this.active) { this.#s.records = {}; if (this.vault?.unlocked) this.vault.clearSyncNotes(); } this.#save(); for (const w of [...this.#waiters]) w(); this.emit('change');
  }
  set(what, v) { if (what === 'name') this.#s.name = clean(v) || this.#s.name; else if (what in this.#s.share) this.#s.share[what] = !!v; else throw new Error('Bad setting.'); this.#save(); this.emit('change'); this.nudge(); }
  view() { return { name: this.#s.name, share: { ...this.#s.share }, removed: this.#s.removed, peers: this.#s.peers.map((p) => ({ device: p.device, name: p.name, last: p.last, error: p.error ?? null, calls: !!p.host })), pending: this.#code && this.#code.expires > this.now() ? this.#code.expires : null }; }

  #post(to, path, body, signal) {
    return new Promise((resolve, reject) => {
      const req = https.request({ host: to.host, port: to.port, path, method: 'POST', rejectUnauthorized: false, agent: false, signal, headers: { host: `${to.host}:${to.port}`, 'content-type': 'application/json', ...(to.token ? { authorization: `Bearer ${to.token}` } : {}) } });
      req.setTimeout(this.hold + 20_000, () => req.destroy(new Error('timeout')));
      // Nothing is sent before the key matches, so an impostor sees neither the code nor any data.
      req.on('socket', (s) => s.once('secureConnect', () => { let pin = ''; try { pin = crypto.createHash('sha256').update(new crypto.X509Certificate(s.getPeerCertificate(true).raw).publicKey.export({ type: 'spki', format: 'der' })).digest('base64'); } catch {} if (pin !== to.pin) return req.destroy(new Error('key mismatch')); req.end(JSON.stringify(body)); }));
      req.on('error', reject); req.on('response', (res) => { const c = []; let n = 0; res.on('data', (d) => { n += d.length; if (n > 64e6) return req.destroy(new Error('too large')); c.push(d); }); res.on('error', reject); res.on('end', () => { let j; try { j = JSON.parse(Buffer.concat(c).toString('utf8')); } catch { return reject(new Error('bad answer')); } if (res.statusCode !== 200) return reject(new SyncError(res.statusCode, String(j.message ?? 'The other Mac refused.').slice(0, 200))); resolve(j); }); });
    });
  }
}
const clean = (s) => String(s ?? '').replace(/[\p{C}]/gu, '').trim().slice(0, 40) || 'Mac';
