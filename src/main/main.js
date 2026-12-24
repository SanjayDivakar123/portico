import { app, screen, BaseWindow, WebContentsView, session, ipcMain, protocol, net, Menu, dialog, clipboard, powerMonitor, shell as os, nativeTheme } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import nodeOs from 'node:os';
import { pathToFileURL } from 'node:url';
import { Vault, parseCsv } from '../core/vault.js';
import { AgentRegistry } from '../core/agents.js';
import { Audit } from '../core/audit.js';
import { Broker } from '../core/broker.js';
import { Redactor } from '../core/redact.js';
import { Tasks } from '../core/tasks.js';
import { Activity } from '../core/activity.js';
import { AgentServer } from '../core/server.js';
import { id, webOrigin, originIsSecure, readJson } from '../core/util.js';
import { Browser, Driver, SEARCH } from './browser.js';
import { Peek } from './peek.js';
import { Importer, PASSWORD_STEPS } from '../core/importers.js';
import { Bookmarks } from '../core/bookmarks.js';
import { page as historyPage, find as historyFind, chosen } from '../core/history.js';
import { Offers } from '../core/offers.js';
import { Leases } from '../core/leases.js';
import { Extensions } from './extensions.js';
import { Sync } from '../core/sync.js';
import { syncData } from './syncdata.js';
import { Updater } from '../core/update.js';
import { FEED, KEYS, BUNDLE_ID, TEAM } from '../core/release.js';
import CHANGES from '../core/changes.json' with { type: 'json' };

const ROOT = path.resolve(import.meta.dirname, '../..');
const UI = 'portico-ui://app/';

// A shipped copy must not be drivable from outside: these switches would bypass every permission.
if (app.isPackaged && ['remote-debugging-port', 'remote-debugging-pipe', 'inspect', 'inspect-brk', 'remote-allow-origins', 'load-extension', 'host-resolver-rules', 'host-rules', 'ignore-certificate-errors', 'ignore-certificate-errors-spki-list', 'disable-web-security'].some((s) => app.commandLine.hasSwitch(s))) {
  console.error('Debugging switches are not allowed.'); process.exit(1);
}
// The vault has its own passphrase, so the macOS keychain is never touched.
app.commandLine.appendSwitch('use-mock-keychain');
// Lets agents work in tabs while the window is covered by other apps.
app.commandLine.appendSwitch('disable-features', 'MacWebContentsOcclusion');
const profile = app.commandLine.getSwitchValue('profile-dir');
if (profile) app.setPath('userData', path.resolve(profile));
if (!app.requestSingleInstanceLock()) app.quit();
protocol.registerSchemesAsPrivileged([{ scheme: 'portico-ui', privileges: { standard: true, secure: true } }]);

// Without this, Electron shows a dialog that freezes the whole browser. Only where it went wrong is written down, never the message, which can quote data.
process.on('uncaughtException', (e) => {
  const at = String(e?.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 6).join('\n').replaceAll(nodeOs.homedir(), '~'); console.error(e);
  try { const f = path.join(app.getPath('userData'), 'errors.log'); if (fs.existsSync(f) && fs.statSync(f).size > 200_000) fs.rmSync(f); fs.appendFileSync(f, `${new Date().toISOString()} ${app.getVersion()} ${e?.name} ${e?.code ?? ''}\n${at}\n`, { mode: 0o600 }); } catch {}
});

let importer, imported = null, bookmarks, leases, updater, extensions, sync;
let win, shellView, overlayView, peekView, peek, browser, driver, vault, registry, audit, broker, tasks, activity, server, redactor;
let overlay = { mode: null }, pagePrompts = [], offers, find = null, remoteError = null, connectorPath, quitting = false;

// Links from other apps, for example: open -a Portico https://example.com
let ready = false; const waitingUrls = [];
const openUrl = (u) => { if (!webOrigin(u)) return; if (!ready) return void waitingUrls.push(u); browser.create({ url: u }); win.show(); };

