import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { mozLz4, snss, bplist } from './formats.js';
import { webOrigin } from './util.js';

const AS = 'Library/Application Support', MAX_HISTORY = 10_000;
const chromium = (id, name, dir, app) => ({ id, name, kind: id === 'arc' ? 'arc' : 'chromium', dir: `${AS}/${dir}`, app });
export const SOURCES = [
  chromium('arc', 'Arc', 'Arc/User Data', 'arc'), chromium('chrome', 'Chrome', 'Google/Chrome', 'chrome'),
  { id: 'firefox', name: 'Firefox', kind: 'firefox', dir: `${AS}/Firefox` }, { id: 'safari', name: 'Safari', kind: 'safari', dir: 'Library/Safari' },
  chromium('edge', 'Edge', 'Microsoft Edge', 'edge'), chromium('brave', 'Brave', 'BraveSoftware/Brave-Browser', 'brave'),
  chromium('vivaldi', 'Vivaldi', 'Vivaldi', 'vivaldi'), { ...chromium('opera', 'Opera', 'com.operasoftware.Opera', 'opera'), single: true }, chromium('chromium', 'Chromium', 'Chromium', 'chromium'),
];
export class NeedsAccess extends Error { constructor() { super('macOS is blocking access to these files.'); this.code = 'needs_access'; } }

