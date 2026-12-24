import fs from 'node:fs'; import path from 'node:path';
// What an extension asks for, in plain words. No Electron in here, so it can be tested on its own.
const WIDE = /^(<all_urls>|\*:\/\/\*\/|https?:\/\/\*\/|\*:\/\/\*:\*\/)/;
const SAY = { tabs: 'See the addresses and titles of your open tabs', cookies: 'Read and change cookies, including the ones that keep you signed in', clipboardRead: 'Read what you copy', webRequest: 'Watch the requests pages make', webRequestBlocking: 'Block or change the requests pages make', declarativeNetRequest: 'Block or change requests to websites', management: 'See your other extensions', geolocation: 'See where you are', notifications: 'Show notifications', privacy: 'Change privacy settings', proxy: 'Send your traffic through another server' };
// Chrome features that are missing here. Seen in a manifest, they mean parts of the extension may not work.
const MISSING = { nativeMessaging: 'talking to apps on this Mac', sidePanel: 'side panel', debugger: 'debugger', downloads: 'downloads', bookmarks: 'bookmarks', history: 'history', identity: 'Google sign-in for extensions', tabGroups: 'tab groups', tabCapture: 'tab capture', desktopCapture: 'screen capture', pageCapture: 'page capture', tts: 'speech', gcm: 'push messages', proxy: 'proxy settings', privacy: 'privacy settings', userScripts: 'user scripts', topSites: 'top sites', sessions: 'recently closed tabs', fontSettings: 'font settings', enterprise: 'enterprise features' };

export const hostsOf = (m) => [...new Set([...(m.host_permissions ?? []), ...(m.permissions ?? []).filter((p) => typeof p === 'string' && (p.includes('://') || p === '<all_urls>')), ...(m.content_scripts ?? []).flatMap((c) => c.matches ?? [])])].filter((h) => typeof h === 'string');
export const isWide = (m) => hostsOf(m).some((h) => WIDE.test(h));
/** Does a Chrome match pattern cover this address? */
export function covers(pattern, url) {
  try {
    const u = new URL(url); if (pattern === '<all_urls>') return /^https?:$/.test(u.protocol); const x = /^(\*|https?|file|ftp):\/\/([^/]*)(\/.*)$/.exec(pattern); if (!x) return false;
    const [, scheme, host] = x; if (scheme === '*' ? !/^https?:$/.test(u.protocol) : `${scheme}:` !== u.protocol) return false; const h = host.replace(/:(\*|\d+)$/, '');
    return h === '*' || h === u.hostname || (h.startsWith('*.') && (u.hostname === h.slice(2) || u.hostname.endsWith(h.slice(1))));
  } catch { return false; }
}
export const canRead = (m, url) => hostsOf(m).some((h) => covers(h, url));

export function readManifest(dir) {
  let m; try { m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8').replace(/^\uFEFF/, '').replace(/^\s*\/\/.*$/gm, '')); } catch { throw new Error('That folder has no readable manifest.json, so it is not an extension.'); }
  if (![2, 3].includes(m.manifest_version) || typeof m.version !== 'string' || typeof m.name !== 'string') throw new Error('This is not a Chrome extension that Portico can load.');
  if (m.theme) throw new Error('This is a theme. Portico does not use Chrome themes.'); if (m.app) throw new Error('This is a Chrome app, not an extension.'); return m;
}
/** Names can point into the extension's language files. */
export function words(dir, m, text) {
  const k = /^__MSG_(.+)__$/.exec(text ?? '')?.[1]; if (!k) return String(text ?? '');
  for (const l of ['en', 'en_US', m.default_locale]) { try { const t = JSON.parse(fs.readFileSync(path.join(dir, '_locales', String(l).replace(/[^\w-]/g, ''), 'messages.json'), 'utf8').replace(/^\uFEFF/, '')), hit = Object.entries(t).find(([x]) => x.toLowerCase() === k.toLowerCase()); if (hit) return String(hit[1].message); } catch {} } return k;
}
export function describe(dir) {
  const m = readManifest(dir), hosts = hostsOf(m), wide = isWide(m), all = [...(m.permissions ?? [])].filter((p) => typeof p === 'string'), can = [];
  const names = [...new Set(hosts.map((h) => /^[^:]+:\/\/([^/]*)/.exec(h)?.[1]?.replace(/^\*\./, '')).filter(Boolean))];
  if (wide) can.push('Read and change everything on every website, including passwords and cards when they are filled in'); else if (names.length) can.push(`Read and change what you see and type on ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}`);
  for (const p of all) if (SAY[p] && !can.includes(SAY[p])) can.push(SAY[p]);
  const lacks = [...new Set(all.map((p) => MISSING[p]).filter(Boolean))]; if (m.side_panel && !lacks.includes('side panel')) lacks.push('side panel');
  return { name: words(dir, m, m.name).slice(0, 80), about: words(dir, m, m.description).slice(0, 200), version: m.version, can, lacks, wide, reads: hosts.length > 0, options: m.options_ui?.page ?? m.options_page ?? null, manifest: m };
}
export function iconOf(dir, m) {
  const all = { ...(typeof m.icons === 'object' ? m.icons : {}) }, best = Object.keys(all).map(Number).filter(Boolean).sort((a, b) => a - b), size = best.find((n) => n >= 48) ?? best.at(-1); if (!size) return null;
  try { const f = path.join(dir, String(all[size])), b = fs.readFileSync(f); if (!f.startsWith(dir + path.sep) || b.length > 200_000) return null; const t = { '.png': 'png', '.svg': 'svg+xml', '.jpg': 'jpeg', '.webp': 'webp', '.gif': 'gif' }[path.extname(f).toLowerCase()]; return t ? `data:image/${t};base64,${b.toString('base64')}` : null; } catch { return null; }
}
