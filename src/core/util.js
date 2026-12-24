import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const id = (prefix) => prefix + crypto.randomBytes(5).toString('hex');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    // Keep a damaged file for the user instead of silently overwriting it.
    try { fs.renameSync(file, `${file}.damaged-${Date.now()}`); } catch {}
    return fallback;
  }
}

/** Atomic, owner-only write. */
export function writeFile(file, data) {
  for (let n = 1; ; n++) {
    const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.new`; // not .tmp: cleaners delete those while they are in use
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(tmp, data, { mode: 0o600 });
      fs.renameSync(tmp, file); return;
    } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} if (n >= 3) throw e; }
  }
}
export const writeJson = (file, obj) => writeFile(file, JSON.stringify(obj, null, 1));

/** An error whose message is safe to show to an agent. */
export class AgentError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export function webOrigin(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch { return null; }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Secrets may only go to https pages, or to plain http on this machine (local development). */
export function originIsSecure(origin) {
  try {
    const u = new URL(origin);
    return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname));
  } catch { return false; }
}

/** Same owner, going by the registrable part of the name. Errs on the side of "no" for names like shop.co.uk. */
export function sameSite(a, b) {
  try {
    const [x, y] = [new URL(a), new URL(b)]; if (x.hostname === y.hostname) return true; if (x.protocol !== y.protocol || [x, y].some((u) => /^[\d.]+$|^\[|^[^.]+$/.test(u.hostname))) return false;
    const p = x.hostname.split('.'), q = y.hostname.split('.'), n = p.at(-1).length === 2 && (p.at(-2)?.length ?? 0) <= 3 ? 3 : SHARED.test(x.hostname) ? 3 : 2;
    return p.length >= n && q.length >= n && p.slice(-n).join('.') === q.slice(-n).join('.');
  } catch { return false; }
}
const SHARED = /\.(github\.io|gitlab\.io|vercel\.app|netlify\.app|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|herokuapp\.com|blogspot\.com|myshopify\.com|appspot\.com|azurewebsites\.net|cloudfront\.net|amazonaws\.com|onrender\.com|fly\.dev|replit\.app|glitch\.me|wordpress\.com|wixsite\.com|webflow\.io|ngrok\.io|ngrok-free\.app|trycloudflare\.com|ts\.net|uk\.com|us\.com|eu\.com)$/;
