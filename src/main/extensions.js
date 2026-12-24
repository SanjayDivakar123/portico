import { ElectronChromeExtensions } from 'electron-chrome-extensions';
import fs from 'node:fs'; import path from 'node:path'; import { EventEmitter } from 'node:events';
import { readJson, writeJson, webOrigin } from '../core/util.js'; import { openCrx, unzip, isExtensionId } from '../core/crx.js'; import { describe, iconOf, canRead, readManifest } from '../core/extinfo.js';

const STORE = 'https://clients2.google.com/service/update2/crx', MAX = 150e6;

/**
 * Chrome extensions. They run in the sessions that web pages use, never in the browser's own one, so they cannot reach the vault, prompts or
 * settings. Only the person can add, change or remove one: agents have no tool for it, and no access to extension pages.
 */
export class Extensions extends EventEmitter {
  constructor({ dir, browser, win, fetch, chrome = process.versions.chrome }) {
    super(); Object.assign(this, { dir, browser, win, fetch, chrome, file: path.join(dir, 'extensions.json'), hosts: new Map(), waiting: null, icons: new Map() });
    this.items = readJson(this.file, []).filter((x) => x?.id && x.path); fs.rmSync(path.join(dir, 'extensions/new'), { recursive: true, force: true });
    browser.on('attached', (_t, wc) => this.#track(wc)); browser.on('detached', (_t, wc) => { const h = this.hosts.get(wc.session); if (h) { h.leaving = wc; try { h.ece.removeTab(wc); } catch {} h.leaving = null; } });
    browser.on('shown', (t) => { const wc = t.view?.webContents, h = wc && this.hosts.get(wc.session); if (h?.ece.ctx.store.tabs.has(wc)) this.#quiet(h, () => h.ece.selectTab(wc)); });
  }
  #save() { writeJson(this.file, this.items); this.emit('change'); }
  get(id) { return this.items.find((x) => x.id === id) ?? null; }

  // The library calls the first tab it sees active and asks for it to be shown. Only an extension may ask that, not a tab opened in the background.
  #quiet(h, f) { h.quiet = true; try { f(); } finally { h.quiet = false; } }
  #track(wc) { const h = this.hosts.get(wc.session); if (h && !h.ece.ctx.store.tabs.has(wc)) this.#quiet(h, () => h.ece.addTab(wc, this.win)); }

  // ---- one library instance per web session
  host(ses) { return this.hosts.get(ses); }
  attach(ses) {
    if (this.hosts.has(ses)) return this.hosts.get(ses).ready; const { browser, win } = this;
    const ofWc = (wc) => [...browser.tabs.values()].find((t) => t.view?.webContents === wc), h = { ses, leaving: null };
    const ece = h.ece = new ElectronChromeExtensions({ session: ses,
      createTab: async (d) => [await this.openTab(ses, d.url, d.active === false), win],
      createWindow: async (d) => { await this.openTab(ses, [d.url].flat()[0], d.focused === false); return win; },
      selectTab: (wc) => { const t = ofWc(wc); if (t && browser.space.active !== t.id && !h.quiet) browser.activate(t.id); }, removeTab: (wc) => { const t = ofWc(wc); if (t && wc !== h.leaving) setImmediate(() => browser.close(t.id)); }, removeWindow: () => {},
      requestPermissions: (ext, p) => new Promise((ok) => this.emit('ask', { id: ext.id, name: this.get(ext.id)?.name ?? ext.name, icon: this.get(ext.id)?.icon ?? null, permissions: p.permissions ?? [], origins: p.origins ?? [] }, ok)) });
    for (const type of ['frame', 'service-worker']) ses.registerPreloadScript({ id: `portico-ext-${type}`, type, filePath: path.join(import.meta.dirname, '../preload/extension.cjs') });
    ece.on('browser-action-popup-created', (p) => fit(p));
    // The library trusts whatever id a message carries. Check that it comes from that extension's own page or worker.
    const router = ece.ctx.router, pass = router.onExtensionMessage.bind(router), listen = router.addListener.bind(router);
    router.onExtensionMessage = async (e, id, name, ...a) => {
      const from = e.type === 'service-worker' ? e.serviceWorker?.scope : e.senderFrame?.url; if (!isExtensionId(id ?? '') || !from?.startsWith(`chrome-extension://${id}/`) || !this.get(id)?.enabled) throw new Error('Not allowed.');
      const m = ses.extensions.getExtension(id)?.manifest ?? {}, may = (u) => canRead({ host_permissions: m.host_permissions, permissions: m.permissions }, u);
      if (/^runtime\..*Native/.test(name)) { if (name === 'runtime.connectNative') { (e.type === 'service-worker' ? e.serviceWorker : e.sender).send(`crx-native-msg-${a[0]}-disconnect`); return; } throw new Error('Portico does not let extensions talk to other apps.'); }
      if (/^cookies\.(get|set|remove)$/.test(name) && !may(a[0]?.url)) throw new Error('No host permission for this cookie.');
      const r = await pass(e, id, name, ...a); if (name === 'cookies.getAll' && Array.isArray(r)) return r.filter((c) => may(`https://${String(c.domain).replace(/^\./, '')}/`)); return r;
    };
    router.addListener = (l, id, name) => { if (name === 'cookies.onChanged' && !canRead(ses.extensions.getExtension(id)?.manifest ?? {}, 'https://any.example/')) return; return listen(l, id, name); };
    ece.api.browserAction.observers.add({ isDestroyed: () => false, send: () => { this.icons.clear(); this.emit('change'); } });
    ses.extensions.on('extension-unloaded', () => this.emit('change')); this.hosts.set(ses, h);
    h.ready = Promise.all(this.items.filter((x) => x.enabled).map((x) => this.#load(h, x))); return h.ready;
  }
  async #load(h, x) { try { await h.ses.extensions.loadExtension(x.path, { allowFileAccess: false }); delete x.error; } catch (e) { x.error = String(e.message).slice(0, 300); } this.emit('change'); }
  /** Tabs an extension opens: web pages, or its own pages. Nothing else. */
  async openTab(ses, url, background) {
    const mine = /^chrome-extension:\/\/([a-p]{32})\//.exec(url ?? ''), ok = webOrigin(url) || (mine && this.get(mine[1])?.enabled); if (!ok) throw new Error('That address cannot be opened.');
    const spaceId = this.browser.session(this.browser.space) === ses ? this.browser.spaceId : this.browser.spaces.find((s) => this.browser.session(s) === ses)?.id; const t = this.browser.create({ url, spaceId, background: true }); this.browser.ensure(t); if (!background) this.browser.activate(t.id); return t.view.webContents;
  }

  // ---- adding. Nothing is loaded before the person has seen what it asks for.
  static idFrom(text) { return /(?:^|\/|\b)([a-p]{32})(?:$|[/?#\s])/.exec(String(text ?? '').trim())?.[1] ?? null; }
  #url(ids, mode) { const q = new URLSearchParams({ response: mode, prodversion: this.chrome, acceptformat: 'crx3' }); return `${STORE}?${q}${ids.map((x) => `&x=${encodeURIComponent(`id=${x}&uc`)}`).join('')}`; }
  async download(id) {
    const res = await this.fetch(this.#url([id], 'redirect'), { signal: AbortSignal.timeout(120_000) }); if (res.status === 204 || res.status === 404) throw new Error('The Chrome Web Store has no such extension, or it is not offered for this version of Chrome.'); if (!res.ok) throw new Error(`The Chrome Web Store answered ${res.status}.`);
    if (+(res.headers.get('content-length') ?? 0) > MAX) throw new Error('That extension is too large.'); const buf = Buffer.from(await res.arrayBuffer()); if (buf.length > MAX) throw new Error('That extension is too large.');
    const { zip, key } = openCrx(buf, id), dir = path.join(this.dir, 'extensions/new', `${id}-${Date.now()}`); fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); unzip(zip, dir);
    const m = readManifest(dir); m.key = key; delete m.update_url; fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m)); return dir; // the key keeps the extension's id the same
  }
  /** First half: fetch and describe. The browser shows `view()` and calls add() or drop(). */
  async prepare(text) { const id = Extensions.idFrom(text); if (!id) throw new Error('Paste the address of an extension in the Chrome Web Store.'); const dir = await this.download(id); this.drop(); this.waiting = { id, dir, source: 'store', ...describe(dir) }; this.emit('review'); return this.view(); }
  prepareFolder(dir) { this.drop(); this.waiting = { id: null, dir, source: 'folder', ...describe(dir) }; this.emit('review'); return this.view(); }
  view() { const w = this.waiting; return w && { id: w.id, name: w.name, about: w.about, version: w.version, can: w.can, lacks: w.lacks, reads: w.reads, source: w.source, icon: iconOf(w.dir, w.manifest), known: !!w.id && !!this.get(w.id), folder: w.source === 'folder' ? w.dir : null }; }
  drop() { const w = this.waiting; this.waiting = null; if (w?.source === 'store') fs.rmSync(w.dir, { recursive: true, force: true }); }
  async add() {
    const w = this.waiting; if (!w) throw new Error('Nothing to add.'); this.waiting = null; let { id, dir } = w;
    if (w.source === 'store') dir = this.#keep(id, w.version, dir); else { const h = [...this.hosts.values()][0]; id = (await h.ses.extensions.loadExtension(dir, { allowFileAccess: false })).id; }
    const old = this.get(id); if (old) this.#unload(id); this.items = this.items.filter((x) => x.id !== id);
    this.items.push({ id, path: dir, source: w.source, enabled: true, added: Date.now(), name: w.name, about: w.about, version: w.version, can: w.can, lacks: w.lacks, reads: w.reads, options: w.options, icon: iconOf(dir, w.manifest) });
    if (old && old.path !== dir && old.source === 'store') fs.rmSync(old.path, { recursive: true, force: true }); await this.#everywhere(id); this.#save(); const x = this.get(id); if (x.error) throw new Error(`${x.name} was added but does not start: ${x.error}`); return id;
  }
  #keep(id, version, from) { const to = path.join(this.dir, 'extensions', id, `${String(version).replace(/[^\w.]/g, '_')}-${Date.now()}`); fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 }); fs.renameSync(from, to); return to; }
  async #everywhere(id) { const x = this.get(id); for (const h of this.hosts.values()) if (!h.ses.extensions.getExtension(id)) await this.#load(h, x); }
  #unload(id) { for (const h of this.hosts.values()) { h.ece.api.browserAction.popup?.destroy(); if (h.ses.extensions.getExtension(id)) h.ses.extensions.removeExtension(id); } for (const t of [...this.browser.tabs.values()]) if (t.url.startsWith(`chrome-extension://${id}/`)) this.browser.close(t.id); }
  async enable(id, on) { const x = this.get(id); if (!x) return; x.enabled = !!on; if (on) await this.#everywhere(id); else this.#unload(id); this.#save(); }
  remove(id) { const x = this.get(id); if (!x) return; this.#unload(id); this.items = this.items.filter((y) => y !== x); if (x.source === 'store') fs.rmSync(path.join(this.dir, 'extensions', id), { recursive: true, force: true }); this.#save(); }
  options(id) { const x = this.get(id); if (x?.options && x.enabled) this.openTab(this.browser.session(this.browser.space), `chrome-extension://${id}/${String(x.options).replace(/^\//, '')}`, false).catch(() => {}); }

  /** New versions from the store. One that asks for more waits for the person. */
  async update() {
    const mine = this.items.filter((x) => x.source === 'store'); let done = 0; if (!mine.length) return { done, waiting: 0 };
    const res = await this.fetch(this.#url(mine.map((x) => x.id), 'updatecheck'), { signal: AbortSignal.timeout(30_000) }); if (!res.ok) throw new Error(`The Chrome Web Store answered ${res.status}.`); const xml = await res.text();
    for (const x of mine) {
      const v = new RegExp(`appid="${x.id}"[\\s\\S]*?<updatecheck[^>]*\\bversion="([\\d.]+)"`).exec(xml)?.[1]; if (!v || !later(v, x.version)) { delete x.next; continue; }
      const dir = await this.download(x.id), d = describe(dir), more = d.can.filter((c) => !x.can.includes(c)); if (more.length) { fs.rmSync(dir, { recursive: true, force: true }); x.next = { version: d.version, more }; continue; }
      const old = x.path; Object.assign(x, { path: this.#keep(x.id, d.version, dir), version: d.version, name: d.name, about: d.about, can: d.can, lacks: d.lacks, options: d.options, icon: iconOf(dir, d.manifest) ?? x.icon }); delete x.next; this.#unload(x.id); if (x.enabled) await this.#everywhere(x.id); fs.rmSync(old, { recursive: true, force: true }); done++;
    }
    this.#save(); return { done, waiting: mine.filter((x) => x.next).length };
  }
  schedule() { const go = () => this.update().catch(() => {}); setTimeout(go, 90_000).unref?.(); setInterval(go, 24 * 3600_000).unref?.(); }

  // ---- what the browser shows
  list() { return this.items.map(({ path: p, ...x }) => ({ ...x, folder: x.source === 'folder' ? p : null })); }
  /** Names of active extensions that can read pages of this site. Shown before something is filled in. */
  readers(url) { return this.items.filter((x) => x.enabled && x.reads).filter((x) => { try { return canRead(readManifest(x.path), url); } catch { return true; } }).map((x) => ({ id: x.id, name: x.name })); }
  toolbar() {
    const h = this.hosts.get(this.browser.session(this.browser.space)); if (!h) return []; const wc = this.browser.active?.view?.webContents, { actions } = h.ece.api.browserAction.getState();
    return actions.filter((a) => this.get(a.id)?.enabled).map((a) => { const t = (wc && a.tabs[wc.id]) || {}, x = this.get(a.id), key = `${a.id}|${wc?.id}`; if (!this.icons.has(key)) { this.icons.set(key, x.icon); this.#icon(h, a.id, wc?.id, key); } return { id: a.id, title: t.title || a.title || x.name, text: String(t.text ?? a.text ?? '').slice(0, 5), color: color(t.color ?? a.color), icon: this.icons.get(key) }; });
  }
  async #icon(h, id, tabId, key) { const r = h.ece.api.browserAction.handleCRXRequest({ url: `crx://extension-icon/${id}/32/2${tabId ? `?tabId=${tabId}` : ''}` }); if (r.status !== 200) return; const b = Buffer.from(await r.arrayBuffer()), u = `data:image/png;base64,${b.toString('base64')}`; if (b.length < 100_000 && this.icons.get(key) !== u) { this.icons.set(key, u); this.emit('change'); } }
  click(id, rect) { const wc = this.browser.active?.view?.webContents, h = wc && this.hosts.get(wc.session); if (!h) throw new Error('Open a page first.'); this.#track(wc); h.ece.api.browserAction.activateClick({ extensionId: id, tabId: wc.id, anchorRect: { x: Math.round(+rect?.x || 0), y: Math.round(+rect?.y || 0), width: Math.round(+rect?.width || 0), height: Math.round(+rect?.height || 0) }, alignment: 'right' }); }
  menuItems(wc, p) { try { return this.hosts.get(wc.session)?.ece.getContextMenuItems(wc, p) ?? []; } catch { return []; } }
}
/** Popups size themselves to their content. The library waits for an event that this Electron does not send, so measure instead. */
function fit(p) {
  const measure = `(()=>{const h=document.documentElement,b=document.body;if(!b)return null;const w=h.style.width,m=h.style.height;h.style.width='max-content';h.style.height='auto';const x=Math.ceil(Math.max(h.offsetWidth,b.offsetWidth));h.style.width=w;const y=Math.ceil(Math.max(h.offsetHeight,b.offsetHeight,Math.min(b.scrollHeight,600)));h.style.height=m;return{width:x,height:y}})()`;
  let last = ''; p.usingPreferredSize = true; const win = p.browserWindow; win.setBounds({ ...win.getBounds(), width: 400, height: 500 });
  const look = async () => {
    if (p.isDestroyed()) return clearInterval(timer); const s = await win.webContents.executeJavaScript(measure).catch(() => null); if (!s || p.isDestroyed()) return;
    const size = { width: s.width > 40 ? s.width : 320, height: s.height > 24 ? s.height : 60 }, key = JSON.stringify(size); if (key !== last) { last = key; p.setSize(size); p.updatePosition(); } if (p.hidden) p.show();
  };
  const timer = setInterval(look, 200); p.whenReady().then(() => { if (!p.isDestroyed()) { last = ''; look(); } });
}
const later = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 4; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return false; };
const color = (c) => (Array.isArray(c) ? `rgb(${c.slice(0, 3).map((n) => +n || 0).join(',')})` : /^(#[\da-f]{3,8}|[a-z]{3,20})$/i.test(c ?? '') ? c : null);
