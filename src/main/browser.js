import { WebContentsView, session, app, shell as os, Menu, clipboard } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { providerOf } from '../core/providers.js';
import { chosen } from '../core/history.js';
import { id, readJson, writeJson, webOrigin, sameSite, AgentError } from '../core/util.js';

const GAP = 8, STRIP = 44, PANEL = 348, DOT = ['violet', 'blue', 'teal', 'green', 'amber', 'rose', 'slate'];
const HOUR = 3600_000, MAX_HISTORY = 12_000;
const PAGE_PRELOAD = path.join(import.meta.dirname, '../preload/page.cjs');
// An extension may move between its own pages, not into another extension's.
const ownPage = (t, url) => { const x = /^chrome-extension:\/\/[a-p]{32}\//.exec(url)?.[0]; return !!x && t.url.startsWith(x); };
const sleep = (ms, signal) => new Promise((r, j) => { const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); j(new AgentError('stopped', 'Stopped.')); }, { once: true }); });
export const SEARCH = { google: ['Google', 'https://www.google.com/search?q='], duckduckgo: ['DuckDuckGo', 'https://duckduckgo.com/?q='], bing: ['Bing', 'https://www.bing.com/search?q='], brave: ['Brave Search', 'https://search.brave.com/search?q='] };

/** Spaces, tabs, layout and session restore. Knows nothing about agents' permissions. */
export class Browser extends EventEmitter {
  constructor({ dir, win, shellView, overlayView }) {
    super();
    Object.assign(this, { win, shellView, overlayView, file: path.join(dir, 'session.json'), historyFile: path.join(dir, 'history.json') });
    const s = readJson(this.file, null); this.first = !s;
    this.spaces = s?.spaces?.length ? s.spaces : [{ id: 'space_home', name: 'Home', color: 'green', own: false, active: null }];
    this.spaceId = this.spaces.some((x) => x.id === s?.spaceId) ? s.spaceId : this.spaces[0].id;
    this.tabs = new Map((s?.tabs ?? []).filter((t) => webOrigin(t.url) && this.spaces.some((x) => x.id === t.spaceId)).map((t) => [t.id, { ...t, view: null }]));
    this.splits = (s?.splits ?? []).filter((x) => x.ids.every((i) => this.tabs.has(i)));
    this.archive = s?.archive ?? [];
    this.settings = { search: 'google', archiveHours: 12, lockMinutes: 60, remote: null, autoUpdate: true, neverSave: [], ...s?.settings };
    this.ui = { sidebar: 252, hidden: false, panel: false, view: 'page', ...s?.ui, view: 'page' };
    const past = readJson(this.historyFile, []); this.history = (Array.isArray(past) ? past : []).filter((h) => webOrigin(h?.url)); this.historyRev = 0; // rev: goes up when something was removed or imported, or a tab was closed
    this.strips = 0; this.menuOpen = 0; this.mouseDown = false; this.agentLive = new Map(); this.sessions = new Set(); this.downloads = [];
    setInterval(() => this.archiveOld(), 10 * 60_000).unref();
    this.archiveOld();
  }

  // ---- persistence
  changed({ save = true } = {}) {
    this.emit('change');
    if (save && !this.saveTimer) this.saveTimer = setTimeout(() => this.trySave(), 600);
  }
  /** A full or read-only disk must not stop the browser. Keep the data in memory, say so, and try again. */
  trySave() { try { this.save(); if (this.unsaved) { this.unsaved = null; this.emit('change'); } } catch (e) { this.unsaved = e.code === 'ENOSPC' ? 'This Mac is out of disk space, so your tabs and history are not being saved.' : 'Your tabs and history could not be saved.'; this.historyDirty = true; this.emit('change'); clearTimeout(this.saveTimer); this.saveTimer = setTimeout(() => this.trySave(), 15_000); } }
  save() {
    clearTimeout(this.saveTimer); this.saveTimer = null;
    const strip = ({ view, loading, error, audible, muted, waiting, ...t }) => t;
    writeJson(this.file, { spaces: this.spaces, spaceId: this.spaceId, tabs: [...this.tabs.values()].map(strip), splits: this.splits, archive: this.archive.slice(0, 200), settings: this.settings, ui: this.ui });
    if (this.historyDirty) { this.historyDirty = false; writeJson(this.historyFile, this.history); }
  }

  // ---- spaces
  get space() { return this.spaces.find((s) => s.id === this.spaceId); }
  get active() { return this.tabs.get(this.space.active) ?? null; }
  addSpace({ name, color, own }) {
    const s = { id: id('space_'), name: String(name || 'New space').slice(0, 40), color: DOT.includes(color) ? color : 'blue', own: !!own, active: null };
    this.spaces.push(s); this.setSpace(s.id);
  }
  editSpace(sid, { name, color }) { const s = this.spaces.find((x) => x.id === sid); if (!s) return; if (name) s.name = String(name).slice(0, 40); if (DOT.includes(color)) s.color = color; this.changed(); }
  removeSpace(sid) {
    if (this.spaces.length < 2) throw new Error('Keep at least one space.');
    for (const t of [...this.tabs.values()]) if (t.spaceId === sid) this.drop(t);
    this.spaces = this.spaces.filter((s) => s.id !== sid);
    if (this.spaceId === sid) this.setSpace(this.spaces[0].id); else this.changed();
  }
  setSpace(sid) { if (!this.spaces.some((s) => s.id === sid)) return; this.spaceId = sid; this.ui.view = 'page'; if (this.active) this.ensure(this.active); this.layout(); this.focusPage(); }
  stepSpace(n) { const i = this.spaces.findIndex((s) => s.id === this.spaceId); this.setSpace(this.spaces[(i + n + this.spaces.length) % this.spaces.length].id); }
  inSpace(sid = this.spaceId) { return [...this.tabs.values()].filter((t) => t.spaceId === sid); }

