/** Readers for other browsers' file formats. All input is untrusted: bad data throws or is skipped, never executed. */

/** Mozilla's .jsonlz4: magic, size, one LZ4 block. */
export function mozLz4(buf) {
  if (buf.subarray(0, 8).toString('latin1') !== 'mozLz40\0') throw new Error('Not a Firefox session file.');
  const size = buf.readUInt32LE(8); if (size > 512 * 1024 * 1024) throw new Error('Session file is too large.');
  const out = Buffer.alloc(size); let i = 12, o = 0;
  while (i < buf.length) {
    const token = buf[i++]; let lit = token >> 4;
    if (lit === 15) for (let b = 255; b === 255;) { b = buf[i++]; lit += b; }
    if (i + lit > buf.length || o + lit > size) throw new Error('Damaged session file.');
    buf.copy(out, o, i, i + lit); i += lit; o += lit; if (i >= buf.length) break;
    const off = buf.readUInt16LE(i); i += 2; let len = (token & 15) + 4;
    if ((token & 15) === 15) for (let b = 255; b === 255;) { b = buf[i++]; len += b; }
    if (!off || off > o || o + len > size) throw new Error('Damaged session file.');
    for (let n = 0; n < len; n++, o++) out[o] = out[o - off];
  }
  return JSON.parse(out.subarray(0, o).toString('utf8'));
}

/** Chromium's session log: a list of commands. Returns the tabs that were open at the end. */
export function snss(buf) {
  if (buf.subarray(0, 4).toString('latin1') !== 'SNSS') throw new Error('Not a session file.');
  if (![1, 3].includes(buf.readInt32LE(4))) throw new Error('This session file is encrypted or too new.');
  const tabs = new Map(), closedWin = new Set(), tab = (i) => { let t = tabs.get(i); if (!t) tabs.set(i, t = { nav: new Map(), sel: 0, order: 0, win: 0, pinned: false }); return t; };
  for (let at = 8; at + 2 <= buf.length;) {
    const n = buf.readUInt16LE(at); at += 2; if (!n || at + n > buf.length) break;
    const cmd = buf[at], p = buf.subarray(at + 1, at + n); at += n;
    try {
      if (cmd === 0) tab(p.readInt32LE(4)).win = p.readInt32LE(0);
      else if (cmd === 2) tab(p.readInt32LE(0)).order = p.readInt32LE(4);
      else if (cmd === 6) {
        let q = 4; const int = () => { const v = p.readInt32LE(q); q += 4; return v; }, bytes = (len) => { if (len < 0 || q + len > p.length) throw new Error('short'); const b = p.subarray(q, q + len); q += (len + 3) & ~3; return b; };
        const id = int(), index = int(), url = bytes(int()).toString('utf8'); let title = ''; try { title = bytes(int() * 2).toString('utf16le'); } catch {}
        tab(id).nav.set(index, { url, title }); tab(id).sel = index;
      } else if (cmd === 7) tab(p.readInt32LE(0)).sel = p.readInt32LE(4);
      else if (cmd === 12) tab(p.readInt32LE(0)).pinned = !!p[4];
      else if (cmd === 16) tabs.delete(p.readInt32LE(0));
      else if (cmd === 17) closedWin.add(p.readInt32LE(0));
    } catch { /* one bad entry does not spoil the rest */ }
  }
  return [...tabs.values()].filter((t) => !closedWin.has(t.win)).sort((a, b) => a.win - b.win || a.order - b.order)
    .map((t) => { const e = t.nav.get(t.sel) ?? [...t.nav.values()].at(-1); return e && { ...e, pinned: t.pinned }; }).filter(Boolean);
}

/** Apple's binary property list. Dates come back as numbers (seconds since 2001), data as Buffers. */
export function bplist(buf) {
  if (buf.subarray(0, 8).toString('latin1') !== 'bplist00') throw new Error('Not a binary property list.');
  const t = buf.length - 32, offSize = buf[t + 6], refSize = buf[t + 7], count = Number(buf.readBigUInt64BE(t + 8)), top = Number(buf.readBigUInt64BE(t + 16)), table = Number(buf.readBigUInt64BE(t + 24));
  const uint = (at, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + buf[at + i]; return v; };
  const read = (ref, depth) => {
    if (ref >= count || depth > 200) throw new Error('Damaged property list.');
    let at = uint(table + ref * offSize, offSize); const m = buf[at++], kind = m >> 4; let n = m & 15;
    if (kind === 0) return n === 9 ? true : n === 8 ? false : null;
    if (kind === 1) return uint(at, 2 ** n);
    if (kind === 2) return n === 2 ? buf.readFloatBE(at) : buf.readDoubleBE(at);
    if (kind === 3) return buf.readDoubleBE(at);
    if (kind === 8) return uint(at, n + 1);
    if (n === 15) { const s = 2 ** (buf[at] & 15); n = uint(at + 1, s); at += 1 + s; }
    if (n > buf.length) throw new Error('Damaged property list.');
    if (kind === 4) return buf.subarray(at, at + n);
    if (kind === 5) return buf.toString('latin1', at, at + n);
    if (kind === 6) return Buffer.from(buf.subarray(at, at + n * 2)).swap16().toString('utf16le');
    const ref2 = (i) => read(uint(at + i * refSize, refSize), depth + 1);
    if (kind === 10 || kind === 12) return Array.from({ length: n }, (_, i) => ref2(i));
    if (kind === 13) return Object.fromEntries(Array.from({ length: n }, (_, i) => [String(ref2(i)), ref2(i + n)]));
    throw new Error('Damaged property list.');
  };
  return read(top, 0);
}
