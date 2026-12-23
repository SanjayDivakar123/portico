/**
 * Remembers secrets that were filled for an agent and removes them from everything agents get back.
 * Kept in memory only. Values shorter than 6 characters (such as a card's security code) are too
 * short to search for safely; those are protected by hiding the field itself.
 */
export class Redactor {
  #secrets = new Map(); // value -> matchers
  add(value) {
    const v = String(value ?? '');
    if (v.length < 6 || this.#secrets.has(v)) return;
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const forms = new Set([v, encodeURIComponent(v), encodeURIComponent(v).replace(/%20/g, '+'), JSON.stringify(v).slice(1, -1),
      v.replace(/&/g, '&amp;').replace(/</g, '&lt;'), Buffer.from(v).toString('base64').replace(/=+$/, '')]);
    const parts = [...forms].map(esc);
    if (/^\d{12,19}$/.test(v)) parts.push([...v].join('[\\s.\\-\\u00a0]*'));
    this.#secrets.set(v, new RegExp(parts.join('|'), 'gi'));
  }
  clean(text) { let s = String(text); for (const re of this.#secrets.values()) s = s.replace(re, '[hidden secret]'); return s; }
  found(text) { return this.clean(text) !== String(text); }
  clear() { this.#secrets.clear(); }
}
