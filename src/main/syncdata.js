import { sha256, webOrigin, originIsSecure } from '../core/util.js';
const COLORS = ['violet', 'blue', 'teal', 'green', 'amber', 'rose', 'slate'], SHARED = ['search', 'archiveHours'], text = (v, n) => typeof v === 'string' && v.length <= n, ID = /^[\w-]{3,60}$/;
export const markKey = (url, folder = '') => `mark:${sha256(`${folder}\n${url}`).slice(0, 32)}`;

/** What sync may see and change. Agents, tasks, permissions, remembered card sites, network addresses and lock settings are not in here at all. */
export function syncData({ browser, bookmarks, vault, extensions, searches }) {
  const others = () => (browser.settings.syncedExtensions ??= {}), own = (t) => !t.owner && !t.task && !t.nosync && webOrigin(t.url);
  return {
    kinds: () => new Set(['space', 'tab', 'order', 'mark', 'set', 'never', 'ext', 'login', 'card']),
    read() {
      const m = new Map();
      for (const s of browser.spaces) m.set(`space:${s.id}`, { name: s.name, color: s.color, own: !!s.own });
      m.set('order:spaces', browser.spaces.map((s) => s.id));
      for (const s of browser.spaces) { const l = browser.inSpace(s.id).filter(own); m.set(`order:${s.id}`, l.map((t) => t.id)); for (const t of l) { if (t.pinned && t.url === t.home) t.homeTitle = t.title; m.set(`tab:${t.id}`, { space: s.id, url: t.pinned ? t.home ?? t.url : t.url, title: String((t.pinned ? t.homeTitle ?? t.title : t.title) ?? '').slice(0, 300), pinned: !!t.pinned, folder: t.pinned ? t.folder ?? '' : '' }); } }
      for (const b of bookmarks.items) m.set(markKey(b.url, b.folder ?? ''), { url: b.url, title: b.title, folder: b.folder ?? '' });
      for (const k of SHARED) m.set(`set:${k}`, browser.settings[k]); for (const o of browser.settings.neverSave ?? []) m.set(`never:${o}`, 1);
      for (const [i, n] of Object.entries(others())) m.set(`ext:${i}`, { name: n }); for (const x of extensions?.items ?? []) if (x.source === 'store') m.set(`ext:${x.id}`, { name: x.name });
      if (vault.unlocked) { for (const l of vault.logins()) { const { id, updated, ...v } = vault.login(l.id); m.set(`login:${id}`, v); } for (const c of vault.cards()) { const { id, updated, origins, seen, ...v } = vault.card(c.id); m.set(`card:${id}`, v); } }
      return m;
    },
    /** Nothing from another Mac is taken at face value. */
    check(key, v) {
      const i = key.indexOf(':'), kind = key.slice(0, i), id = key.slice(i + 1); if (kind !== 'never' && !ID.test(id)) return false;
      switch (kind) {
        case 'space': return text(v?.name, 40) && COLORS.includes(v.color) && typeof v.own === 'boolean';
        case 'tab': return !!webOrigin(v?.url) && text(v.url, 8000) && text(v.title, 400) && ID.test(v.space) && typeof v.pinned === 'boolean' && text(v.folder, 80);
        case 'order': return Array.isArray(v) && v.length < 20_000 && v.every((x) => typeof x === 'string' && ID.test(x));
        case 'mark': return !!webOrigin(v?.url) && text(v.url, 8000) && text(v.title, 1000) && text(v.folder, 400) && markKey(v.url, v.folder) === key;
        case 'set': return id === 'search' ? Object.hasOwn(searches, v) : id === 'archiveHours' && [0, 12, 24, 168].includes(v);
        case 'never': return webOrigin(id) === id && v === 1; case 'ext': return /^[a-p]{32}$/.test(id) && text(v?.name, 80);
        case 'login': return !!webOrigin(v?.origin) && webOrigin(v.origin) === v.origin && originIsSecure(v.origin) && text(v.username, 300) && text(v.password, 2000) && !!v.password && text(v.title, 120) && (v.past === undefined || (Array.isArray(v.past) && v.past.length <= 5 && v.past.every((p) => text(p?.password, 2000) && Number.isFinite(p.until))));
        case 'card': return /^\d{12,19}$/.test(v?.number) && /^\d\d\/\d\d$/.test(v.exp) && /^(\d{3,4})?$/.test(v.cvc ?? '') && text(v.holder, 200) && text(v.label, 120) && text(v.postal ?? '', 20);
      } return false;
    },
    write(change) {
      const by = (k) => [...change].filter(([key]) => key.startsWith(`${k}:`)).map(([key, v]) => [key.slice(k.length + 1), v]), gone = [];
      for (const [id, v] of by('space')) { const s = browser.spaces.find((x) => x.id === id); if (v && s) Object.assign(s, { name: v.name, color: v.color }); else if (v) browser.spaces.push({ id, name: v.name, color: v.color, own: v.own, active: null }); else if (s) gone.push(s); }
      for (const [id, v] of by('tab')) {
        const t = browser.tabs.get(id);
        if (!v) { if (!t) continue; if (browser.shown?.(t)) { t.nosync = true; continue; } t.pinned = false; browser.drop(t); for (const s of browser.spaces) if (s.active === id) s.active = null; continue; } // closed there; the one you are looking at stays, but only here
        if (!browser.spaces.some((s) => s.id === v.space)) { if (change.get(`space:${v.space}`)) continue; browser.spaces.push({ id: v.space, name: 'Space', color: 'blue', own: false, active: null }); }
        if (!t) { browser.tabs.set(id, { id, spaceId: v.space, url: v.url, title: v.title, favicon: null, pinned: v.pinned, home: v.pinned ? v.url : null, folder: v.pinned ? v.folder : '', owner: null, last: Date.now(), view: null }); continue; }
        if (t.owner) continue; const was = t.spaceId; Object.assign(t, { pinned: v.pinned, home: v.pinned ? v.url : null, folder: v.pinned ? v.folder : '' }); if (!t.view) { t.url = v.url; t.title = v.title; } // a page that is open here is not reloaded under your hands
        if (was !== v.space && !browser.shown?.(t)) { t.spaceId = v.space; for (const s of browser.spaces) if (s.id === was && s.active === id) s.active = null; if (t.view) browser.unload(t); }
      }
      for (const s of gone) if (browser.spaces.length > 1 && !browser.inSpace(s.id).some((t) => t.nosync || browser.shown?.(t))) { for (const t of browser.inSpace(s.id)) browser.drop(t); browser.spaces = browser.spaces.filter((x) => x !== s); if (browser.spaceId === s.id) browser.spaceId = browser.spaces[0].id; }
      for (const [id, v] of by('order')) { if (!v) continue; const at = new Map(v.map((x, i) => [x, i])), rank = (x) => at.get(x) ?? -1; if (id === 'spaces') browser.spaces.sort((a, b) => (at.has(a.id) ? at.get(a.id) : 1e9) - (at.has(b.id) ? at.get(b.id) : 1e9)); else { const all = [...browser.tabs], mine = all.filter(([, t]) => t.spaceId === id).sort(([a], [b]) => rank(a) - rank(b)); let i = 0; browser.tabs = new Map(all.map((e) => (e[1].spaceId === id ? mine[i++] : e))); } }
      browser.splits = browser.splits.filter((s) => s.ids.every((i) => browser.tabs.has(i)));
      const marks = by('mark'); if (marks.length) { const drop = new Set(marks.map(([h]) => `mark:${h}`)), keep = bookmarks.items.filter((b) => !drop.has(markKey(b.url, b.folder ?? ''))); bookmarks.replace([...keep, ...marks.filter(([, v]) => v).map(([h, v]) => ({ id: bookmarks.items.find((b) => markKey(b.url, b.folder ?? '') === `mark:${h}`)?.id ?? `bm_${h.slice(0, 10)}`, url: v.url, title: v.title, folder: v.folder }))]); }
      for (const [k, v] of by('set')) if (v !== null) browser.settings[k] = v; for (const [o, v] of by('never')) browser.settings.neverSave = [...(browser.settings.neverSave ?? []).filter((x) => x !== o), ...(v ? [o] : [])];
      for (const [i, v] of by('ext')) if (v) others()[i] = v.name; else delete others()[i];
      if (vault.unlocked) { const l = by('login'), c = by('card'); if (l.length || c.length) vault.applySync(l, c); }
      browser.layout();
    },
  };
}
