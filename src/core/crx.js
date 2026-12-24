import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';

// The Chrome Web Store signs every package it hands out with this key (its SHA-256, as built into Chromium).
const STORE = '61f7f2a6bfcf74cd0bc1fe2497cc9b04254c658f79f2145392867ea8366367cf';
const sha = (b) => crypto.createHash('sha256').update(b).digest(), toId = (b) => [...b.subarray(0, 16).toString('hex')].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
export const isExtensionId = (s) => /^[a-p]{32}$/.test(s);

function* fields(b) { // the few parts of protobuf that the header uses
  let i = 0; const num = () => { let n = 0, s = 1; for (;;) { if (i >= b.length || s > 2 ** 42) throw new Error('bad'); const c = b[i++]; n += (c & 127) * s; if (c < 128) return n; s *= 128; } };
  while (i < b.length) { const tag = num(), kind = tag & 7; if (kind === 0) { num(); continue; } if (kind !== 2) throw new Error('bad'); const n = num(); if (i + n > b.length) throw new Error('bad'); yield [tag >>> 3, b.subarray(i, i + n)]; i += n; }
}
/** Checks both signatures on a package: the extension's own key, which its id comes from, and the store's. Returns the zip inside. */
export function openCrx(buf, wantId, { store = STORE } = {}) {
  const bad = (why) => new Error(`This is not a genuine Chrome Web Store package (${why}).`);
  if (buf.length < 16 || buf.toString('latin1', 0, 4) !== 'Cr24' || buf.readUInt32LE(4) !== 3) throw bad('wrong format');
  const n = buf.readUInt32LE(8); if (n > 1 << 20 || 12 + n > buf.length) throw bad('wrong size'); const zip = buf.subarray(12 + n), proofs = []; let signed = null;
  try { for (const [k, v] of fields(buf.subarray(12, 12 + n))) { if (k === 10000) signed = v; else if (k === 2 || k === 3) { const p = Object.fromEntries(fields(v)); if (p[1] && p[2]) proofs.push({ key: p[1], sig: p[2] }); } } } catch { throw bad('damaged header'); }
  if (!signed) throw bad('not signed'); const id = [...fields(signed)].find(([k]) => k === 1)?.[1]; if (id?.length !== 16) throw bad('no id');
  const len = Buffer.alloc(4); len.writeUInt32LE(signed.length); const text = Buffer.concat([Buffer.from('CRX3 SignedData\0'), len, signed, zip]);
  const good = proofs.filter((p) => { try { return crypto.verify('sha256', text, { key: p.key, format: 'der', type: 'spki' }, p.sig); } catch { return false; } });
  const own = good.find((p) => sha(p.key).subarray(0, 16).equals(id)); if (!own || toId(id) !== wantId) throw bad('wrong extension');
  if (!good.some((p) => sha(p.key).toString('hex') === store)) throw bad('not signed by the store');
  return { zip, key: own.key.toString('base64') };
}
/** Unpacks into an empty folder. Refuses links, paths that lead out of it, and anything absurdly large. */
export function unzip(zip, dir, { maxBytes = 400e6, maxFiles = 30_000 } = {}) {
  let e = zip.length - 22; while (e >= 0 && zip.readUInt32LE(e) !== 0x06054b50) e--; if (e < 0) throw new Error('The package is damaged.');
  let at = zip.readUInt32LE(e + 16), total = 0; const count = zip.readUInt16LE(e + 10); if (count > maxFiles) throw new Error('The package has too many files.');
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('The package is damaged.'); const how = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), full = zip.readUInt32LE(at + 24), a = zip.readUInt16LE(at + 28), b = zip.readUInt16LE(at + 30), c = zip.readUInt16LE(at + 32), mode = zip.readUInt32LE(at + 38) >>> 16, local = zip.readUInt32LE(at + 42), name = zip.toString('utf8', at + 46, at + 46 + a); at += 46 + a + b + c;
    if (name.startsWith('_metadata/')) continue; // Chrome's own bookkeeping; an unpacked extension may not have it
    const parts = name.split('/'); if (!name || name.includes('\\') || name.includes('\0') || name.startsWith('/') || parts.includes('..') || (mode & 0xf000) === 0xa000) throw new Error('The package has unsafe file names.');
    const out = path.join(dir, ...parts); if (!out.startsWith(dir + path.sep)) throw new Error('The package has unsafe file names.'); if (name.endsWith('/')) { fs.mkdirSync(out, { recursive: true }); continue; }
    if ((total += full) > maxBytes) throw new Error('The package is too large.'); const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28), raw = zip.subarray(from, from + size), data = how === 0 ? raw : how === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: full + 1 }) : null;
    if (!data || data.length !== full) throw new Error('The package is damaged.'); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, data);
  }
}
