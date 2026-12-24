// Fills in Chrome features that are missing here with harmless stand-ins, so an extension that merely mentions one still starts.
// Runs in extension pages and workers only. It gives them nothing: every stand-in answers "empty" or does nothing.
const { contextBridge } = require('electron');
function standIns() {
  const chrome = globalThis.chrome; if (!chrome?.runtime?.id) return;
  const event = () => ({ addListener() {}, removeListener() {}, hasListener: () => false, hasListeners: () => false });
  const fn = (v) => (...a) => { const cb = a.at(-1), r = typeof v === 'function' ? v(...a) : v; if (typeof cb === 'function') { queueMicrotask(() => cb(r)); return undefined; } return Promise.resolve(r); };
  const setting = () => ({ get: fn({ value: undefined, levelOfControl: 'not_controllable' }), set: fn(undefined), clear: fn(undefined), onChange: event() });
  const all = {
    commands: { onCommand: event(), getAll: fn([]) }, sidePanel: { setPanelBehavior: fn(undefined), getPanelBehavior: fn({ openPanelOnActionClick: false }), setOptions: fn(undefined), getOptions: fn({}), open: fn(undefined), onOpened: event() },
    bookmarks: { getTree: fn([]), getChildren: fn([]), getRecent: fn([]), search: fn([]), get: fn([]), create: fn(undefined), onCreated: event(), onRemoved: event(), onChanged: event(), onMoved: event() },
    history: { search: fn([]), getVisits: fn([]), addUrl: fn(undefined), deleteUrl: fn(undefined), onVisited: event(), onVisitRemoved: event() }, sessions: { getRecentlyClosed: fn([]), getDevices: fn([]), restore: fn(undefined), onChanged: event(), MAX_SESSION_RESULTS: 25 }, topSites: { get: fn([]) },
    tabGroups: { query: fn([]), get: fn(undefined), update: fn(undefined), onUpdated: event(), onCreated: event(), onRemoved: event(), onMoved: event(), TAB_GROUP_ID_NONE: -1 }, omnibox: { setDefaultSuggestion() {}, onInputStarted: event(), onInputChanged: event(), onInputEntered: event(), onInputCancelled: event() },
    notifications: { create: fn(''), clear: fn(true), getAll: fn({}), onClicked: event(), onClosed: event(), onButtonClicked: event() }, contextMenus: { create: () => 0, update: fn(undefined), remove: fn(undefined), removeAll: fn(undefined), onClicked: event(), ContextType: {}, ItemType: {} },
    fontSettings: { getFontList: fn([]), getFont: fn({ fontId: '' }), onFontChanged: event() }, webNavigation: { getFrame: fn(null), getAllFrames: fn([]), onBeforeNavigate: event(), onCommitted: event(), onDOMContentLoaded: event(), onCompleted: event(), onErrorOccurred: event(), onHistoryStateUpdated: event(), onReferenceFragmentUpdated: event(), onCreatedNavigationTarget: event(), onTabReplaced: event() },
    downloads: { search: fn([]), onCreated: event(), onChanged: event(), onErased: event() }, identity: { getRedirectURL: (p = '') => `https://${chrome.runtime.id}.chromiumapp.org/${p}`, onSignInChanged: event() }, gcm: { onMessage: event(), register: fn(''), unregister: fn(undefined) }, readingList: { query: fn([]), onEntryAdded: event() },
    privacy: { network: { webRTCIPHandlingPolicy: setting(), networkPredictionEnabled: setting() }, websites: { hyperlinkAuditingEnabled: setting(), thirdPartyCookiesAllowed: setting() }, services: { passwordSavingEnabled: setting(), autofillAddressEnabled: setting(), autofillCreditCardEnabled: setting(), autofillEnabled: setting() } },
  };
  // Extensions may use either name. What the browser added to `chrome` belongs in `browser` too.
  const other = globalThis.browser !== chrome ? globalThis.browser : null; if (other) for (const k of ['action', 'commands', 'contextMenus', 'cookies', 'notifications', 'webNavigation', 'windows', 'permissions', 'tabs']) try { if (!other[k] && chrome[k]) Object.defineProperty(other, k, { value: chrome[k], configurable: true, writable: true }); } catch {}
  for (const c of [chrome, other].filter(Boolean)) {
  for (const [k, v] of Object.entries(all)) { try { if (!c[k]) Object.defineProperty(c, k, { value: v, configurable: true, enumerable: true, writable: true }); else for (const [n, x] of Object.entries(v)) if (c[k][n] === undefined) try { c[k][n] = x; } catch {} } catch {} }
  for (const [k, more] of [['tabs', { captureVisibleTab: fn(''), group: fn(-1), ungroup: fn(undefined), highlight: fn({}), move: fn([]), duplicate: fn(undefined), discard: fn(undefined), detectLanguage: fn('und'), onHighlighted: event(), onMoved: event(), onAttached: event(), onDetached: event(), onReplaced: event(), TAB_ID_NONE: -1 }], ['windows', { WINDOW_ID_NONE: -1, WINDOW_ID_CURRENT: -2 }], ['runtime', { onSuspend: event(), onUserScriptMessage: event() }]]) for (const [n, x] of Object.entries(more)) try { if (c[k] && c[k][n] === undefined) c[k][n] = x; } catch {}
  }
}
/**
 * Block lists that come inside an extension (static rulesets) are not loaded by Electron, but rules added while running work. So this reads the
 * extension's own list files and adds them that way. The extension sees the usual functions.
 */