const start = async () => {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.chmodSync(dir, 0o700);

  vault = new Vault(path.join(dir, 'vault.json'));
  registry = new AgentRegistry(path.join(dir, 'agents.json'));
  audit = new Audit(path.join(dir, 'vault-access.jsonl'));
  redactor = new Redactor();
  tasks = new Tasks(path.join(dir, 'tasks.json'));
  activity = new Activity(registry);
  broker = new Broker({ vault, registry, audit, redactor, tasks });

  bookmarks = new Bookmarks(path.join(dir, 'bookmarks.json'));
  // Tests point this at made-up profiles.
  importer = new Importer({ home: app.commandLine.getSwitchValue('import-home') || undefined, scratch: path.join(dir, 'import-tmp') }); fs.rmSync(path.join(dir, 'import-tmp'), { recursive: true, force: true });

  // ---- the browser's own pages, on a separate session that web pages never share
  const ui = session.fromPartition('portico-ui');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
  ui.protocol.handle('portico-ui', async (req) => {
    const name = new URL(req.url).pathname;
    const file = name === '/lib/preact.js' ? path.join(ROOT, 'node_modules/htm/preact/standalone.module.js') : path.join(ROOT, 'src/ui', path.basename(name));
    if (!types[path.extname(file)] || !fs.existsSync(file)) return new Response('', { status: 404 });
    return new Response(fs.readFileSync(file), { headers: { 'content-type': types[path.extname(file)], 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" } });
  });
  ui.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  const uiPrefs = { session: ui, preload: path.join(ROOT, 'src/preload/ui.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false };

  // Reopen where the window was, if that place is still on a screen.
  const old = readJson(path.join(dir, 'session.json'), null)?.ui?.bounds, area = old && screen.getDisplayMatching(old).workArea;
  const fits = old && old.x + 100 < area.x + area.width && old.x + old.width > area.x + 100 && old.y >= area.y && old.y + 60 < area.y + area.height;
  win = new BaseWindow({ width: 1320, height: 860, ...(fits ? old : {}), minWidth: 760, minHeight: 480, title: 'Portico', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 19 }, backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b201e' : '#dde5e0' });
  shellView = new WebContentsView({ webPreferences: uiPrefs });
  overlayView = new WebContentsView({ webPreferences: { ...uiPrefs, transparent: true } });
  overlayView.setBackgroundColor('#00000000'); overlayView.setVisible(false);
  peekView = new WebContentsView({ webPreferences: { ...uiPrefs, transparent: true } });
  peekView.setBackgroundColor('#00000000'); peekView.setVisible(false);
  for (const v of [shellView, peekView, overlayView]) win.contentView.addChildView(v);
  for (const v of [shellView, peekView, overlayView]) { v.webContents.on('will-navigate', (e) => e.preventDefault()); v.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); }

  browser = new Browser({ dir, win, shellView, overlayView });
  peek = browser.peek = new Peek({ win, view: peekView, browser, cursor: () => screen.getCursorScreenPoint(), blocked: () => overlayView.getVisible() });
  driver = new Driver(browser, redactor);
  extensions = new Extensions({ dir, browser, win, fetch: (u, o) => net.fetch(u, { ...o, credentials: 'omit' }) }); driver.readers = (o) => extensions.readers(o); browser.extra = (wc, p) => extensions.menuItems(wc, p);
  extensions.on('change', push); extensions.on('review', () => openOverlay({ mode: 'extension', ext: extensions.view() }));
  extensions.on('ask', (x, done) => { const can = [...x.origins.map((o) => `Read and change pages on ${o}`), ...x.permissions.map((p) => `Use ${p}`)]; if (!can.length) return done(true); if (pagePrompts.length > 3) return done(false); pagePrompts.push({ id: id('ask_'), type: 'extension', name: x.name, can: can.slice(0, 12), answer: done }); showOverlay(); });
  browser.on('session', (ses) => { setupSession(ses); extensions.attach(ses); }); browser.on('folder', (o) => openOverlay({ mode: 'folder', ...o }));
  if (browser.first) browser.ui.view = 'import';

  // The connector lives at a stable path so moving the app does not break paired agents.
  const connectorSource = app.isPackaged ? path.join(process.resourcesPath, 'connector/portico-agent.mjs') : path.join(ROOT, 'connector/portico-agent.mjs');
  connectorPath = path.join(dir, 'connector/portico-agent.mjs');
  fs.mkdirSync(path.dirname(connectorPath), { recursive: true }); fs.copyFileSync(connectorSource, connectorPath);
  server = new AgentServer({ registry, tasks, activity, broker, driver, redactor, dir, connectorFile: connectorSource, port: Number.isInteger(browser.settings.port) ? browser.settings.port : (!app.isPackaged && +app.commandLine.getSwitchValue('agent-port')) || 7810 }); // the switch: so tests stay off the port of a real Portico
  sync = server.sync = new Sync({ file: path.join(dir, 'sync.json'), vault, name: nodeOs.hostname().replace(/\.(local|lan|home|ts\.net).*$/, '').replace(/-/g, ' '), data: syncData({ browser, bookmarks, vault, extensions, searches: SEARCH }) });
  if (browser.first && sync.active) sync.restore();
  sync.addListener('change', push); let soon = null; const look = () => { soon ??= setTimeout(() => { soon = null; if (!quitting) try { sync.scan(); } catch (e) { console.error(e); } }, 1500); }; for (const e of [browser, bookmarks, vault, extensions]) e.on('change', look);
  await server.start().catch((e) => { remoteError = `Agents cannot connect: ${e.message}`; });
  // Keep the port from now on. If something else has it, stand in elsewhere and take it back when it is free.
  if (!browser.settings.port) browser.settings.port = registry.list().length || sync.active ? server.usual : server.port; if (server.port !== browser.settings.port) server.usual = browser.settings.port; else server.usual = server.port;
  if (browser.settings.remote) await setRemote(browser.settings.remote).catch(() => {});
  setInterval(() => { if (server.port !== server.usual) server.reclaim().then((ok) => ok && push()).catch(() => {}); }, 15_000).unref();

  leases = new Leases({ tabs: () => browser.tabs.values(), tasks, activity, broker, registry, onRelease: () => browser.changed() });
  browser.on('created', (t) => leases.stamp(t)); leases.sweep();

  // ---- updates. Only a development copy can be pointed at another feed or key.
  const testFeed = !app.isPackaged && app.commandLine.getSwitchValue('update-feed'), testKey = !app.isPackaged && app.commandLine.getSwitchValue('update-key'), testApp = !app.isPackaged && app.commandLine.getSwitchValue('update-app');
  updater = new Updater({ dir: path.join(dir, 'updates'), current: app.getVersion(), bundleId: BUNDLE_ID, team: testFeed ? null : TEAM, arch: process.arch, system: process.getSystemVersion(), app: testApp || path.resolve(process.execPath, '../../..'), home: nodeOs.homedir(),
    feed: testFeed || FEED, keys: testKey ? [`-----BEGIN PUBLIC KEY-----\n${testKey}\n-----END PUBLIC KEY-----`] : KEYS, fetch: (u, o) => net.fetch(u, { ...o, credentials: 'omit' }), auto: () => browser.settings.autoUpdate, disabled: app.isPackaged || testFeed ? null : 'Updates work in the installed app, not in this development copy.' });
  updater.on('change', push); await updater.begin();

  // ---- events
  browser.on('change', push);
  for (const [e, name] of [[vault, 'change'], [registry, 'change'], [tasks, 'change'], [server, 'change'], [bookmarks, 'change']]) e.on(name, push);
  activity.on('change', () => strips()); tasks.on('change', () => activity.prune((t) => tasks.get(t)?.status === 'running'));
  audit.on('add', () => shellView.webContents.send('audit'));
  broker.on('prompts', () => { attention(); showOverlay(); });
  activity.on('stopped', (agentId) => {
    for (const t of browser.tabs.values()) if (browser.agentLive.has(t.id) && (!agentId || t.owner === agentId)) t.view?.webContents.stop(); // first: stopping a task also ends its hold on tabs
    for (const a of registry.list()) if (!agentId || a.id === agentId) { broker.dropAgent(a.id); tasks.stop((t) => t.agentId === a.id); }
  });
  registry.on('revoked', (a) => { tasks.stop((t) => t.agentId === a.id); if (vault.unlocked) tidyGrants(); });
  vault.on('change', () => { if (vault.unlocked) syncHints(); });
  browser.on('found', (r) => { if (find) { find.at = r.activeMatchOrdinal; find.of = r.matches; push(); } });
  offers = new Offers({ vault, never: () => browser.settings.neverSave ?? [], loading: (t) => !!browser.tabs.get(t)?.view?.webContents.isLoadingMainFrame(), probe: (t, site) => (browser.tabs.get(t)?.view ? driver.loginState(t, site) : null) });
  offers.on('change', () => { if (!offers.shown && ['unlock', 'create'].includes(overlay.mode) && overlay.save) { overlay = { mode: null }; showOverlay(); } strips(); });
  browser.on('loaded', (t) => offers.loaded(t.id)); browser.on('dropped', (t) => offers.closed(t.id));
  browser.on('navigated', (t) => { offers.navigated(t.id); strips(); if (find?.tabId === t.id) { find = null; strips(); } });
  for (const e of ['lock-screen', 'suspend']) powerMonitor.on(e, () => { if (browser.settings.lockMinutes) vault.lock(); });
  setInterval(() => { const m = browser.settings.lockMinutes; if (m && vault.unlocked && powerMonitor.getSystemIdleTime() > m * 60) vault.lock(); }, 20_000);

  ipcMain.on('page-op-result', (e, r) => driver.onResult(e, r));
  ipcMain.on('page-login', onPageLogin);
  ipcMain.handle('ui', async (e, name, args) => {
    // Only our own views, and only their top frame, may call these.
    const ours = [shellView, overlayView, peekView].some((v) => v.webContents === e.sender);
    if (!ours || e.senderFrame !== e.sender.mainFrame || !e.senderFrame.url.startsWith(UI) || !Object.hasOwn(api, name)) return { error: 'Not allowed.' };
    try { return { value: await api[name](...args) }; } catch (err) { return { error: err.message }; }
  });

  win.on('resize', () => browser.layout());
  for (const e of ['resized', 'moved']) win.on(e, () => { if (!win.isFullScreen()) { browser.ui.bounds = win.getBounds(); browser.changed(); } });
  win.on('close', () => { quitting = true; try { sync.scan(); } catch {} sync.stop(); vault.lock(); browser.trySave(); });
  win.on('closed', () => app.quit());
  for (const e of ['enter-full-screen', 'leave-full-screen']) win.on(e, () => { peek.sync(); push(); });
  nativeTheme.on('updated', () => win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1b201e' : '#dde5e0'));
  buildMenu();
  await Promise.all([shellView.webContents.loadURL(`${UI}shell.html`), overlayView.webContents.loadURL(`${UI}overlay.html`), peekView.webContents.loadURL(`${UI}peek.html`)]);
  peek.sync();
  // Extensions have to be in place before the first page loads, but must not hold up the browser.
  if (extensions.items.some((x) => x.enabled)) await Promise.race([Promise.all(browser.spaces.map((s) => extensions.attach(browser.session(s)))), new Promise((r) => setTimeout(r, 4000))]);
  if (browser.active) browser.activate(browser.active.id); else browser.layout();
  ready = true; for (const u of waitingUrls.splice(0)) openUrl(u);
  updater.started(); updater.schedule(); extensions.schedule(); sync.start(); powerMonitor.on('resume', () => sync.nudge());
};

// ---- web sessions
function setupSession(ses) {
  ses.setUserAgent(ses.getUserAgent().replace(/ (portico|Electron)\/\S+/gi, ''));
  const quiet = new Set(['clipboard-sanitized-write', 'fullscreen', 'pointerLock']);
  const ask = { media: 'use your camera or microphone', geolocation: 'know your location', notifications: 'send notifications', 'clipboard-read': 'read your clipboard' };
  const known = new Map();
  ses.setPermissionRequestHandler((wc, perm, cb, details) => {
    if (quiet.has(perm)) return cb(true);
    const site = webOrigin(details.requestingUrl ?? wc.getURL()), key = `${site}|${perm}`;
    if (!ask[perm] || !site) return cb(false);
    if (known.has(key)) return cb(known.get(key));
    if (pagePrompts.length > 3) return cb(false);
    pagePrompts.push({ id: id('ask_'), type: 'permission', site, what: ask[perm], answer: (ok) => { known.set(key, ok); cb(ok); } });
    showOverlay();
  });
  ses.setPermissionCheckHandler((_wc, perm, origin) => quiet.has(perm) || known.get(`${webOrigin(origin)}|${perm}`) === true);
  ses.on('will-download', (_e, item) => {
    const dir = app.getPath('downloads'), base = path.basename(item.getFilename()).replace(/^\.+/, '') || 'download', ext = path.extname(base);
    let file = path.join(dir, base); for (let i = 1; fs.existsSync(file); i++) file = path.join(dir, `${path.basename(base, ext)} ${i}${ext}`);
    item.setSavePath(file);
    const d = { id: id('dl_'), name: path.basename(file), file, state: 'going', pct: 0 }; browser.downloads = [d, ...browser.downloads].slice(0, 5); push();
    item.on('updated', () => { d.pct = item.getTotalBytes() ? Math.round((item.getReceivedBytes() / item.getTotalBytes()) * 100) : 0; push(); });
    item.once('done', (_x, s) => { d.state = s === 'completed' ? 'done' : 'failed'; push(); });
  });
}
function onPageLogin(e, m) {
  const t = [...browser.tabs.values()].find((x) => x.view?.webContents === e.sender), f = e.senderFrame; if (!t || !f || !m || typeof m !== 'object') return;
  offers.report(t.id, f.origin, webOrigin(e.sender.mainFrame.origin), m);
}

// ---- agents
const lanAddresses = () => Object.values(nodeOs.networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.'))
  .map((i) => ({ address: i.address, label: /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(i.address) ? 'Tailscale' : 'Local network' })).sort((a, b) => b.label.localeCompare(a.label));
async function setRemote(address) {
  remoteError = null;
  if (address && !lanAddresses().some((a) => a.address === address)) { remoteError = `This Mac no longer has the address ${address}. Pick another.`; push(); throw new Error(remoteError); }
  try { await server.setRemote(address); browser.settings.remote = address || null; } catch (e) { remoteError = `Could not listen on ${address}: ${e.message}`; throw new Error(remoteError); } finally { browser.changed(); }
}
const tidyGrants = () => vault.dropGrants(new Set(registry.list().map((a) => a.tokenHash)));
function syncHints() {
  tidyGrants();
  for (const a of registry.list()) { const g = vault.grant(a.tokenHash), hint = { passwords: g.passwords.access, cards: g.cards.access, save: g.passwords.save }; if (JSON.stringify(hint) !== JSON.stringify(a.hint)) registry.update(a.id, { hint }); }
}
/** The page on screen is an extension in the Chrome Web Store that is not here yet. */
function storeOffer() {
  const u = browser.ui.view === 'page' && browser.active?.url, m = u && /^https:\/\/(?:chromewebstore\.google\.com\/detail|chrome\.google\.com\/webstore\/detail)\/(?:[^/?#]+\/)?([a-p]{32})(?:[/?#]|$)/.exec(u); if (!m || extensions.get(m[1])) return null;
  return { id: m[1], name: browser.active.title.replace(/ - Chrome Web Store$/, '') || 'this extension' };
}
const attention = () => { if (broker.prompts().length && !win.isFocused()) app.dock?.bounce('informational'); };

// ---- shared state for the two UI pages
let timer = null;
function push() { if (!timer && !quitting) timer = setTimeout(() => { timer = null; if (win.isDestroyed()) return; const s = state(); shellView.webContents.send('state', s); peekView.webContents.send('state', s); if (overlayView.getVisible()) overlayView.webContents.send('state', overlayState(s)); }, 16); }
function strips() {
  const act = activity.current();
  browser.strips = (act.length ? 1 : 0) + (find ? 1 : 0) + (offers.shown ? 1 : 0) + (storeOffer() ? 1 : 0);
  browser.layout();
}
function state() {
  const b = browser, wc = b.active?.view?.webContents, names = new Map(registry.list().map((a) => [a.id, a.name]));
  return {
    spaces: b.spaces.map(({ active, ...s }) => s), spaceId: b.spaceId, ui: b.ui, rects: b.rects(), active: b.space.active, full: win.isFullScreen(),
    tabs: [...b.tabs.values()].map(({ view, ...t }) => ({ ...t, live: !!view, ownerName: names.get(t.owner) ?? null })), splits: b.splits,
    nav: { back: !!wc?.navigationHistory.canGoBack(), forward: !!wc?.navigationHistory.canGoForward() },
    settings: b.settings, searches: Object.entries(SEARCH).map(([k, v]) => [k, v[0]]), unsaved: b.unsaved ?? null, downloads: b.downloads.map(({ file, ...d }) => d),
    activity: activity.current(), find, saveOffer: offers.view(),
    vault: { exists: vault.exists, unlocked: vault.unlocked, here: vault.unlocked && b.active ? vault.logins().filter((l) => driver.loginOrigins(b.active.id).includes(l.origin)).length : 0 },
    agents: registry.list().map(({ tokenHash, hint, ...a }) => ({ ...a, busy: activity.current().some((x) => x.agentId === a.id), hint, grant: vault.unlocked ? vault.grant(tokenHash) : null })),
    pairing: registry.pendingCode, remote: { address: server.remote ?? null, error: remoteError ?? (server.port !== server.usual && (registry.list().length || sync.active) ? `Another app is using port ${server.usual}, so paired agents and Macs cannot reach Portico. It reconnects by itself when that app is closed.` : null), port: server.port },
    tasks: tasks.list().slice(-60).reverse(), version: app.getVersion(), update: updater.state(), sync: sync.view(), elsewhere: Object.entries(browser.settings.syncedExtensions ?? {}).filter(([i]) => !extensions.get(i)).map(([i, name]) => ({ id: i, name })), extensions: extensions.list(), toolbar: extensions.toolbar(), storeOffer: storeOffer(), changes: CHANGES[app.getVersion()] ?? [], history: { rev: b.historyRev }, first: browser.first, bookmarks: { count: bookmarks.items.length, here: !!b.active && bookmarks.has(b.active.url) },
  };
}
const overlayState = (s) => ({ ...s, overlay, prompts: [...broker.prompts(), ...pagePrompts.map(({ answer, ...p }) => p)] });
function showOverlay() {
  const on = !!overlay.mode || broker.prompts().length > 0 || pagePrompts.length > 0;
  const was = overlayView.getVisible();
  overlayView.setVisible(on);
  if (on) { win.contentView.addChildView(overlayView); overlayView.webContents.send('state', overlayState(state())); overlayView.webContents.focus(); }
  else if (was) { overlayView.webContents.send('state', overlayState(state())); browser.focusPage(); }
}
const openOverlay = (o) => { overlay = { ...o, n: Date.now() }; showOverlay(); };

const COMMANDS = () => [
  ['New Space', 'space new', () => openOverlay({ mode: 'space' })], ['Split View with New Tab', 'split', () => splitNew()], ['Leave Split View', 'unsplit split', () => browser.unsplit(), !!browser.splitOf(browser.space.active)],
  ['Send a Task to an Agent', 'task agent', () => api.panel(true)], ['Agents', 'agent pair mcp settings', () => api.view('agents')], ['Passwords and Cards', 'vault passwords cards settings', () => api.view('vault')], ['Vault Activity', 'audit log settings', () => api.view('activity')], ['Check for Updates', 'update version new', () => { api.view('updates'); if (updater.state().status !== 'ready') api.updateCheck().catch(() => {}); }], ['Extensions', 'extensions add-ons chrome web store', () => api.view('extensions')], ['Sync', 'sync other mac devices', () => api.view('sync')], ['Settings', 'preferences general', () => api.view('general')],
  ['Stop All Agents', 'stop agent', () => activity.stop(), registry.list().length > 0], ['Lock Vault', 'lock vault', () => vault.lock(), vault.unlocked], ['Pin or Unpin Tab', 'pin unpin', () => browser.active && browser.move(browser.active.id, { pinned: !browser.active.pinned }), !!browser.active],
  ['Bookmark This Page', 'bookmark save', () => api.bookmarkPage(), !!browser.active], ['Bookmarks', 'bookmarks', () => api.view('bookmarks')], ['History', 'history visited pages recently closed', () => showHistory()], ['Import from Another Browser', 'import arc chrome firefox safari edge brave', () => api.view('import')],
  ['Clear Today Tabs', 'clear archive', () => browser.clearToday()], ['Reopen Closed Tab', 'reopen archive', () => browser.reopen(), browser.archive.length > 0], ['Hide or Show Sidebar', 'sidebar', () => api.toggleSidebar()],
  ...browser.spaces.filter((s) => s.id !== browser.spaceId).map((s) => [`Go to ${s.name}`, `space ${s.name}`, () => browser.setSpace(s.id)]),
].filter((c) => c[3] !== false);
const MANY = 50; // deleting more pages than this asks first
const showHistory = () => { if (overlay.mode === 'command') api.closeOverlay(); api.view('history'); shellView.webContents.send('focus-history'); };
let splitFrom = null, csvFile = null;
const splitNew = () => { if (!browser.active) return openOverlay({ mode: 'command' }); splitFrom = browser.space.active; openOverlay({ mode: 'command', split: true }); };

function suggest(q) {
  const s = q.trim().toLowerCase(), out = []; const words = s.split(/\s+/).filter(Boolean);
  const hit = (...xs) => words.every((w) => xs.some((x) => String(x ?? '').toLowerCase().includes(w)));
  const tabs = [...browser.tabs.values()].filter((t) => t.id !== browser.space.active && hit(t.title, t.url)).sort((a, b) => b.last - a.last).slice(0, s ? 4 : 5)
    .map((t) => ({ kind: 'tab', id: t.id, title: t.title || t.url, sub: browser.spaces.find((x) => x.id === t.spaceId).name, url: t.url, favicon: t.favicon }));
  if (!s) return [...tabs, ...COMMANDS().slice(0, 6).map(([title]) => ({ kind: 'command', title }))];
  const url = browser.parse(q);
  out.push(url ? { kind: 'url', title: q.trim(), sub: 'Open', url } : { kind: 'search', title: q.trim(), sub: (SEARCH[browser.settings.search] ?? SEARCH.google)[0], url: browser.searchUrl(q.trim()) });
  const cmds = COMMANDS().filter(([t, k]) => s.length > 1 && hit(t, k)).slice(0, 4).map(([title]) => ({ kind: 'command', title }));
  const seen = new Set([url, ...tabs.map((t) => t.url)]);
  const hist = browser.history.filter((h) => !seen.has(h.url) && hit(h.title, h.url)).sort((a, b) => b.n - a.n).slice(0, 6).map((h) => ({ kind: 'history', title: h.title || h.url, sub: h.url.replace(/^https?:\/\/(www\.)?/, ''), url: h.url }));
  const marks = bookmarks.items.filter((b) => !seen.has(b.url) && hit(b.title, b.url)).slice(0, 4).map((b) => { seen.add(b.url); return { kind: 'bookmark', title: b.title, sub: b.folder || b.url.replace(/^https?:\/\/(www\.)?/, ''), url: b.url }; });
  return [...out, ...tabs, ...cmds, ...marks, ...hist.filter((h) => !marks.some((m) => m.url === h.url))].slice(0, 9);
}

// ---- everything the UI may ask for. Agents have no route here.
const api = {
  state: () => overlayState(state()),
  suggest,
  choose: (item, mode) => {
    const from = splitFrom; splitFrom = null; overlay = { mode: null }; showOverlay();
    if (item.kind === 'command') return void COMMANDS().find((c) => c[0] === item.title)?.[2]();
    if (item.kind === 'tab') { if (mode === 'split' && from) browser.split(from, item.id); else browser.activate(item.id); return; }
    if (!webOrigin(item.url)) return;
    if (mode === 'edit' && browser.active) browser.go(item.url);
    else if (mode === 'split' && from && browser.tabs.has(from)) { const n = browser.create({ url: item.url, background: true }); browser.split(from, n.id); }
    else browser.create({ url: item.url });
  },
  closeOverlay: () => { splitFrom = null; overlay = { mode: null }; showOverlay(); },
  command: (edit) => openOverlay({ mode: 'command', ...(edit && browser.active ? { edit: true, text: browser.active.url } : {}) }),
  splitNew,
  // tabs and spaces
  activate: (t) => browser.activate(t), close: (t) => browser.close(t), nav: (a) => browser.nav(a), tabMenu: (t) => browser.tabMenu(t),
  move: (t, o) => browser.move(t, { pinned: !!o.pinned, before: o.before ?? null }), split: (a, b) => browser.split(a, b), ratio: (r) => browser.setRatio(+r),
  clearToday: () => browser.clearToday(), setSpace: (s) => browser.setSpace(s), addSpace: (o) => { overlay = { mode: null }; showOverlay(); browser.addSpace(o); },
  editSpace: (s, o) => { overlay = { mode: null }; showOverlay(); browser.editSpace(s, o); }, removeSpace: (s) => browser.removeSpace(s),
  spaceDialog: (s) => openOverlay({ mode: 'space', space: s }),
  spaceMenu: (sid) => browser.pop(Menu.buildFromTemplate([{ label: 'Edit Space', click: () => openOverlay({ mode: 'space', space: sid }) }, { label: 'Delete Space', enabled: browser.spaces.length > 1, click: async () => {
    const n = browser.inSpace(sid).length; const { response } = await dialog.showMessageBox(win, { type: 'question', message: `Delete “${browser.spaces.find((s) => s.id === sid).name}”?`, detail: n ? `Its ${n} tab(s) will close.` : '', buttons: ['Delete', 'Cancel'], defaultId: 1, cancelId: 1 }); if (response === 0) browser.removeSpace(sid); } }])),
  sidebar: (w) => { browser.ui.sidebar = Math.round(Math.min(420, Math.max(210, +w))); browser.layout(); }, toggleSidebar: () => { browser.ui.hidden = !browser.ui.hidden; peek.sync({ hint: true }); browser.layout(); },
  peekHold: (why, on) => { if (!peek.open) return; if (on) peek.hold.add(String(why)); else peek.hold.delete(String(why)); },
  panel: (on) => { browser.ui.panel = on ?? !browser.ui.panel; browser.layout(); if (browser.ui.panel) { shellView.webContents.focus(); shellView.webContents.send('focus-task'); } },
  view: (v) => { browser.ui.view = ['page', 'agents', 'vault', 'bookmarks', 'history', 'import', 'activity', 'updates', 'extensions', 'sync', 'general'].includes(v) ? v : 'page'; browser.layout(); browser.focusPage(); },
  find: (text, opts = {}) => {
    if (browser.ui.view === 'history' && text !== null) return void shellView.webContents.send('focus-history');
    const wc = browser.active?.view?.webContents; if (!wc) return;
    if (text === null) { find = null; wc.stopFindInPage('keepSelection'); strips(); browser.focusPage(); return; }
    if (!find) { find = { tabId: browser.active.id, text: '', at: 0, of: 0 }; strips(); shellView.webContents.focus(); shellView.webContents.send('focus-find'); }
    find.text = text; if (text) wc.findInPage(text, opts); else { wc.stopFindInPage('clearSelection'); find.at = find.of = 0; } push();
  },
  showDownload: (d) => { const x = browser.downloads.find((y) => y.id === d); if (x) os.showItemInFolder(x.file); }, clearDownloads: () => { browser.downloads = browser.downloads.filter((d) => d.state === 'going'); push(); },
  setting: (k, v) => {
    if (k === 'search' && SEARCH[v]) browser.settings.search = v; else if (k === 'archiveHours' && [0, 12, 24, 168].includes(+v)) browser.settings.archiveHours = +v; else if (k === 'lockMinutes' && [0, 15, 60, 240].includes(+v)) browser.settings.lockMinutes = +v; else if (k === 'autoUpdate' && typeof v === 'boolean') { browser.settings.autoUpdate = v; if (v) updater.check().catch(() => {}); } else throw new Error('Bad setting.');
    browser.changed();
  },
  // history. No agent tool leads here.
  history: (q = '', limit = 200) => {
    const r = historyPage(browser.history, { q, limit: Math.min(Math.max(1, +limit || 200), 20_000) }), closed = historyFind(browser.archive, q).map(({ url, title, t }) => ({ url, title, t }));
    // Icons are not kept with the history. Use those of open and closed tabs of the same site, each sent once.
    const known = new Map(), icons = {}; for (const t of [...browser.archive, ...browser.tabs.values()]) if (t.favicon) known.set(webOrigin(t.url), t.favicon);
    for (const x of [...r.days.flatMap((d) => d.rows), ...closed]) { const o = webOrigin(x.url); if (known.has(o)) icons[o] = known.get(o); }
    return { ...r, all: browser.history.length, closed, icons };
  },
  historyUrls: (q) => historyFind(browser.history, q).map((h) => h.url),
  historyOpen: (url, background) => { if (!webOrigin(url)) return; const t = browser.create({ url, background: !!background }); if (background) browser.ensure(t); },
  historyDelete: async (what = {}) => {
    const pick = chosen(what), n = browser.history.filter(pick).length, all = what.range === 'all'; if (!n && !browser.archive.some(pick)) return { deleted: 0 };
    if (all || n > MANY) {
      const many = `${n.toLocaleString()} ${n === 1 ? 'page' : 'pages'}`;
      const { response } = await dialog.showMessageBox(win, { type: 'warning', message: all ? 'Delete your whole history?' : `Delete ${many} from your history?`, detail: `${all ? `${many} and the list of closed tabs will be deleted. ` : ''}This cannot be undone. Open tabs, bookmarks and website sign-ins stay.`, buttons: ['Delete', 'Cancel'], defaultId: 1, cancelId: 1 });
      if (response !== 0) return { canceled: true };
    }
    return { deleted: browser.forget(what), saved: !browser.unsaved };
  },
  closedOpen: (url, background) => browser.reopen({ url: String(url), background: !!background }),
  closedRemove: (url) => { browser.archive = browser.archive.filter((a) => a.url !== url); browser.historyRev++; browser.changed({ save: false }); browser.trySave(); },
  // agents
  addresses: lanAddresses, setRemote: (a) => setRemote(a),
  pair: ({ name, address }) => {
    if (address && address !== server.remote) throw new Error('Turn on connections from other computers first.');
    const c = registry.createCode(name), pin = server.identity.pin, port = server.port + 1, plain = c.code.replace('-', '');
    const link = `portico://${address || '127.0.0.1'}:${port}?code=${plain}&pin=${Buffer.from(pin, 'base64').toString('base64url')}`;
    const command = address
      ? `curl -fsSk --pinnedpubkey "sha256//${pin}" -H "X-Pair-Code: ${plain}" https://${address}:${port}/connector -o portico-agent.mjs && node portico-agent.mjs pair "${link}"`
      : `node "${connectorPath}" pair "${link}"`;
    return { ...c, command };
  },
  cancelPair: () => registry.cancelCode(), revoke: (a) => registry.revoke(a), rename: (a, name) => registry.update(a, { name }), tabsAccess: (a, v) => registry.update(a, { tabs: v }),
  grant: (a, kind, field, level) => { const g = registry.get(a); if (!g) throw new Error('No such agent.'); vault.setGrant(g.tokenHash, kind, field, level); },
  stop: (a) => activity.stop(a ?? undefined), resume: (a) => activity.resume(a), watch: (t) => browser.activate(t),
  sendTask: (a, text, attach) => {
    if (!registry.get(a)) throw new Error('Choose an agent.');
    const t = attach && browser.active; const task = tasks.create(a, text, t ? { id: t.id, title: t.title, url: t.url } : null);
    if (registry.get(a).paused) activity.resume(a); return task.id;
  },
  stopTask: (tid) => {
    const t = tasks.get(tid); if (!t) return; if (t.status === 'running' && !t.listener) return activity.stop(t.agentId); // an older connector cannot stop one task only
    for (const x of browser.tabs.values()) if (x.task === tid) x.view?.webContents.stop(); activity.stopTask(tid); broker.dropTask(tid); tasks.stop((x) => x.id === tid);
  }, parallel: (a, n) => registry.update(a, { parallel: +n }), removeTask: (t) => tasks.remove(t),
  // approvals
  answer: (pid, yes, opts) => {
    const i = pagePrompts.findIndex((p) => p.id === pid);
    if (i >= 0) { pagePrompts.splice(i, 1)[0].answer(!!yes); showOverlay(); return; }
    const p = broker.prompts().find((x) => x.id === pid); if (p?.type === 'unlock' && yes) throw new Error('Enter the passphrase.');
    broker.decide(pid, yes === true, { remember: opts?.remember === true, keep: Array.isArray(opts?.keep) ? opts.keep : null });
  },
  // vault
  vaultCreate: (p) => vault.create(p), vaultUnlock: (p) => vault.unlock(p), vaultLock: () => vault.lock(), vaultPass: (a, b) => vault.changePassphrase(a, b),
  vaultItems: () => ({ logins: vault.logins(), cards: vault.cards() }), saveLogin: (l) => vault.saveLogin(l), saveCard: (c) => vault.saveCard(c), removeItem: (k, i) => vault.remove(k, i), forgetSites: (c) => vault.setCardSites(c, []),
  reveal: (k, i, f) => (k === 'card' ? vault.card(i) : vault.login(i))?.[f] ?? '',
  copy: (k, i, f) => { const v = (k === 'card' ? vault.card(i) : vault.login(i))?.[f]; if (!v) return; clipboard.writeText(v); setTimeout(() => { if (clipboard.readText() === v) clipboard.clear(); }, 30_000); },
  // folders and bookmarks
  toggleFolder: (f) => browser.toggleFolder(browser.spaceId, f), folderMenu: (f) => browser.folderMenu(f), dropFolder: (t, f) => browser.setFolder(t, f),
  saveFolder: ({ tab, folder, name }) => { overlay = { mode: null }; showOverlay(); if (!String(name).trim()) return; if (tab) browser.setFolder(tab, name); else browser.renameFolder(browser.spaceId, folder, name); },
  bookmarks: () => bookmarks.items, bookmarkPage: () => { const t = browser.active; if (!t) return; const old = bookmarks.items.find((b) => b.url === t.url); if (old) bookmarks.remove(old.id); else bookmarks.add({ url: t.url, title: t.title }); },
  removeBookmark: (i) => bookmarks.remove(i), openBookmark: (i) => { const b = bookmarks.items.find((x) => x.id === i); if (b) browser.create({ url: b.url }); },
  // import from another browser. No agent tool leads here.
  importSources: () => importer.detect(), importProfiles: (s) => importer.profiles(s),
  importPreview: (s, p) => { imported = importer.read(s, p); const all = imported.spaces.flatMap((x) => x.tabs); return { problems: imported.problems, bookmarks: imported.bookmarks.length, history: imported.history.length, spaces: imported.spaces.map((x) => x.name), pinned: all.filter((t) => t.pinned).length, open: all.filter((t) => !t.pinned).length, extensions: imported.extensions.length }; },
  importRun: (want = {}) => {
    if (!imported || (want.from && want.from !== imported.key)) throw new Error('Choose a browser first.'); const d = imported, out = {};
    if (want.bookmarks) out.bookmarks = bookmarks.merge(d.bookmarks); if (want.history) out.history = browser.importHistory(d.history);
    if (want.pinned || want.open) out.tabs = browser.importSpaces(d.spaces, { pinned: !!want.pinned, open: !!want.open }); if (want.extensions) out.extensions = d.extensions;
    imported = null; browser.first = false; push(); return out;
  },
  importDone: () => { imported = null; browser.first = false; push(); }, passwordSteps: (s) => PASSWORD_STEPS.steps(s) ?? [],
  openAccess: () => os.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'),
  importCsv: async () => {
    const r = await dialog.showOpenDialog(win, { message: 'Choose a password export (CSV)', filters: [{ name: 'CSV', extensions: ['csv'] }], properties: ['openFile'] });
    if (r.canceled) return null; csvFile = r.filePaths[0]; const rows = parseCsv(fs.readFileSync(csvFile, 'utf8')); if (!rows.some((x) => x.password !== undefined && x.url !== undefined)) throw new Error('That file is not a password export. It needs url, username and password columns.');
    return { ...vault.importLogins(rows), file: path.basename(csvFile) };
  },
  deleteCsv: () => { if (csvFile) fs.rmSync(csvFile); csvFile = null; },
  // yes: save now, or first create or unlock the vault and then save, without typing the password again
  saveOffer: (yes) => { if (!yes || !offers.shown) return offers.dismiss(); if (!vault.unlocked) return openOverlay({ mode: vault.exists ? 'unlock' : 'create', save: offers.view() }); offers.save(); },
  neverSave: () => { const o = offers.shown; if (!o) return; browser.settings.neverSave = [...new Set([...(browser.settings.neverSave ?? []), o.site])]; offers.dismiss(); browser.changed(); },
  allowSave: (site) => { browser.settings.neverSave = (browser.settings.neverSave ?? []).filter((x) => x !== site); browser.changed(); },
  fillMine: () => {
    const t = browser.active; if (!t) return; if (!vault.unlocked) return openOverlay({ mode: 'unlock' });
    const origin = driver.origin(t.id), put = (kind, item) => { const data = kind === 'login' ? item : { number: item.number, exp: item.exp, cvc: item.cvc, holder: item.holder, postal: item.postal ?? '' }; redactor.add(item.password ?? item.number); const go = (via) => driver.fill(t.id, kind, item.origin ?? origin, data, null, via); (kind === 'card' ? driver.cardSpots(t.id).then((x) => go(x.names)) : go([])).catch(() => {}); };
    if (!origin || !originIsSecure(origin)) return;
    const fits = driver.loginOrigins(t.id).filter(originIsSecure), logins = vault.logins().filter((l) => fits.includes(l.origin));
    browser.pop(Menu.buildFromTemplate([...(logins.length ? logins.map((l) => ({ label: l.username || l.title, click: () => put('login', vault.login(l.id)) })) : [{ label: 'No saved login for this site', enabled: false }]), { type: 'separator' }, ...vault.cards().map((c) => ({ label: `${c.label} (${c.last4})`, click: () => put('card', vault.card(c.id)) })), { type: 'separator' }, { label: 'Passwords and Cards…', click: () => api.view('vault') }]));
  },
  // extensions. No agent tool leads here.
  extensionPrepare: (text) => extensions.prepare(text), extensionAdd: () => extensions.add(), extensionDrop: () => { extensions.drop(); overlay = { mode: null }; showOverlay(); },
  extensionFolder: async () => { const r = await dialog.showOpenDialog(win, { message: 'Choose the folder of an unpacked extension', properties: ['openDirectory'] }); if (!r.canceled) extensions.prepareFolder(r.filePaths[0]); },
  extensionEnable: (i, on) => extensions.enable(i, on), extensionRemove: (i) => { extensions.remove(i); if (browser.settings.syncedExtensions) delete browser.settings.syncedExtensions[i]; }, extensionOptions: (i) => extensions.options(i), extensionUpdate: () => extensions.update(), extensionClick: (i, rect) => extensions.click(i, rect),
  extensionMenu: (i) => { const x = extensions.get(i); if (x) browser.pop(Menu.buildFromTemplate([{ label: x.name, enabled: false }, { type: 'separator' }, { label: 'Options', enabled: !!x.options, click: () => extensions.options(i) }, { label: 'Turn Off', click: () => extensions.enable(i, false) }, { label: 'Manage Extensions', click: () => api.view('extensions') }])); },
  // sync with your own Macs
  syncCode: (address) => { if (address !== server.remote) throw new Error('Turn on connections on that address first.'); const c = sync.createCode(); return { link: `portico-sync://${address}:${server.port + 1}?code=${c.code}&pin=${Buffer.from(server.identity.pin, 'base64').toString('base64url')}`, expires: c.expires }; },
  syncCancel: () => sync.cancelCode(), syncJoin: (link) => sync.join(link), syncRemove: (d) => sync.remove(d), syncNow: () => sync.nudge(), syncSet: (k, v) => sync.set(k, v),
  // updates
  updateCheck: () => updater.check({ manual: true }), updateDownload: () => updater.download(),
  updateInstall: async () => { await updater.install(profile ? [`--profile-dir=${path.resolve(profile)}`] : []); app.quit(); },
  moveApp: () => { if (!app.isPackaged) return; browser.trySave(); if (!app.moveToApplicationsFolder({ conflictHandler: (kind) => { if (kind === 'exists') return true; throw new Error('Quit the other copy of Portico first, then try again.'); } })) throw new Error('macOS did not move Portico. Quit it and drag it to Applications yourself.'); },
  peekSave: (pid, n) => broker.peek(pid, n), pastPassword: (i) => vault.login(i)?.past?.[0]?.password ?? '', restorePassword: (i) => vault.restoreLogin(i),
  audit: () => audit.recent(),
  copyText: (s) => clipboard.writeText(String(s)),
};

function buildMenu() {
  const k = (label, accelerator, click, more = {}) => ({ label, ...(accelerator ? { accelerator } : {}), click, ...more });
  const wc = () => browser.active?.view?.webContents;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Portico', submenu: [{ role: 'about' }, k('Check for Updates…', null, () => { api.view('updates'); if (updater.state().status !== 'ready') api.updateCheck().catch(() => {}); }), { type: 'separator' }, k('Settings…', 'Cmd+,', () => api.view('general')), { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'File', submenu: [k('New Tab', 'Cmd+T', () => (overlay.mode === 'command' && !overlay.edit ? api.closeOverlay() : api.command())), k('Open Address', 'Cmd+L', () => api.command(true)), k('Reopen Closed Tab', 'Cmd+Shift+T', () => browser.reopen()), k('Import from Another Browser…', null, () => api.view('import')), { type: 'separator' }, k('Close Tab', 'Cmd+W', () => (overlay.mode ? api.closeOverlay() : browser.ui.view !== 'page' ? api.view('page') : browser.active ? browser.close(browser.active.id) : null)) ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [k('Find in Page', 'Cmd+F', () => api.find(find?.text ?? '')), { type: 'separator' }, k('Reload', 'Cmd+R', () => browser.nav('reload')), k('Back', 'Cmd+[', () => browser.nav('back')), k('Forward', 'Cmd+]', () => browser.nav('forward')), { type: 'separator' },
      k('Zoom In', 'Cmd+Plus', () => wc()?.setZoomLevel(wc().getZoomLevel() + 0.5)), k('Zoom In', 'Cmd+=', () => wc()?.setZoomLevel(wc().getZoomLevel() + 0.5), { visible: false }), k('Zoom Out', 'Cmd+-', () => wc()?.setZoomLevel(wc().getZoomLevel() - 0.5)), k('Actual Size', 'Cmd+0', () => wc()?.setZoomLevel(0)), { type: 'separator' },
      k('Hide or Show Sidebar', 'Cmd+S', () => api.toggleSidebar()), k('Split View', 'Ctrl+Shift+=', splitNew), k('Leave Split View', 'Ctrl+Shift+-', () => browser.unsplit()), { role: 'togglefullscreen' }, k('Developer Tools', 'Alt+Cmd+I', () => wc()?.toggleDevTools())] },
    { label: 'History', submenu: [k('Show History', 'Cmd+Y', showHistory), { type: 'separator' }, k('Reopen Last Closed Tab', null, () => browser.reopen())] },
    { label: 'Spaces', submenu: [k('New Space…', 'Ctrl+Shift+N', () => openOverlay({ mode: 'space' })), k('Next Space', 'Alt+Cmd+Right', () => browser.stepSpace(1)), k('Previous Space', 'Alt+Cmd+Left', () => browser.stepSpace(-1)), { type: 'separator' }, ...Array.from({ length: 9 }, (_, i) => k(`Space ${i + 1}`, `Ctrl+${i + 1}`, () => browser.spaces[i] && browser.setSpace(browser.spaces[i].id)))] },
    { label: 'Tabs', submenu: [k('Pin or Unpin', 'Cmd+D', () => browser.active && browser.move(browser.active.id, { pinned: !browser.active.pinned })), k('Bookmark This Page', 'Cmd+Shift+D', () => api.bookmarkPage()), k('Next Tab', 'Alt+Cmd+Down', () => step(1)), k('Previous Tab', 'Alt+Cmd+Up', () => step(-1)), { type: 'separator' }, ...Array.from({ length: 9 }, (_, i) => k(`Tab ${i + 1}`, `Cmd+${i + 1}`, () => { const t = ordered()[i]; if (t) browser.activate(t.id); }, { visible: false })), k('Fill Password or Card', 'Cmd+Shift+L', () => api.fillMine())] },
    { label: 'Agents', submenu: [k('Tasks', 'Cmd+J', () => api.panel()), k('Agents Settings', 'Cmd+Shift+A', () => api.view('agents')), k('Passwords and Cards', 'Cmd+Shift+P', () => api.view('vault')), { type: 'separator' }, k('Stop All Agents', 'Cmd+.', () => activity.stop())] },
    { role: 'windowMenu' },
  ]));
}
const ordered = () => { const l = browser.inSpace(); return [...l.filter((t) => t.pinned), ...l.filter((t) => !t.pinned)]; };
const step = (n) => { const l = ordered(), i = l.findIndex((t) => t.id === browser.space.active); if (l.length) browser.activate(l[(i + n + l.length) % l.length].id); };

app.on('web-contents-created', (_e, wc) => wc.on('will-attach-webview', (e) => e.preventDefault()));
app.on('open-url', (e, u) => { e.preventDefault(); openUrl(u); });
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.whenReady().then(start).catch((e) => { console.error(e); dialog.showErrorBox('Portico could not start', String(e.message)); app.exit(1); });
