// Tiny real app bundles, signed like the real one, for testing updates.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { execFileSync } from 'node:child_process';
import { BUNDLE_ID } from '../src/core/release.js';
export const ID = BUNDLE_ID;

/** A tiny real app: it says it started, unless it is broken, and keeps running for a moment. */
export function make(dir, version, { id = ID, broken = false, pad = 0 } = {}) {
  const app = path.join(dir, 'Portico.app'), c = path.join(app, 'Contents'); fs.mkdirSync(path.join(c, 'MacOS'), { recursive: true }); fs.mkdirSync(path.join(c, 'Resources'));
  fs.writeFileSync(path.join(c, 'Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleExecutable</key><string>Portico</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
  fs.writeFileSync(path.join(c, 'Resources/pad'), crypto.randomBytes(pad)); fs.writeFileSync(path.join(c, 'MacOS/Portico'), `#!/bin/sh\necho "${version} $*" >> "$UPD/runs"\n${broken ? 'exit 1' : `touch "$UPD/started-${version}"; sleep 1`}\n`, { mode: 0o755 });
  execFileSync('codesign', ['--force', '--sign', '-', app], { stdio: 'ignore' }); return app;
}
export function pack(dir, version, o = {}) {
  const box = fs.mkdtempSync(path.join(dir, 'b-')), app = make(box, version, o), file = `Portico-mac-${version}.zip`, zip = path.join(dir, file); execFileSync('ditto', ['-c', '-k', '--keepParent', app, zip]); const b = fs.readFileSync(zip);
  const d = execFileSync('sh', ['-c', 'codesign -dvvv "$0" 2>&1', app], { encoding: 'utf8' });
  return { v: 1, id: ID, arch: 'arm64', version, file, size: b.length, unpacked: 50_000, sha256: crypto.createHash('sha256').update(b).digest('hex'), cdhash: /^CDHash=(\w+)/m.exec(d)[1], notes: ['Better'] };
}
