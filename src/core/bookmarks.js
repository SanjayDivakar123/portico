import { EventEmitter } from 'node:events';
import { id, readJson, writeJson, webOrigin } from './util.js';
const tidy = (s, n) => String(s ?? '').replace(/[\p{Cc}]/gu, ' ').trim().slice(0, n);

/** Saved pages, in folders written as "Work / Design". */
export class Bookmarks extends EventEmitter {
  constructor(file) { super(); this.file = file; this.items = readJson(file, []).filter((b) => webOrigin(b?.url)); }
  #save() { writeJson(this.file, this.items); this.emit('change'); }
  has(url, folder) { return this.items.some((b) => b.url === url && (folder === undefined || b.folder === folder)); }
  add({ url, title, folder = '' }) {
    if (!webOrigin(url)) throw new Error('Only web pages can be bookmarked.');
    const old = this.items.find((b) => b.url === url && b.folder === folder); if (old) return old;
    const b = { id: id('bm_'), url, title: tidy(title, 300) || webOrigin(url), folder: tidy(folder, 200), added: Date.now() }; this.items.push(b); this.#save(); return b;
  }
  /** Skips what is already saved, so importing twice changes nothing. */
  merge(list) {
    const seen = new Set(this.items.map((b) => `${b.folder}\n${b.url}`)); let added = 0;
    for (const b of list) { const k = `${b.folder}\n${b.url}`; if (seen.has(k) || !webOrigin(b.url)) continue; seen.add(k); added++; this.items.push({ id: id('bm_'), url: b.url, title: tidy(b.title, 300), folder: tidy(b.folder, 200), added: Date.now() }); }
    if (added) this.#save(); return { added, skipped: list.length - added };
  }
  remove(ids) { const s = new Set([ids].flat()); this.items = this.items.filter((b) => !s.has(b.id)); this.#save(); }
  /** Used by sync. */
  put(b) { const i = this.items.findIndex((x) => x.id === b.id); if (i < 0) this.items.push(b); else this.items[i] = b; }
  flush() { this.#save(); }
}
