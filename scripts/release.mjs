// Zips dist/Portico.app, signs the update list and puts both in the feed folder.
// Usage: node scripts/release.mjs --key <private key file> --out <feed folder> [--allow-older]
import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
import { signFeed, newer, isVersion, openFeed, checkApp } from '../src/core/update.js'; import { KEYS, TEAM } from '../src/core/release.js';
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? null : process.argv[i + 1]; }, run = (c, ...a) => execFileSync(c, a, { encoding: 'utf8' });
const root = path.resolve(import.meta.dirname, '..'), app = path.join(root, 'dist/Portico.app'), out = path.resolve(arg('out')), plist = (k) => run('plutil', '-extract', k, 'raw', '-o', '-', path.join(app, 'Contents/Info.plist')).trim();
const version = plist('CFBundleShortVersionString'), id = plist('CFBundleIdentifier'), notes = JSON.parse(fs.readFileSync(path.join(root, 'src/core/changes.json')))[version] ?? [], live = path.join(out, 'feed.json');
if (!isVersion(version)) throw new Error(`Bad version ${version}`); if (!notes.length) throw new Error(`No notes for ${version} in changes.json`);
if (fs.existsSync(live) && !process.argv.includes('--allow-older')) { const now = JSON.parse(JSON.parse(fs.readFileSync(live)).signed).version; if (!newer(version, now)) throw new Error(`The feed already has ${now}.`); }
const file = `Portico-mac-${version}.zip`, zip = path.join(out, file), tmp = `${zip}.tmp`; run('ditto', '-c', '-k', '--keepParent', app, tmp);
const hash = crypto.createHash('sha256'); for await (const c of fs.createReadStream(tmp)) hash.update(c);
const cdhash = /^CDHash=([0-9a-f]{40})$/m.exec(run('/bin/sh', '-c', 'codesign -dvvv "$0" 2>&1', app))[1], unpacked = +run('du', '-sk', app).split('\t')[0] * 1024;
const m = { v: 1, id, arch: process.arch, version, file, size: fs.statSync(tmp).size, unpacked, sha256: hash.digest('hex'), cdhash, minSystem: '13.0.0', date: new Date().toISOString().slice(0, 10), notes };
const box = signFeed(m, fs.readFileSync(arg('key'))); openFeed(box, { keys: KEYS, bundleId: id, arch: process.arch }); await checkApp(app, m, TEAM); run('xcrun', 'stapler', 'validate', app); // what the app itself will check
fs.renameSync(tmp, zip); fs.writeFileSync(`${live}.tmp`, JSON.stringify(box)); fs.renameSync(`${live}.tmp`, live);
console.log(JSON.stringify({ version, zip, size: m.size, sha256: m.sha256 }, null, 1));