const text = (s, n = 300) => String(s ?? '').replace(/[\p{Cc}]/gu, ' ').trim().slice(0, n);
const web = (u) => (typeof u === 'string' && u.length < 8000 && webOrigin(u) ? u : null);
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const maybe = (fn, or) => { try { return fn(); } catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') throw new NeedsAccess(); return or; } };
const access = (e) => (e.code === 'EPERM' || e.code === 'EACCES' ? new NeedsAccess() : e);

/** Reads other browsers' data. Only ever opens copies of their databases, and never touches cookies or password files. */
export class Importer {
  constructor({ home = os.homedir(), scratch }) { this.home = home; this.scratch = scratch; }
  dir(s) { return path.join(this.home, s.dir); }
  /** Which browsers have data here. Looks only at whether folders exist. */
  detect() { return SOURCES.filter((s) => fs.existsSync(this.dir(s))).map(({ id, name }) => ({ id, name })); }
  source(id) { const s = SOURCES.find((x) => x.id === id); if (!s || !fs.existsSync(this.dir(s))) throw new Error('That browser was not found on this Mac.'); return s; }

  profiles(id) {
    const s = this.source(id), dir = this.dir(s);
    try {
      if (s.kind === 'safari') { fs.readdirSync(dir); return { profiles: [{ id: 'main', name: 'Safari' }], open: false }; }
      if (s.kind === 'firefox') {
        const out = []; let cur = null;
        for (const line of fs.readFileSync(path.join(dir, 'profiles.ini'), 'utf8').split(/\r?\n/)) { const h = /^\[(.+)\]$/.exec(line); if (h) { cur = /^Profile/.test(h[1]) ? {} : null; if (cur) out.push(cur); continue; } const m = /^(\w+)=(.*)$/.exec(line); if (m && cur) cur[m[1]] = m[2]; }
        const all = out.filter((p) => p.Path).map((p) => ({ id: p.Path, name: p.Name ?? p.Path, root: p.IsRelative === '0' ? p.Path : path.join(dir, p.Path) })).filter((p) => fs.existsSync(path.join(p.root, 'places.sqlite')));
        return { profiles: all.map(({ root, ...p }) => p), open: all.some((p) => { try { fs.lstatSync(path.join(p.root, 'lock')); return true; } catch { return false; } }) };
      }
      const names = maybe(() => json(path.join(dir, 'Local State')).profile.info_cache, {}) ?? {}, usable = (p) => ['Bookmarks', 'History', 'Preferences'].some((f) => fs.existsSync(path.join(dir, p, f)));
      const ids = s.single ? (usable('') ? ['.'] : []) : fs.readdirSync(dir).filter((d) => /^(Default|Profile \d+)$/.test(d) && usable(d));
      return { profiles: ids.map((p) => ({ id: p, name: text(names[p]?.name || (p === '.' ? s.name : p), 60) })), open: (() => { try { fs.lstatSync(path.join(dir, 'SingletonLock')); return true; } catch { return false; } })() };
    } catch (e) { throw access(e); }
  }

  /** Everything that can be imported from one profile. */
  read(id, profileId) {
    const s = this.source(id), dir = this.dir(s); if (!this.profiles(id).profiles.some((p) => p.id === profileId)) throw new Error('That profile was not found.');
    const problems = [], part = (what, fn, or) => { try { return fn() ?? or; } catch (e) { const x = access(e); if (x instanceof NeedsAccess && s.kind === 'safari' && what === 'Bookmarks') throw x; if (e.code !== 'ENOENT') problems.push(`${what}: ${x.message}`); return or; } };
    const root = s.kind === 'firefox' && path.isAbsolute(profileId) ? profileId : path.join(dir, s.kind === 'safari' ? '' : profileId), r = this[s.kind](root, part, s, profileId);
    const seen = new Set(), clean = { key: `${id}:${profileId}`, name: s.name, problems, extensions: r.extensions,
      bookmarks: r.bookmarks.flatMap((b) => (web(b.url) ? [{ url: b.url, title: text(b.title) || webOrigin(b.url), folder: text(b.folder, 200) }] : [])),
      history: r.history.flatMap((h) => (web(h.url) && !seen.has(h.url) && h.t > 0 ? [seen.add(h.url) && { url: h.url, title: text(h.title), n: Math.max(1, h.n | 0), t: Math.min(Date.now(), Math.round(h.t)) }] : [])),
      spaces: r.spaces.map((x) => ({ ...x, name: text(x.name, 40) || s.name, tabs: x.tabs.flatMap((t) => (web(t.url) ? [{ url: t.url, title: text(t.title), pinned: !!t.pinned, folder: text(t.folder, 80) }] : [])) })).filter((x) => x.tabs.length || s.kind === 'arc') };
    return clean;
  }

  /** Runs `fn` on a private copy of a database, because the browser may be using the original. */
  #db(file, fn) {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    fs.accessSync(file, fs.constants.R_OK);
    for (let go = 0; ; go++) {
      fs.mkdirSync(this.scratch, { recursive: true, mode: 0o700 }); const tmp = fs.mkdtempSync(path.join(this.scratch, 'copy-')); let db;
      try {
        for (const ext of ['', '-wal']) if (fs.existsSync(file + ext)) { fs.copyFileSync(file + ext, path.join(tmp, `db${ext}`)); fs.chmodSync(path.join(tmp, `db${ext}`), 0o600); }
        db = new DatabaseSync(path.join(tmp, 'db')); return fn((sql, ...a) => db.prepare(sql).all(...a));
      } catch (e) { if (go >= 2 || e.code !== 'ERR_SQLITE_ERROR') throw e.code === 'ERR_SQLITE_ERROR' ? new Error('could not be read. Quit that browser and try again.') : e; } // copied in the middle of a write
      finally { try { db?.close(); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); }
    }
  }

  chromium(root, part, s) {
    const bookmarks = part('Bookmarks', () => {
      const out = [], walk = (n, folder) => { if (n?.type === 'url') out.push({ url: n.url, title: n.name, folder }); else for (const c of n?.children ?? []) walk(c, c.type === 'folder' ? [folder, c.name].filter(Boolean).join(' / ') : folder); };
      for (const [k, name] of [['bookmark_bar', ''], ['other', 'Other'], ['synced', 'Mobile']]) walk(json(path.join(root, 'Bookmarks')).roots?.[k], name); return out;
    }, []);
    const history = part('History', () => this.#db(path.join(root, 'History'), (q) => q('SELECT url, title, visit_count AS n, last_visit_time / 1000 AS ms FROM urls WHERE hidden = 0 ORDER BY last_visit_time DESC LIMIT ?', MAX_HISTORY).map((r) => ({ url: r.url, title: r.title, n: r.n, t: Number(r.ms) - 11644473600000 }))), []);
    const tabs = s.kind === 'arc' ? [] : part('Open tabs', () => {
      const dir = path.join(root, 'Sessions'); let open = [];
      for (const f of (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((x) => /^Session_\d+$/.test(x)).sort().reverse()) { open = snss(fs.readFileSync(path.join(dir, f))); if (open.length) break; }
      if (!open.some((t) => t.pinned)) { const pins = maybe(() => json(path.join(root, 'Preferences')).pinned_tabs, []) ?? []; open = [...pins.map((p) => ({ url: p.url, title: '', pinned: true })), ...open]; }
      return open;
    }, []);
    return { bookmarks, history, spaces: [{ key: `${s.id}:${path.basename(root)}`, name: s.name, tabs }], extensions: part('Extensions', () => this.#extensions(root), []) };
  }
  #extensions(root) {
    const dir = path.join(root, 'Extensions'), set = {}; for (const f of ['Preferences', 'Secure Preferences']) Object.assign(set, maybe(() => json(path.join(root, f)).extensions?.settings, {}));
    return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((i) => /^[a-p]{32}$/.test(i)).flatMap((i) => {
      try {
        const v = fs.readdirSync(path.join(dir, i)).filter((x) => /^\d/.test(x)).sort().at(-1), base = path.join(dir, i, v), m = json(path.join(base, 'manifest.json'));
        if (m.theme || m.app || set[i]?.from_webstore === false) return [];
        const msg = /^__MSG_(\w+)__$/.exec(m.name)?.[1]; let name = m.name;
        if (msg) { const all = json(path.join(base, '_locales', path.basename(String(m.default_locale)), 'messages.json')); name = Object.entries(all).find(([k]) => k.toLowerCase() === msg.toLowerCase())?.[1].message ?? i; }
        return [{ id: i, name: text(name, 80), on: set[i]?.state !== 0, store: true }];
      } catch { return []; }
    });
  }

  arc(root, part, s, profileId) {
    const base = this.chromium(root, part, s);
    base.spaces = part('Spaces', () => {
      const c = json(path.join(this.dir(s), '../StorableSidebar.json')).sidebar.containers.find((x) => Array.isArray(x.spaces)); if (!c) throw new Error('the format is not one this version knows.');
      const pairs = (l) => new Map((l ?? []).flatMap((x, i, a) => (typeof x === 'string' && a[i + 1] && typeof a[i + 1] === 'object' ? [[x, a[i + 1]]] : [])));
      const items = pairs(c.items), of = (p) => p?.custom?._0?.directoryBasename ?? 'Default', out = [];
      const list = (cid, pinned) => {
        const tabs = [], seen = new Set();
        const walk = (iid, folder) => {
          const it = items.get(iid); if (!it || seen.has(iid)) return; seen.add(iid); const tab = it.data?.tab;
          if (tab) return void tabs.push({ url: tab.savedURL, title: it.title || tab.savedTitle, pinned, folder: pinned ? folder : '' });
          const next = it.data?.list ? [folder, it.title || 'Folder'].filter(Boolean).join(' / ') : folder; for (const k of it.childrenIds ?? []) walk(k, next);
        };
        walk(cid, ''); return tabs;
      };
      const favs = new Map(); for (let i = 0; i + 1 < (c.topAppsContainerIDs ?? []).length; i += 2) favs.set(of(c.topAppsContainerIDs[i]), c.topAppsContainerIDs[i + 1]);
      for (const sp of pairs(c.spaces).values()) {
        if (of(sp.profile) !== profileId) continue;
        const ids = sp.containerIDs ?? (sp.newContainerIDs ?? []).map((x) => (typeof x === 'string' ? x : Object.keys(x)[0])), after = (k) => { const i = ids.indexOf(k); return i < 0 ? null : ids[i + 1]; };
        const tabs = [...list(after('pinned'), true), ...list(after('unpinned'), false)];
        if (!out.length && favs.has(profileId)) tabs.unshift(...list(favs.get(profileId), true));
        out.push({ key: `arc:${sp.id}`, name: sp.title, tabs, part: profileId === 'Default' ? null : `arc-${profileId.replace(/\W+/g, '-').toLowerCase()}` });
      }
      return out;
    }, []);
    return base;
  }

  firefox(root, part) {
    const places = path.join(root, 'places.sqlite');
    const bookmarks = part('Bookmarks', () => this.#db(places, (q) => {
      const rows = new Map(q('SELECT b.id, b.type, b.parent, b.title, b.guid, p.url FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk ORDER BY b.parent, b.position').map((r) => [r.id, r]));
      const names = { root________: null, menu________: '', toolbar_____: '', unfiled_____: 'Other', mobile______: 'Mobile' };
      const folder = (r, d = 0) => { if (!r || d > 50) return ''; if (r.guid === 'tags________') return null; if (r.guid in names) return names[r.guid] ?? ''; const up = folder(rows.get(r.parent), d + 1); return up === null ? null : [up, r.title].filter(Boolean).join(' / '); };
      return [...rows.values()].filter((r) => r.type === 1).flatMap((r) => { const f = folder(rows.get(r.parent)); return f === null ? [] : [{ url: r.url, title: r.title, folder: f }]; });
    }), []);
    const history = part('History', () => this.#db(places, (q) => q('SELECT url, title, visit_count AS n, last_visit_date / 1000 AS t FROM moz_places WHERE visit_count > 0 AND hidden = 0 AND last_visit_date IS NOT NULL ORDER BY last_visit_date DESC LIMIT ?', MAX_HISTORY)).map((r) => ({ ...r, t: Number(r.t) })), []);
    const tabs = part('Open tabs', () => {
      const f = ['sessionstore-backups/recovery.jsonlz4', 'sessionstore.jsonlz4', 'sessionstore-backups/previous.jsonlz4'].map((x) => path.join(root, x)).find((x) => fs.existsSync(x)); if (!f) return [];
      return (mozLz4(fs.readFileSync(f)).windows ?? []).flatMap((w) => (w.tabs ?? []).map((t) => { const e = t.entries?.[(t.index ?? t.entries.length) - 1] ?? {}; return { url: e.url, title: e.title, pinned: !!t.pinned }; }));
    }, []);
    const extensions = part('Extensions', () => (json(path.join(root, 'extensions.json')).addons ?? []).filter((a) => a.type === 'extension' && a.location === 'app-profile').map((a) => ({ id: text(a.id, 100), name: text(a.defaultLocale?.name || a.id, 80), on: !!a.active, store: false })), []);
    return { bookmarks, history, spaces: [{ key: `firefox:${path.basename(root)}`, name: 'Firefox', tabs }], extensions };
  }

  safari(root, part) {
    const bookmarks = part('Bookmarks', () => {
      const out = [], names = { BookmarksBar: '', BookmarksMenu: '', 'com.apple.ReadingList': 'Reading List' };
      const walk = (n, folder) => { for (const c of n?.Children ?? []) { if (c.WebBookmarkType === 'WebBookmarkTypeLeaf') out.push({ url: c.URLString, title: c.URIDictionary?.title, folder }); else walk(c, [folder, names[c.Title] ?? c.Title].filter(Boolean).join(' / ')); } };
      walk(bplist(fs.readFileSync(path.join(root, 'Bookmarks.plist'))), ''); return out;
    }, []);
    const history = part('History', () => this.#db(path.join(root, 'History.db'), (q) => q('SELECT i.url AS url, i.visit_count AS n, MAX(v.visit_time) AS t, v.title AS title FROM history_items i JOIN history_visits v ON v.history_item = i.id GROUP BY i.id ORDER BY t DESC LIMIT ?', MAX_HISTORY).map((r) => ({ ...r, t: (r.t + 978307200) * 1000 }))), []);
    const tabs = part('Open tabs', () => {
      const f = [path.join(root, '../Containers/com.apple.Safari/Data/Library/Safari/SafariTabs.db'), path.join(root, 'SafariTabs.db')].find((x) => fs.existsSync(x)); if (!f) return [];
      return this.#db(f, (q) => q("SELECT title, url FROM bookmarks WHERE url IS NOT NULL AND url <> '' ORDER BY parent, order_index").map((r) => ({ ...r, pinned: false })));
    }, []);
    return { bookmarks, history, spaces: [{ key: 'safari:main', name: 'Safari', tabs }], extensions: [] };
  }
}

/** Where each browser hides its own password export. Decrypting their files would need the keychain, so this app does not try. */
export const PASSWORD_STEPS = {
  chromium: (n, url) => [`In ${n}, open ${url}`, 'Choose Export passwords and confirm with Touch ID or your Mac password', 'Save the file, then choose it here'],
  steps(id) {
    if (id === 'firefox') return ['In Firefox, open about:logins', 'Open the ⋯ menu and choose Export Passwords', 'Save the file, then choose it here'];
    if (id === 'safari') return ['Open the Passwords app on your Mac', 'Choose File > Export All Passwords to File', 'Save the file, then choose it here'];
    const s = SOURCES.find((x) => x.id === id); return s && this.chromium(s.name, `${{ edge: 'edge', brave: 'brave', vivaldi: 'vivaldi', opera: 'opera' }[id] ?? 'chrome'}://password-manager/settings`);
  },
};