function blockLists() {
  const c = globalThis.chrome, dnr = c?.declarativeNetRequest, sets = c?.runtime?.id && dnr && c.runtime.getManifest().declarative_net_request?.rule_resources; if (!sets?.length) return;
  const real = { add: dnr.updateDynamicRules.bind(dnr), get: dnr.getDynamicRules.bind(dnr) }, BASE = 1e8, STEP = 1e6, KEY = 'https://portico.invalid/lists'; let busy = Promise.resolve();
  const read = async () => { try { const x = await (await caches.open('portico-lists')).match(KEY); return x ? await x.json() : null; } catch { return null; } }, write = async (v) => (await caches.open('portico-lists')).put(KEY, new Response(JSON.stringify(v)));
  const file = async (id) => { const i = sets.findIndex((x) => x.id === id), list = await (await fetch(c.runtime.getURL(sets[i].path))).json(); return list.map((x, j) => ({ ...x, id: BASE + i * STEP + j })); };
  // All in one call, which is quick; many small ones are very slow. One bad rule must not cost the whole list, so leave out what is refused.
  const change = async (removeRuleIds, addRules) => { for (let n = 0; n < 60; n++) { try { return await real.add({ removeRuleIds, addRules }); } catch (e) { const id = +(/id (\d+)/.exec(String(e))?.[1] ?? 0); if (!id || !addRules.some((x) => x.id === id)) throw e; addRules = addRules.filter((x) => x.id !== id); } } };
  const turn = (work) => (busy = busy.catch(() => {}).then(work)), version = c.runtime.getManifest().version;
  const apply = async (want, fresh = false) => {
    const was = await read(), old = fresh ? [] : was?.on ?? [], mine = (await real.get()).map((x) => x.id).filter((x) => x >= BASE), at = (id) => BASE + sets.findIndex((x) => x.id === id) * STEP, keep = old.filter((x) => want.includes(x));
    await change(mine.filter((x) => !keep.some((k) => x >= at(k) && x < at(k) + STEP)), (await Promise.all(want.filter((x) => !keep.includes(x)).map(file))).flat()); await write({ on: want, version, n: (await real.get()).filter((x) => x.id >= BASE).length });
  };
  turn(async () => { const now = await read(), have = (await real.get()).filter((x) => x.id >= BASE).length; if (now && now.version === version && have === now.n) return; await apply(now?.on.filter((x) => sets.some((y) => y.id === x)) ?? sets.filter((x) => x.enabled).map((x) => x.id), true); }).catch((e) => console.error('Block lists could not be loaded.', e.message));
  const both = (f) => (...a) => { const cb = typeof a.at(-1) === 'function' ? a.pop() : null, p = f(...a); if (!cb) return p; p.then(cb, () => cb()); };
  const put = { getEnabledRulesets: both(() => turn(async () => (await read())?.on ?? [])), updateEnabledRulesets: both((o = {}) => turn(async () => { const on = new Set((await read())?.on ?? []); for (const x of o.disableRulesetIds ?? []) on.delete(x); for (const x of o.enableRulesetIds ?? []) if (sets.some((y) => y.id === x)) on.add(x); await apply([...on]); })),
    getAvailableStaticRuleCount: both(async () => Math.max(0, 28000 - ((await read())?.n ?? 0))), getDynamicRules: both(async (f) => (await real.get(f)).filter((x) => x.id < BASE)), getDisabledRuleIds: both(async () => []), updateStaticRules: both(async () => {}) };
  for (const x of [dnr, globalThis.browser?.declarativeNetRequest]) if (x) for (const [k, v] of Object.entries(put)) try { Object.defineProperty(x, k, { value: v, configurable: true, writable: true }); } catch {}
}
if (process.type === 'service-worker' || location.href.startsWith('chrome-extension://')) { for (const func of [standIns, blockLists]) try { contextBridge.executeInMainWorld({ func }); } catch {} }