  // ---- tabs
  session(space) {
    const part = space.own ? `persist:${/^[\w-]{1,80}$/.test(space.part ?? '') ? space.part : space.id}` : 'persist:main';
    const ses = session.fromPartition(part);
    if (!this.sessions.has(ses)) { this.sessions.add(ses); this.emit('session', ses); }
    return ses;
  }
  create({ url, spaceId = this.spaceId, owner = null, task = null, background = false, pinned = false, after = null }) {
    const t = { id: id('tab_'), spaceId, url, title: '', favicon: null, pinned, home: pinned ? url : null, owner, ...(task ? { task } : {}), last: Date.now(), view: null }; this.emit('created', t);
    const list = [...this.tabs.entries()];
    const at = after ? list.findIndex(([k]) => k === after) + 1 : list.findIndex(([, x]) => x.spaceId === spaceId && !x.pinned);
    list.splice(at < 0 ? list.length : at, 0, [t.id, t]);
    this.tabs = new Map(list);
    if (background) { this.changed(); } else this.activate(t.id);
    return t;
  }
  webPreferences(space) {
    // The preload also runs in frames (sandboxed, in its own world): sign-in and card forms often live in one.
    return { preload: PAGE_PRELOAD, nodeIntegrationInSubFrames: true, session: this.session(space), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: true, safeDialogs: true };
  }
  /** Give the tab a live page if it has none. */
  ensure(t, { webContents = null } = {}) {
    if (t.view) return t.view.webContents;
    const space = this.spaces.find((s) => s.id === t.spaceId);
    const view = webContents ?? new WebContentsView({ webPreferences: this.webPreferences(space) });
    t.view = view; t.error = null;
    view.setBorderRadius(10); view.setBackgroundColor('#ffffff'); view.setVisible(false);
    this.wire(t, view.webContents); this.emit('attached', t, view.webContents);
    if (!webContents) view.webContents.loadURL(t.url).catch(() => {});
    return view.webContents;
  }
  wire(t, wc) {
    const up = (patch, o) => { Object.assign(t, patch); this.changed(o); };
    const live = { save: false };
    wc.on('page-title-updated', (_e, title) => { up({ title: title.slice(0, 300) }); const h = this.history.find((x) => x.url === t.url); if (h && h.title !== t.title) { h.title = t.title; this.historyDirty = true; } });
    wc.on('did-start-loading', () => up({ loading: true }, live));
    wc.on('did-stop-loading', () => { up({ loading: false }, live); this.emit('loaded', t); });
    wc.on('did-start-navigation', (e) => { if (e.isMainFrame && !e.isSameDocument) { up({ error: null, waiting: false }, live); this.layout(); } });
    wc.on('did-navigate', (_e, url) => { if (ownPage(t, url)) up({ url }); if (webOrigin(url)) { up({ url, title: '', favicon: webOrigin(url) === webOrigin(t.url) ? t.favicon : null }); this.visit(url); } this.emit('navigated', t); });
    wc.on('did-navigate-in-page', (_e, url, main) => { if (main && webOrigin(url)) up({ url }); });
    wc.on('did-fail-load', (_e, code, desc, url, main) => { if (main && code !== -3) { up({ error: { code, desc, url }, url: webOrigin(url) ? url : t.url, title: t.title || 'Page not available' }); this.layout(); } });
    wc.on('render-process-gone', (_e, d) => { if (d.reason === 'clean-exit') return; up({ error: { code: 0, desc: 'This page stopped working.', url: t.url } }, live); this.layout(); });
    wc.on('page-favicon-updated', async (_e, urls) => {
      const u = urls.find((x) => /^(https?|data):/.test(x)); if (!u) return;
      try {
        if (u.startsWith('data:image/')) { if (u.length < 60_000) up({ favicon: u }); return; }
        const r = await wc.session.fetch(u, { signal: AbortSignal.timeout(8000) }); const type = r.headers.get('content-type') ?? '';
        const b = Buffer.from(await r.arrayBuffer());
        if (r.ok && /^image\//.test(type) && b.length < 80_000) up({ favicon: `data:${type.split(';')[0]};base64,${b.toString('base64')}` });
      } catch {}
    });
    wc.on('before-mouse-event', (_e, m) => { this.mouseDown = m.type === 'mouseDown' || (m.type !== 'mouseUp' && !!m.modifiers?.some((x) => /buttondown/i.test(x))); });
    wc.on('audio-state-changed', (e) => up({ audible: e.audible }, live));
    wc.on('focus', () => { const s = this.splitOf(t.id); if (s && this.space.active !== t.id && s.ids.includes(this.space.active)) { this.space.active = t.id; this.layout(); } });
    wc.on('found-in-page', (_e, r) => this.emit('found', r));
    const guard = (e, url) => {
      if (webOrigin(url) || ownPage(t, url) || url === 'about:blank' || url.startsWith('blob:http')) return;
      e.preventDefault();
      if (/^(mailto|tel):/i.test(url) && t.id === this.space.active && !this.agentLive.has(t.id)) os.openExternal(url).catch(() => {});
    };
    wc.on('will-navigate', (e) => guard(e, e.url));
    wc.on('will-redirect', (e) => { if (e.isMainFrame) guard(e, e.url); });
    wc.on('will-prevent-unload', (e) => { if (this.agentLive.has(t.id)) e.preventDefault(); });
    wc.setWindowOpenHandler(({ url, disposition }) => {
      if (!webOrigin(url) && url !== 'about:blank') return { action: 'deny' };
      // Popups become tabs but keep their link to the page that opened them, so sign-in popups work.
      return { action: 'allow', createWindow: (options) => {
        const view = new WebContentsView({ ...options, webPreferences: { ...options.webPreferences, ...this.webPreferences(this.spaces.find((s) => s.id === t.spaceId)) } });
        const back = disposition === 'background-tab' || this.space.active !== t.id;
        const n = this.create({ url: webOrigin(url) ? url : t.url, spaceId: t.spaceId, owner: t.owner, task: t.task ?? null, background: true, after: t.pinned ? null : t.id });
        this.ensure(n, { webContents: view }); this.emit('opened', n, t);
        if (back) this.changed(); else this.activate(n.id);
        return view.webContents;
      } };
    });
    wc.on('close', () => this.close(t.id));
    wc.on('context-menu', (_e, p) => this.pageMenu(t, wc, p));
    wc.on('enter-html-full-screen', () => { this.full = t.id; this.layout(); });
    wc.on('leave-html-full-screen', () => { this.full = null; this.layout(); });
  }
  visit(url) {
    const i = this.history.findIndex((h) => h.url === url); const old = i >= 0 ? this.history.splice(i, 1)[0] : { url, title: '', n: 0 };
    old.n++; old.t = Date.now(); this.history.unshift(old); this.history.length = Math.min(this.history.length, MAX_HISTORY); this.historyDirty = true;
  }
  /**
   * Deletes from the history and from the closed tabs, so a page that was deleted does not live on in the other list. Written to disk at once.
   * `what`: { urls } or { day } or { range: 'hour' | 'today' | 'all' }.
   */
  forget(what) {
    const hit = chosen(what), gone = new Set(), before = this.history.length;
    this.history = this.history.filter((h) => !hit(h) || !gone.add(h.url)); this.archive = this.archive.filter((a) => !hit(a) && !gone.has(a.url));
    this.historyDirty = true; this.historyRev++;
    if (what.range === 'all') try { const dir = path.dirname(this.historyFile); for (const f of fs.readdirSync(dir)) if (/^history\.json\..+/.test(f)) fs.rmSync(path.join(dir, f)); } catch {} // damaged copies kept by readJson
    this.changed({ save: false }); this.trySave(); return before - this.history.length;
  }
  activate(tid) {
    const t = this.tabs.get(tid); if (!t) return;
    this.spaceId = t.spaceId; this.space.active = tid; t.last = Date.now(); this.ui.view = 'page';
    for (const i of this.splitOf(tid)?.ids ?? [tid]) this.ensure(this.tabs.get(i));
    this.layout(); this.focusPage(); this.emit('shown', t);
  }
  focusPage() { if (this.overlayView.getVisible()) return; const wc = this.active?.view?.webContents; if (wc && this.ui.view === 'page') wc.focus(); else this.shellView.webContents.focus(); }
  unload(t) { const v = t.view; if (!v) return; this.emit('detached', t, v.webContents); t.view = null; t.loading = false; t.error = null; this.agentLive.delete(t.id); if (this.full === t.id) this.full = null; if (!this.win.isDestroyed()) this.win.contentView.removeChildView(v); if (!v.webContents.isDestroyed()) v.webContents.close({ waitForBeforeUnload: false }); }
  drop(t) {
    this.unload(t);
    this.splits = this.splits.filter((s) => !s.ids.includes(t.id));
    this.tabs.delete(t.id); this.emit('dropped', t);
    if (!t.owner) { this.archive = [{ url: t.url, title: t.title, favicon: t.favicon, t: Date.now(), spaceId: t.spaceId }, ...this.archive.filter((a) => a.url !== t.url)].slice(0, 200); this.historyRev++; }
  }
  close(tid) {
    const t = this.tabs.get(tid); if (!t) return;
    const space = this.spaces.find((s) => s.id === t.spaceId), wasActive = space.active === tid;
    const mate = this.splitOf(tid)?.ids.find((i) => i !== tid);
    const list = this.inSpace(t.spaceId), i = list.indexOf(t);
    if (t.pinned) { this.unload(t); t.url = t.home; this.splits = this.splits.filter((s) => !s.ids.includes(tid)); } else this.drop(t);
    if (wasActive) {
      const rest = list.filter((x) => x !== t && x.view);
      space.active = mate ?? (list.slice(i + 1).find((x) => x.view) ?? rest.at(-1))?.id ?? null;
      if (space.id === this.spaceId && space.active) this.ensure(this.tabs.get(space.active));
    }
    this.layout(); if (wasActive) this.focusPage();
  }
  /** The tab closed last, or the one with this address. */
  reopen({ url = null, background = false } = {}) {
    const i = url ? this.archive.findIndex((a) => a.url === url) : 0, [a] = i < 0 ? [] : this.archive.splice(i, 1); if (!a) return; this.historyRev++;
    const t = this.create({ url: a.url, spaceId: this.spaces.some((s) => s.id === a.spaceId) ? a.spaceId : this.spaceId, background }); if (background) this.ensure(t);
  }
  clearToday() { for (const t of this.inSpace()) if (!t.pinned && t.id !== this.space.active && !this.splitOf(this.space.active)?.ids.includes(t.id)) this.drop(t); this.layout(); }
  archiveOld() {
    const h = this.settings.archiveHours; if (!h) return;
    const shown = new Set(this.spaces.map((s) => s.active));
    for (const t of [...this.tabs.values()]) if (!t.pinned && !shown.has(t.id) && !this.agentLive.has(t.id) && !t.audible && Date.now() - t.last > h * HOUR) this.drop(t);
    this.changed();
  }
  move(tid, { pinned, before = null, folder }) {
    const t = this.tabs.get(tid); if (!t) return;
    if (pinned !== t.pinned) { t.pinned = pinned; t.home = pinned ? t.url : null; }
    t.folder = !pinned ? '' : folder ?? (before ? this.tabs.get(before)?.folder ?? '' : ''); // dropped next to a tab in a folder: joins it
    const list = [...this.tabs.entries()].filter(([k]) => k !== tid);
    const at = before ? list.findIndex(([k]) => k === before) : -1;
    list.splice(at < 0 ? list.length : at, 0, [tid, t]);
    this.tabs = new Map(list); this.changed();
  }
  // ---- folders of pinned tabs. A folder is only a name on its tabs, so an empty one disappears.
  folders(sid = this.spaceId) { return [...new Set(this.inSpace(sid).filter((t) => t.pinned && t.folder).map((t) => t.folder))]; }
  setFolder(tid, name) { const t = this.tabs.get(tid); if (!t) return; if (!t.pinned) { t.pinned = true; t.home = t.url; } t.folder = String(name ?? '').trim().slice(0, 80); if (t.folder) this.ui.folders = { ...this.ui.folders, [`${t.spaceId}/${t.folder}`]: true }; this.changed(); }
  renameFolder(sid, from, to) { for (const t of this.inSpace(sid)) if (t.folder === from) t.folder = String(to).trim().slice(0, 80); else if (to && t.folder?.startsWith(`${from} / `)) t.folder = `${to}${t.folder.slice(from.length)}`.slice(0, 80); const f = { ...this.ui.folders }; f[`${sid}/${to}`] = f[`${sid}/${from}`]; delete f[`${sid}/${from}`]; this.ui.folders = f; this.changed(); }
  toggleFolder(sid, name) { const k = `${sid}/${name}`; this.ui.folders = { ...this.ui.folders, [k]: !this.ui.folders?.[k] }; this.changed(); }
  folderMenu(name) {
    const sid = this.spaceId, mine = () => this.inSpace(sid).filter((t) => t.pinned && t.folder === name);
    this.pop(Menu.buildFromTemplate([{ label: 'Rename Folder…', click: () => this.emit('folder', { folder: name }) }, { label: 'Open All', click: () => mine().forEach((t) => this.ensure(t)) }, { type: 'separator' }, { label: 'Remove Folder, Keep Tabs', click: () => this.renameFolder(sid, name, '') }]));
  }

  /** Adds spaces and tabs from another browser. A space keeps the key it came from, so a second import adds only what is new. */
  importSpaces(list, { pinned = true, open = true } = {}) {
    let tabs = 0, spaces = 0, skipped = 0;
    for (const x of list) {
      const want = x.tabs.filter((t) => (t.pinned ? pinned : open)); let s = this.spaces.find((y) => y.from === x.key);
      if (!want.length && !(s === undefined && x.key.startsWith('arc:'))) continue;
      if (!s) { s = { id: id('space_'), name: x.name, color: DOT[this.spaces.length % DOT.length], own: !!x.part, ...(x.part ? { part: x.part } : {}), from: x.key, active: null }; this.spaces.push(s); spaces++; }
      const have = new Set(this.inSpace(s.id).flatMap((t) => [t.url, t.home]).filter(Boolean));
      for (const t of want) {
        if (have.has(t.url)) { skipped++; continue; } have.add(t.url); tabs++;
        const n = { id: id('tab_'), spaceId: s.id, url: t.url, title: t.title, favicon: null, pinned: t.pinned, home: t.pinned ? t.url : null, folder: t.pinned ? t.folder : '', owner: null, last: Date.now(), view: null }; this.tabs.set(n.id, n);
      }
    }
    this.changed(); return { tabs, spaces, skipped };
  }
  importHistory(list) {
    const have = new Map(this.history.map((h) => [h.url, h])); let added = 0;
    for (const h of list) { const old = have.get(h.url); if (old) { old.n = Math.max(old.n, h.n); old.t = Math.max(old.t ?? 0, h.t); old.title ||= h.title; } else { const n = { url: h.url, title: h.title, n: h.n, t: h.t }; have.set(h.url, n); added++; } }
    this.history = [...have.values()].sort((a, b) => (b.t ?? 0) - (a.t ?? 0)).slice(0, MAX_HISTORY); this.historyDirty = true; this.historyRev++; this.changed(); return { added, skipped: list.length - added };
  }
  go(url, tid = this.space.active) {
    const t = this.tabs.get(tid);
    if (!t) return this.create({ url });
    t.url = url; t.error = null;
    if (t.view) t.view.webContents.loadURL(url).catch(() => {}); else this.ensure(t);
    this.layout(); this.focusPage(); return t;
  }
  nav(action, tid = this.space.active) {
    const t = this.tabs.get(tid), wc = t?.view?.webContents; if (!wc) return;
    if (action === 'back') wc.navigationHistory.goBack(); if (action === 'forward') wc.navigationHistory.goForward();
    if (action === 'reload') { if (t.error) { t.error = null; wc.loadURL(t.url).catch(() => {}); this.layout(); } else wc.reload(); } if (action === 'stop') wc.stop();
  }

  /** Is this tab on screen in this window right now? */
  shown(t) { return this.ui.view === 'page' && t.spaceId === this.spaceId && (this.splitOf(this.space.active)?.ids ?? [this.space.active]).includes(t.id); }

  // ---- split view
  splitOf(tid) { return this.splits.find((s) => s.ids.includes(tid)) ?? null; }
  split(a, b) {
    if (a === b || !this.tabs.has(a) || !this.tabs.has(b)) return;
    this.splits = this.splits.filter((s) => !s.ids.includes(a) && !s.ids.includes(b));
    this.tabs.get(b).spaceId = this.tabs.get(a).spaceId;
    this.splits.push({ ids: [a, b], ratio: 0.5 }); this.activate(b);
  }
  unsplit(tid = this.space.active) { this.splits = this.splits.filter((s) => !s.ids.includes(tid)); this.layout(); }
  setRatio(r) { const s = this.splitOf(this.space.active); if (s) { s.ratio = Math.min(0.8, Math.max(0.2, r)); this.layout(); } }

  // ---- layout. Children from back to front: agents' background pages, the shell, visible pages, the overlay.
  rects() {
    const [w, h] = this.win.getContentSize();
    const left = this.ui.hidden ? GAP : this.ui.sidebar, right = this.ui.panel ? PANEL : GAP;
    const box = { x: left, y: GAP + this.strips * STRIP, width: Math.max(200, w - left - right), height: Math.max(100, h - GAP * 2 - this.strips * STRIP) };
    const s = this.splitOf(this.space.active);
    if (!s) return { box, panes: { [this.space.active]: box } };
    const a = Math.round((box.width - GAP) * s.ratio);
    return { box, panes: { [s.ids[0]]: { ...box, width: a }, [s.ids[1]]: { ...box, x: box.x + a + GAP, width: box.width - a - GAP } } };
  }
  layout() {
    if (this.win.isDestroyed()) return;
    const [w, h] = this.win.getContentSize(), { box, panes } = this.rects(), root = this.win.contentView;
    const all = { x: 0, y: 0, width: w, height: h };
    this.shellView.setBounds(all); this.overlayView.setBounds(all);
    for (const t of this.tabs.values()) {
      if (!t.view) continue;
      const shown = (this.full ? this.full === t.id : !!panes[t.id]) && this.ui.view === 'page' && !t.error, behind = !shown && this.agentLive.has(t.id);
      const mode = shown ? 'front' : behind ? 'back' : 'none';
      if (mode !== 'none') t.view.setBounds(this.full === t.id ? all : panes[t.id] ?? box);
      t.view.setBorderRadius(this.full === t.id ? 0 : 10);
      if (t.view.mode !== mode) {
        t.view.mode = mode;
        if (mode === 'none') { t.view.setVisible(false); root.removeChildView(t.view); }
        else { if (mode === 'back') root.addChildView(t.view, 0); else root.addChildView(t.view); t.view.setVisible(true); }
      }
    }
    if (this.overlayView.getVisible()) root.addChildView(this.overlayView); else this.peek?.raise(root);
    this.changed();
  }

  // ---- menus
  pop(menu) { this.menuOpen++; menu.popup({ window: this.win, callback: () => { this.menuOpen = Math.max(0, this.menuOpen - 1); } }); }
  pageMenu(t, wc, p) {
    const items = [];
    if (webOrigin(p.linkURL)) items.push({ label: 'Open Link in New Tab', click: () => this.create({ url: p.linkURL, background: true, after: t.pinned ? null : t.id }) },
      { label: 'Open Link in Split View', click: () => { const n = this.create({ url: p.linkURL, background: true, after: t.pinned ? null : t.id }); this.split(t.id, n.id); } },
      { label: 'Copy Link', click: () => clipboard.writeText(p.linkURL) }, { type: 'separator' });
    if (p.mediaType === 'image') items.push({ label: 'Copy Image', click: () => wc.copyImageAt(p.x, p.y) }, { label: 'Save Image', click: () => wc.downloadURL(p.srcURL) }, { type: 'separator' });
    if (p.isEditable) items.push(...(p.dictionarySuggestions ?? []).slice(0, 4).map((s) => ({ label: s, click: () => wc.replaceMisspelling(s) })), { role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
    else if (p.selectionText) items.push({ role: 'copy' }, { label: `Search for “${p.selectionText.trim().slice(0, 24)}”`, click: () => this.create({ url: this.searchUrl(p.selectionText.trim()) }) });
    else if (!p.linkURL) items.push({ label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => this.nav('back', t.id) }, { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => this.nav('forward', t.id) }, { label: 'Reload', click: () => this.nav('reload', t.id) }, { type: 'separator' }, { label: 'Copy Page Address', click: () => clipboard.writeText(t.url) });
    const more = this.extra?.(wc, p) ?? []; if (more.length) items.push({ type: 'separator' }, ...more);
    items.push({ type: 'separator' }, { label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) });
    this.pop(Menu.buildFromTemplate(items));
  }
  tabMenu(tid) {
    const t = this.tabs.get(tid); if (!t) return; const s = this.splitOf(tid), a = this.active;
    this.pop(Menu.buildFromTemplate([
      { label: t.pinned ? 'Unpin' : 'Pin', click: () => this.move(tid, { pinned: !t.pinned }) },
      ...(t.pinned ? [{ label: 'Set Current Page as Pinned Page', enabled: t.url !== t.home, click: () => { t.home = t.url; this.changed(); } }] : []),
      s ? { label: 'Leave Split View', click: () => this.unsplit(tid) } : { label: 'Open in Split View', enabled: !!a && a.id !== tid, click: () => this.split(a.id, tid) },
      { label: 'Move to Folder', submenu: [{ label: 'New Folder…', click: () => this.emit('folder', { tab: tid }) }, ...(t.folder ? [{ label: 'No Folder', click: () => this.setFolder(tid, '') }] : []), ...this.folders(t.spaceId).filter((f) => f !== t.folder).map((f) => ({ label: f, click: () => this.setFolder(tid, f) }))] },
      { label: 'Duplicate', click: () => this.create({ url: t.url, after: tid }) },
      { label: 'Copy Address', click: () => clipboard.writeText(t.url) },
      { label: t.muted ? 'Unmute' : 'Mute', enabled: !!t.view, click: () => { t.muted = !t.muted; t.view?.webContents.setAudioMuted(t.muted); this.changed(); } },
      { label: 'Move to Space', enabled: this.spaces.length > 1, submenu: this.spaces.filter((x) => x.id !== t.spaceId).map((x) => ({ label: x.name, click: () => { const act = this.space.active === tid; this.splits = this.splits.filter((q) => !q.ids.includes(tid)); if (act) this.space.active = null; if (t.view && x.own !== this.space.own) this.unload(t); t.spaceId = x.id; this.layout(); } })) },
      { type: 'separator' },
      { label: t.pinned ? 'Remove Pinned Tab' : 'Close', click: () => { t.pinned = false; this.close(tid); } },
    ]));
  }

  // ---- typed input
  searchUrl(q) { return (SEARCH[this.settings.search] ?? SEARCH.google)[1] + encodeURIComponent(q); }
  parse(text) {
    const s = text.trim();
    if (/^https?:\/\/\S+$/i.test(s)) return webOrigin(s) ? s : null;
    if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[\da-f:]+\])(:\d+)?(\/\S*)?$/i.test(s)) return `http://${s}`;
    if (/^[^\s/?#@]+\.[a-z\u00a1-\uffff]{2,}(:\d+)?([/?#]\S*)?$/i.test(s)) return webOrigin(`https://${s}`) ? `https://${s}` : null;
    return null;
  }
}

/** What the agent tools may do to pages. Every method takes a tab the tool layer already checked. */
export class Driver {
  constructor(browser, redactor) {
    this.b = browser; this.redactor = redactor; this.pending = new Map(); this.opened = new Map(); this.filled = new Set(); this.n = 0; // filled: frames that got something from the vault
    browser.on('opened', (n, from) => this.opened.set(from.id, n.id));
  }
  onResult(event, { id: opId, value, error }) {
    const p = this.pending.get(opId);
    if (!p || p.wc !== event.sender || event.senderFrame?.frameTreeNodeId !== p.frame.frameTreeNodeId) return;
    this.pending.delete(opId); clearTimeout(p.timer);
    if (error) p.reject(new AgentError(...({ wrong_site: ['wrong_site', 'The page changed to another site. Nothing was filled.'], insecure_form: ['insecure_page', 'That form would send the data without encryption. Nothing was filled.'] }[error] ?? ['page', error])));
    else p.resolve(value);
  }
  op(tid, op, args, signal, ms = 12_000, frame = null) {
    const wc = this.wc(tid), opId = ++this.n; frame ??= wc.mainFrame;
    if (signal?.aborted) throw new AgentError('stopped', 'Stopped.');
    return new Promise((resolve, reject) => {
      const end = (e) => { this.pending.delete(opId); clearTimeout(timer); reject(e); };
      const timer = setTimeout(() => end(new AgentError('page_busy', 'The page did not answer. It may be loading or showing a message box.')), ms);
      this.pending.set(opId, { wc, frame, resolve, reject, timer });
      signal?.addEventListener('abort', () => end(new AgentError('stopped', 'Stopped.')), { once: true });
      try { frame.send('page-op', { id: opId, op, args }); } catch { end(new AgentError('page', 'That part of the page is gone. Read the page again.')); }
    });
  }
  info(t) { return { id: t.id, owner: t.owner, task: t.task ?? null, title: t.title, url: t.url, pinned: t.pinned, space: this.b.spaces.find((s) => s.id === t.spaceId)?.name, active: this.b.space.active === t.id }; }
  tab(tid) { const t = this.b.tabs.get(tid); return t ? this.info(t) : null; }
  tabs() { return [...this.b.tabs.values()].map((t) => this.info(t)); }
  /** Keeps a background page drawing for a while so it can be clicked and captured without showing it. */
  live(tid) {
    const b = this.b, t = b.tabs.get(tid); if (!t) throw new AgentError('no_tab', 'That tab was closed.');
    clearTimeout(b.agentLive.get(tid)); const fresh = !b.agentLive.has(tid) || !t.view; b.ensure(t);
    b.agentLive.set(tid, setTimeout(() => { b.agentLive.delete(tid); b.layout(); }, 60_000)); if (fresh) b.layout();
    return t;
  }
  wc(tid) { return this.live(tid).view.webContents; }
  /** Every live frame in the tab with its real origin, top first. */
  frames(tid) { const top = this.b.tabs.get(tid)?.view?.webContents.mainFrame; return top ? top.framesInSubtree.filter((f) => !f.detached && !f.isDestroyed?.()).map((f) => ({ frame: f, top: f === top, origin: webOrigin(f.origin) })) : []; }
  /** Frames a login for `origin` may be filled into: exactly that origin, and only inside a page of the same site. */
  loginFrames(tid, origin) { const top = this.origin(tid); return this.frames(tid).filter((f) => f.origin === origin && (f.top || (top && sameSite(top, origin)))); }
  /** Origins whose saved logins fit this tab. */
  loginOrigins(tid) { const top = this.origin(tid); return [...new Set([top, ...this.frames(tid).map((f) => f.origin).filter((o) => o && top && sameSite(top, o))])].filter(Boolean); }
  origin(tid) { const wc = this.b.tabs.get(tid)?.view?.webContents; return webOrigin(wc?.getURL() ?? this.b.tabs.get(tid)?.url); }
  async settle(tid, signal, max = 20_000) {
    await sleep(250, signal);
    for (const end = Date.now() + max; Date.now() < end;) { const t = this.b.tabs.get(tid); if (!t?.view || t.error || !(t.view.webContents.isLoadingMainFrame() || t.view.webContents.isWaitingForResponse())) break; await sleep(100, signal); }
    const t = this.b.tabs.get(tid); if (!t) throw new AgentError('no_tab', 'That tab was closed.');
    if (t.error) throw new AgentError('load_failed', `The page did not load: ${t.error.desc || t.error.code}.`);
    return t;
  }
  async open(url, agent, signal, onTab) {
    const t = this.b.create({ url, owner: agent.id, task: agent.taskId ?? null, background: !!this.b.active || this.b.ui.view !== 'page' });
    onTab(t.id); this.live(t.id);
    return this.info(await this.settle(t.id, signal));
  }
  close(tid) { this.b.close(tid); }
  activate(tid) { this.b.activate(tid); }
  async navigate(tid, { url, action }, signal) {
    const wc = this.wc(tid);
    if (url) { this.b.tabs.get(tid).error = null; wc.loadURL(url).catch(() => {}); } else this.b.nav(action, tid);
    return this.info(await this.settle(tid, signal));
  }
  read(tid, signal) { return this.settled(tid, signal).then(() => this.op(tid, 'read', {}, signal)); }
  settled(tid, signal) { this.live(tid); return this.b.tabs.get(tid).view.webContents.isLoadingMainFrame() ? this.settle(tid, signal, 10_000) : Promise.resolve(); }
  async after(tid, signal, said) {
    const t = await this.settle(tid, signal, 10_000); const n = this.opened.get(tid); this.opened.delete(tid);
    return `${said} The page is now "${t.title}" at ${t.url}.${n && this.b.tabs.has(n) ? ` It opened a new tab: ${n}.` : ''}`;
  }
  async click(tid, ref, signal) {
    this.opened.delete(tid);
    const at = await this.op(tid, 'locate', { ref }, signal); const wc = this.wc(tid), z = wc.getZoomFactor();
    if (at.file) throw new AgentError('needs_user', 'Choosing files needs the user. Ask them to do it.');
    if (signal.aborted) throw new AgentError('stopped', 'Stopped.');
    if (at.ok) {
      const p = { x: Math.round(at.x * z), y: Math.round(at.y * z) };
      wc.sendInputEvent({ type: 'mouseMove', ...p }); wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...p }); wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...p });
    } else await this.op(tid, 'clickNode', { ref }, signal);
    return this.after(tid, signal, `Clicked "${at.label}".`);
  }
  async type(tid, ref, { text, append, submit }, signal) {
    await this.op(tid, 'type', { ref, text, append }, signal);
    if (!submit) return 'Typed.';
    this.press(tid, 'Enter'); return this.after(tid, signal, 'Typed and pressed Enter.');
  }
  select(tid, ref, option, signal) { return this.op(tid, 'select', { ref, option }, signal).then((o) => `Chose "${o}".`); }
  press(tid, key) {
    const wc = this.wc(tid), keyCode = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' }[key] ?? key;
    wc.sendInputEvent({ type: 'keyDown', keyCode }); if (key === 'Enter' || key === 'Space') wc.sendInputEvent({ type: 'char', keyCode: key === 'Enter' ? '\u000d' : ' ' }); wc.sendInputEvent({ type: 'keyUp', keyCode });
  }
  key(tid, key, signal) { this.press(tid, key); return this.after(tid, signal, `Pressed ${key}.`); }
  scroll(tid, direction, signal) { return this.op(tid, 'scroll', { direction }, signal).then((s) => `Scrolled to ${s.at} of ${Math.max(0, s.of)}.`); }
  async waitFor(tid, text, ms, signal) {
    for (const end = Date.now() + ms; ;) {
      const ok = await this.op(tid, 'hasText', { text }, signal).catch((e) => { if (e.code !== 'page_busy') throw e; return false; });
      if (ok) return 'It is on the page.'; if (Date.now() > end) throw new AgentError('not_found', 'It did not appear in time.');
      await sleep(250, signal);
    }
  }
  /**
   * Frames a card may go into on this page: the page's own, and those of known payment companies. Every frame in between must belong to the
   * page's site or to a payment company too. Otherwise an ad could bring its own card form.
   */
  cardFrames(tid) {
    const top = this.origin(tid), fine = (f) => { for (let p = f.parent; p; p = p.parent) { const o = webOrigin(p.origin); if (o !== top && !providerOf(o) && !(o && sameSite(o, top))) return false; } return true; };
    return this.frames(tid).filter((f) => f.origin === top || (providerOf(f.origin) && fine(f.frame))).map((f) => ({ ...f, name: f.origin === top ? null : providerOf(f.origin) }));
  }
  /** Where are there card fields right now? Asked before the person is, so the question can name the payment company. */
  async cardSpots(tid, signal) {
    this.wc(tid); const mine = this.cardFrames(tid), has = (f) => this.op(tid, 'cardFields', {}, signal, 3000, f.frame).catch(() => 0), n = await Promise.all(mine.map(has));
    const names = [...new Set(mine.filter((f, i) => f.name && n[i]).map((f) => f.name))], page = mine.some((f, i) => !f.name && n[i]);
    const other = names.length || page ? false : (await Promise.all(this.frames(tid).filter((f) => !mine.some((m) => m.frame === f.frame)).slice(0, 20).map(has))).some(Boolean);
    return { page, names, other };
  }
  async fill(tid, kind, origin, data, signal, via = []) {
    this.wc(tid); if (kind === 'card') return this.fillCard(tid, origin, data, signal, via);
    const at = this.loginFrames(tid, origin);
    if (!at.length) throw new AgentError('wrong_site', 'The page changed to another site. Nothing was filled.');
    const done = [];
    for (const { frame } of at) { if (webOrigin(frame.origin) !== origin) continue; this.filled.add(frame.frameTreeNodeId); done.push(...await this.op(tid, 'fill', { kind, origin, data }, signal, 12_000, frame)); if (done.length) break; }
    return done;
  }
  /** Card forms are often split into one frame per field, so every frame gets a turn. `via`: the payment companies the person agreed to. */
  async fillCard(tid, origin, data, signal, via) {
    if (this.origin(tid) !== origin) throw new AgentError('wrong_site', 'The page changed to another site. Nothing was filled.');
    const done = new Set();
    // Twice: some forms show the expiry, code or postcode only once a card number is in.
    for (let round = 0; round < 2; round++) { if (round) { if (!via.length || !done.size) break; await sleep(350, signal); }
    for (const f of this.cardFrames(tid)) {
      if (f.name && !via.includes(f.name)) continue; if (this.origin(tid) !== origin) break;
      const at = webOrigin(f.frame.origin); if (at !== f.origin || (f.name && providerOf(at) !== f.name)) continue; // checked again right before sending
      this.filled.add(f.frame.frameTreeNodeId); const got = await this.op(tid, 'fill', { kind: 'card', origin: at, data, provider: !!f.name, skip: [...done] }, signal, 12_000, f.frame).catch((e) => { if (f.top) throw e; return []; }); for (const x of got) done.add(x);
    } }
    return [...done];
  }
  /** Is there a sign-in form on show, in the page or a frame of the same origin? Used to tell a failed sign-in from a good one. */
  async loginState(tid, origin) { const all = await Promise.all(this.loginFrames(tid, origin).map(({ frame }) => this.op(tid, 'loginState', {}, null, 3000, frame).catch(() => null))); return all.find((s) => s?.password) ?? { password: false }; }
  async screenshot(tid, signal) {
    await this.settled(tid, signal);
    // Every frame hides its own secret fields. A frame that does not answer could be showing something we filled, so then there is no picture.
    const frames = this.frames(tid), mask = (on, sig) => Promise.all(frames.map(({ frame, top, origin }) => this.op(tid, 'mask', { on, cover: !top && !!providerOf(origin) }, sig, top ? 12_000 : 2500, frame).catch((e) => { if (top || !on || this.filled.has(frame.frameTreeNodeId)) throw e; return ''; })));
    const text = (await mask(true, signal)).join('\n');
    try {
      if (this.redactor.found(text)) throw new AgentError('secret_on_page', 'The page is showing a saved secret, so no picture was taken. Use read_page.');
      let img = await this.wc(tid).capturePage(undefined, { stayHidden: true });
      if (img.isEmpty()) throw new AgentError('page_busy', 'The page has not been drawn yet. Try again.');
      if (img.getSize().width > 1280) img = img.resize({ width: 1280, quality: 'good' });
      return { image: img.toJPEG(80).toString('base64'), mimeType: 'image/jpeg' };
    } finally { mask(false).catch(() => {}); }
  }
}
