// Made-up profiles for each supported browser. Nothing here comes from a real one.
import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process'; import { DatabaseSync } from 'node:sqlite';
const AS = 'Library/Application Support', put = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof d === 'string' || Buffer.isBuffer(d) ? d : JSON.stringify(d)); };
const chromeTime = (ms) => (BigInt(ms) + 11644473600000n) * 1000n;
export const NOW = Date.now() - 3600_000;

const i32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((x, i) => b.writeInt32LE(x, i * 4)); return b; };
const pad = (b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
const cmd = (id, payload) => { const h = Buffer.alloc(3); h.writeUInt16LE(payload.length + 1); h[2] = id; return Buffer.concat([h, payload]); };
const nav = (tab, index, url, title) => { const u = Buffer.from(url), t = Buffer.from(title, 'utf16le'), p = Buffer.concat([i32(tab, index, u.length), pad(u), i32(title.length), pad(t), i32(0, 0)]); return cmd(6, Buffer.concat([i32(p.length), p])); };
export const snssFile = () => Buffer.concat([Buffer.from('SNSS'), i32(3), cmd(0, i32(1, 10)), cmd(2, i32(10, 1)), nav(10, 0, 'https://old.example/', 'Old'), nav(10, 1, 'https://open.example/page', 'Open page é'), cmd(7, i32(10, 1)),
  cmd(0, i32(1, 11)), cmd(2, i32(11, 0)), nav(11, 0, 'https://pinned.example/', 'Pinned'), cmd(12, Buffer.concat([i32(11), Buffer.from([1, 0, 0, 0])])), cmd(0, i32(1, 12)), nav(12, 0, 'https://closed.example/', 'Closed'), cmd(16, Buffer.concat([i32(12, 0), Buffer.alloc(8)])),
  cmd(0, i32(1, 13)), cmd(2, i32(13, 2)), nav(13, 0, 'chrome://settings', 'Settings'), cmd(0, i32(2, 14)), nav(14, 0, 'https://closed-window.example/', 'W'), cmd(17, Buffer.concat([i32(2, 0), Buffer.alloc(8)])), Buffer.from([9, 0, 6, 1])]);

/** A small LZ4 encoder that does use matches, so the reader is tested on both kinds of data. */
export function mozLz4File(obj) {
  const src = Buffer.from(JSON.stringify(obj)), out = [], len = (n) => { const r = []; for (n -= 15; n >= 255; n -= 255) r.push(255); r.push(n); return r; }; let i = 0, from = 0; const seen = new Map();
  const emit = (lits, off, m) => { const t = (Math.min(15, lits.length) << 4) | (m ? Math.min(15, m - 4) : 0); out.push(t); if (lits.length >= 15) out.push(...len(lits.length)); out.push(...lits); if (m) { out.push(off & 255, off >> 8); if (m - 4 >= 15) out.push(...len(m - 4)); } };
  while (i < src.length - 12) { const k = src.toString('latin1', i, i + 4), p = seen.get(k); seen.set(k, i); if (p !== undefined && i - p < 65535) { let m = 4; while (i + m < src.length - 5 && src[p + m] === src[i + m]) m++; emit([...src.subarray(from, i)], i - p, m); i += m; from = i; } else i++; }
  emit([...src.subarray(from)], 0, 0); const h = Buffer.alloc(12); h.write('mozLz40\0', 'latin1'); h.writeUInt32LE(src.length, 8); return Buffer.concat([h, Buffer.from(out)]);
}

const manifest = (name, more = {}) => ({ manifest_version: 3, name, version: '1.0', ...more });
export function chromiumProfile(root, tag, { sessions = true, wal = false } = {}) {
  put(path.join(root, 'Bookmarks'), { roots: { bookmark_bar: { type: 'folder', name: 'Bookmarks bar', children: [{ type: 'url', name: `${tag} bar`, url: `https://${tag}.example/bar` }, { type: 'folder', name: 'Work', children: [{ type: 'folder', name: 'Design', children: [{ type: 'url', name: 'Deep', url: `https://${tag}.example/deep` }] }] }, { type: 'url', name: 'Script', url: 'javascript:alert(1)' }] }, other: { type: 'folder', name: 'Other', children: [{ type: 'url', name: 'Other one', url: `https://${tag}.example/other` }] }, synced: { type: 'folder', children: [] } } });
  const db = new DatabaseSync(path.join(root, 'History')); if (wal) db.exec('PRAGMA journal_mode=WAL');
  db.exec('CREATE TABLE urls(id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, typed_count INTEGER, last_visit_time INTEGER, hidden INTEGER)');
  const add = db.prepare('INSERT INTO urls(url,title,visit_count,typed_count,last_visit_time,hidden) VALUES (?,?,?,0,?,?)');
  add.run(`https://${tag}.example/visited`, 'Visited', 7, chromeTime(NOW), 0); add.run(`https://${tag}.example/hidden`, 'Hidden', 1, chromeTime(NOW), 1); add.run('chrome://version', 'Version', 1, chromeTime(NOW), 0);
  if (!wal) db.close(); // left open: the browser is "running" and its newest rows are only in the -wal file
  if (sessions) { put(path.join(root, 'Sessions/Session_13300000000000001'), snssFile()); put(path.join(root, 'Sessions/Session_13300000000000000'), 'junk'); }
  put(path.join(root, 'Preferences'), { extensions: { settings: { ['a'.repeat(32)]: { state: 1, from_webstore: true }, ['c'.repeat(32)]: { from_webstore: false } } } });
  put(path.join(root, 'Extensions', 'a'.repeat(32), '1.0_0/manifest.json'), manifest('__MSG_appName__', { default_locale: 'en' })); put(path.join(root, 'Extensions', 'a'.repeat(32), '1.0_0/_locales/en/messages.json'), { appname: { message: 'Nice Blocker' } });
  put(path.join(root, 'Extensions', 'b'.repeat(32), '2.0_0/manifest.json'), manifest('A theme', { theme: {} })); put(path.join(root, 'Extensions', 'c'.repeat(32), '1.0_0/manifest.json'), manifest('Side loaded'));
  put(path.join(root, 'Login Data'), 'SECRET-LOGIN-DATA'); put(path.join(root, 'Cookies'), 'SECRET-COOKIES');
  return db;
}
export function arcSidebar(file) {
  const tab = (id, parentID, url, savedTitle, title = null) => [id, { id, parentID, title, childrenIds: [], data: { tab: { savedURL: url, savedTitle, timeLastActiveAt: 0 } } }], box = (id, kids, more = { itemContainer: { containerType: {} } }, title = null, parentID = null) => [id, { id, parentID, title, childrenIds: kids, data: more }];
  put(file, { version: 1, sidebar: { containers: [{ global: {} }, {
    spaces: ['S1', { id: 'S1', title: 'Personal', profile: { default: true }, containerIDs: ['unpinned', 'U1', 'pinned', 'P1'] }, 'S2', { id: 'S2', title: 'Client work', profile: { custom: { _0: { directoryBasename: 'Profile 1', machineID: 'x' } } }, containerIDs: ['pinned', 'P2', 'unpinned', 'U2'] }, 'S3', { id: 'S3', title: 'Empty one', profile: { default: true }, containerIDs: ['pinned', 'P3', 'unpinned', 'U3'] }],
    items: [...box('P1', ['T1', 'F1', 'X1']), ...tab('T1', 'P1', 'https://mail.example/', 'Mail', 'My mail'), ...box('F1', ['T2', 'F2'], { list: {} }, 'Reading', 'P1'), ...tab('T2', 'F1', 'https://news.example/', 'News'), ...box('F2', ['T3'], { list: {} }, 'Later', 'F1'), ...tab('T3', 'F2', 'https://later.example/', 'Later page'),
      ...box('X1', ['T4', 'T5'], { splitView: { layoutOrientation: 'horizontal' } }, null, 'P1'), ...tab('T4', 'X1', 'https://left.example/', 'Left'), ...tab('T5', 'X1', 'https://right.example/', 'Right'), ...box('U1', ['T6', 'T7']), ...tab('T6', 'U1', 'https://today.example/', 'Today'), ...tab('T7', 'U1', 'arc://settings', 'Settings'),
      ...box('P2', ['T8']), ...tab('T8', 'P2', 'https://client.example/', 'Client'), ...box('U2', []), ...box('P3', []), ...box('U3', []), ...box('FAV', ['T9']), ...tab('T9', 'FAV', 'https://favorite.example/', 'Favorite')],
    topAppsContainerIDs: [{ default: true }, 'FAV', { custom: { _0: { directoryBasename: 'Profile 1' } } }, 'NONE'] }] } });
}
export function firefoxProfile(dir) {
  const root = path.join(dir, 'Profiles/abc.default-release'); fs.mkdirSync(root, { recursive: true });
  put(path.join(dir, 'profiles.ini'), '[Install1]\nDefault=Profiles/abc.default-release\n\n[Profile1]\nName=empty\nIsRelative=1\nPath=Profiles/none\n\n[Profile0]\nName=default-release\nIsRelative=1\nPath=Profiles/abc.default-release\nDefault=1\n');
  const db = new DatabaseSync(path.join(root, 'places.sqlite')); db.exec(`CREATE TABLE moz_places(id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, hidden INTEGER, last_visit_date INTEGER); CREATE TABLE moz_bookmarks(id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, guid TEXT);
    INSERT INTO moz_places VALUES (1,'https://fox.example/','Fox',4,0,${BigInt(NOW) * 1000n}),(2,'https://fox.example/saved','Saved',0,0,NULL),(3,'place:sort=8','Recent',0,0,NULL);
    INSERT INTO moz_bookmarks VALUES (1,2,NULL,0,0,'','root________'),(2,2,NULL,1,0,'menu','menu________'),(3,2,NULL,1,1,'toolbar','toolbar_____'),(4,2,NULL,1,2,'tags','tags________'),(5,2,NULL,3,0,'Recipes','aaaaaaaaaaaa'),(6,1,1,3,1,'Fox home','bbbbbbbbbbbb'),(7,1,2,5,0,'Soup','cccccccccccc'),(8,2,NULL,4,0,'tagname','dddddddddddd'),(9,1,1,8,0,NULL,'eeeeeeeeeeee'),(10,1,3,3,2,'Recent tags','ffffffffffff');`); db.close();
  put(path.join(root, 'sessionstore-backups/recovery.jsonlz4'), mozLz4File({ version: ['sessionrestore', 1], windows: [{ tabs: [{ entries: [{ url: 'https://fox.example/first', title: 'First' }, { url: 'https://fox.example/second', title: 'Second' }], index: 2 }, { entries: [{ url: 'https://fox.example/pin', title: 'Pin' }], index: 1, pinned: true }, { entries: [{ url: 'about:config', title: 'Config' }], index: 1 }] }] }));
  put(path.join(root, 'extensions.json'), { addons: [{ id: 'ublock@example', type: 'extension', location: 'app-profile', active: true, defaultLocale: { name: 'Fox Blocker' } }, { id: 'theme@x', type: 'theme', location: 'app-profile' }, { id: 'sys@x', type: 'extension', location: 'app-builtin' }] });
  put(path.join(root, 'logins.json'), 'SECRET-LOGIN-DATA');
}
export function safariProfile(home) {
  const root = path.join(home, 'Library/Safari'); fs.mkdirSync(root, { recursive: true }); const f = path.join(root, 'Bookmarks.plist');
  const leaf = (t, u) => `<dict><key>WebBookmarkType</key><string>WebBookmarkTypeLeaf</string><key>URLString</key><string>${u}</string><key>URIDictionary</key><dict><key>title</key><string>${t}</string></dict><key>When</key><date>2026-01-02T03:04:05Z</date><key>Blob</key><data>AAEC</data><key>N</key><real>1.5</real></dict>`, list = (t, kids) => `<dict><key>Title</key><string>${t}</string><key>WebBookmarkType</key><string>WebBookmarkTypeList</string><key>Children</key><array>${kids}</array></dict>`;
  fs.writeFileSync(f, `<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Children</key><array>${list('BookmarksBar', leaf('Compass ★ page', 'https://compass.example/') + list('Trips', leaf('Lisbon', 'https://lisbon.example/')))}${list('com.apple.ReadingList', leaf('Long read', 'https://read.example/'))}</array></dict></plist>`); execFileSync('plutil', ['-convert', 'binary1', f]);
  const db = new DatabaseSync(path.join(root, 'History.db')); db.exec(`CREATE TABLE history_items(id INTEGER PRIMARY KEY, url TEXT, visit_count INTEGER); CREATE TABLE history_visits(id INTEGER PRIMARY KEY, history_item INTEGER, visit_time REAL, title TEXT); INSERT INTO history_items VALUES (1,'https://compass.example/',3); INSERT INTO history_visits VALUES (1,1,${NOW / 1000 - 978307200 - 50},'Older'),(2,1,${NOW / 1000 - 978307200},'Compass');`); db.close();
  const tabs = path.join(home, 'Library/Containers/com.apple.Safari/Data/Library/Safari/SafariTabs.db'); fs.mkdirSync(path.dirname(tabs), { recursive: true });
  const t = new DatabaseSync(tabs); t.exec("CREATE TABLE bookmarks(id INTEGER PRIMARY KEY, parent INTEGER, order_index INTEGER, title TEXT, url TEXT); INSERT INTO bookmarks VALUES (1,0,0,'Local',NULL),(2,1,0,'Tab one','https://tab-one.example/');"); t.close();
}
/** A whole fake home folder with every supported browser in it. */
export function fakeHome(home) {
  const open = [], at = (d) => path.join(home, AS, d);
  for (const [dir, tag] of [['Google/Chrome', 'chrome'], ['Microsoft Edge', 'edge'], ['BraveSoftware/Brave-Browser', 'brave'], ['Vivaldi', 'vivaldi'], ['Chromium', 'chromium'], ['Arc/User Data', 'arc']]) {
    fs.mkdirSync(path.join(at(dir), 'Default'), { recursive: true }); put(path.join(at(dir), 'Local State'), { profile: { info_cache: { Default: { name: 'Person 1' }, 'Profile 1': { name: 'Work' } } } }); open.push(chromiumProfile(path.join(at(dir), 'Default'), tag, { wal: tag === 'chrome' }));
    if (['chrome', 'arc'].includes(tag)) { fs.mkdirSync(path.join(at(dir), 'Profile 1'), { recursive: true }); chromiumProfile(path.join(at(dir), 'Profile 1'), `${tag}-work`); }
  }
  fs.mkdirSync(at('com.operasoftware.Opera'), { recursive: true }); chromiumProfile(at('com.operasoftware.Opera'), 'opera'); fs.symlinkSync('host-123', path.join(at('Google/Chrome'), 'SingletonLock'));
  arcSidebar(path.join(at('Arc'), 'StorableSidebar.json')); firefoxProfile(at('Firefox')); safariProfile(home);
  return () => { try { open[0].close(); } catch {} };
}
