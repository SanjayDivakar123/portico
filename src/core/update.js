import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path'; import { EventEmitter } from 'node:events';
import { execFile, spawn } from 'node:child_process'; import { promisify } from 'node:util';
import { readJson, writeJson } from './util.js';

const exec = promisify(execFile), MB = 1024 * 1024, SPARE = 300 * MB;
const DOMAIN = 'portico-update-v1\n'; // so a signature made for anything else can never pass as an update
export const signFeed = (manifest, privateKey) => { const signed = JSON.stringify(manifest); return { signed, sig: crypto.sign(null, Buffer.from(DOMAIN + signed), privateKey).toString('base64') }; };
export const isVersion = (v) => typeof v === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v);
export const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
class Refused extends Error {}
const gb = (n) => `${(n / 1e9).toFixed(1)} GB`;

/** Nothing in a feed is looked at before its signature checks out. */
export function openFeed(box, { keys, bundleId, arch, system }) {
  const good = typeof box?.signed === 'string' && typeof box.sig === 'string' && keys.some((k) => { try { return crypto.verify(null, Buffer.from(DOMAIN + box.signed), k, Buffer.from(box.sig, 'base64')); } catch { return false; } });
  if (!good) throw new Refused('The update list is not signed by Portico, so it was ignored.');
  const m = JSON.parse(box.signed);
  if (m.v !== 1 || m.id !== bundleId || m.arch !== arch || !isVersion(m.version) || m.file !== `Portico-mac-${m.version}.zip` || !Number.isSafeInteger(m.size) || m.size <= 0 || m.size > 2e9 || !Number.isSafeInteger(m.unpacked) || !/^[0-9a-f]{64}$/.test(m.sha256) || !/^[0-9a-f]{40}$/.test(m.cdhash)) throw new Refused('The update is not meant for this app.');
  if (system && isVersion(m.minSystem) && newer(m.minSystem, [...system.split('.'), 0, 0].slice(0, 3).join('.'))) throw new Refused(`Version ${m.version} needs macOS ${m.minSystem.replace(/\.0$/, '')} or newer.`);
  return m;
}

/** The app must be the exact one that was signed for: right id, right version, intact, and the signed code hash. */
export async function checkApp(app, m, team = null) {
  const plist = path.join(app, 'Contents/Info.plist'), read = async (k) => (await exec('/usr/bin/plutil', ['-extract', k, 'raw', '-o', '-', plist])).stdout.trim();
  if (!fs.lstatSync(app).isDirectory()) throw new Refused('The update is not an app.');
  if (await read('CFBundleIdentifier') !== m.id || await read('CFBundleShortVersionString') !== m.version) throw new Refused('The update is a different app or version.');
  try { await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', ...(team ? ['-R', `=anchor apple generic and certificate leaf[subject.OU] = "${team}"`] : []), app]); } catch { throw new Refused(team ? 'The update is damaged or not signed by the maker of Portico.' : 'The update is damaged.'); }
  const { stderr } = await exec('/usr/bin/codesign', ['-dvvv', app]); if (/^CDHash=([0-9a-f]{40})$/m.exec(stderr)?.[1] !== m.cdhash) throw new Refused('The update is not the one that was signed.');
}

/** Can the app be replaced where it is? */
export function placeProblem(app, home) {
  if (app.includes('/AppTranslocation/')) return 'move';
  if (app.startsWith(path.join(home, 'Downloads') + path.sep)) return 'move';
  for (const p of [path.dirname(app), app]) try { fs.accessSync(p, fs.constants.W_OK); } catch (e) { return e.code === 'EROFS' ? 'move' : 'permission'; }
  return null;
}

/*
 * Runs after the app quits, so it cannot be part of it. Swaps the two apps in one step (renamex_np), opens the new one and
 * waits for it to report that it started. If it does not, the old one is put back and opened.
 * The macOS tools it calls are part of the system. Arguments: pid, app, next, dir, version, opener, seconds, then the app's own.
 */
const HELPER = String.raw`
pid=$1 app=$2 next=$3 dir=$4 ver=$5 opener=$6 wait=$7; shift 7
say() { echo "$(date '+%F %T') $1"; }
result() { printf '{"status":"%s","version":"%s"}' "$1" "$ver" > "$dir/result.json.tmp" && mv "$dir/result.json.tmp" "$dir/result.json"; }
swap() {
  r=$(/usr/bin/osascript -l JavaScript -e 'function run(a){ObjC.bindFunction("renamex_np",["int",["char *","char *","unsigned int"]]);return $.renamex_np(a[0],a[1],2)}' "$app" "$next" 2>/dev/null)
  [ "$r" = 0 ] && return 0
  say "single-step swap not available, using two renames"
  rm -rf "$next.old"; mv "$app" "$next.old" || return 1
  if mv "$next" "$app"; then mv "$next.old" "$next"; else mv "$next.old" "$app"; return 1; fi
}
running() { ps -axo command= | grep -F "$app/Contents/MacOS/" | grep -qvF grep; }
start() { for n in 1 2 3; do if [ $# -gt 0 ]; then "$opener" "$app" --args "$@" && return 0; else "$opener" "$app" && return 0; fi; sleep 1; done; return 1; }
i=0; while kill -0 "$pid" 2>/dev/null; do sleep 0.2; i=$((i+1)); if [ $i -gt 300 ]; then say "the app did not quit"; result failed; exit 1; fi; done
rm -f "$dir/started-$ver"
if ! swap; then say "could not replace the app"; result blocked; start "$@"; exit 1; fi
say "replaced, opening $ver"; start "$@"
i=0; gone=0; ok=
while [ $i -lt $((wait*2)) ]; do
  [ -f "$dir/started-$ver" ] && { ok=1; break; }
  if running; then gone=0; else gone=$((gone+1)); [ $gone -gt 20 ] && break; fi
  sleep 0.5; i=$((i+1))
done
if [ -n "$ok" ]; then
  rm -rf "$dir/previous" "$dir/ready.json" "$dir/started-$ver"; mkdir -p "$dir/previous"; mv "$next" "$dir/previous/" 2>/dev/null || rm -rf "$next"
  result updated; say "$ver started"; exit 0
fi
say "$ver did not start, putting the old one back"
ps -axo pid=,command= | grep -F "$app/Contents/MacOS/" | grep -vF grep | awk '{print $1}' | xargs kill -9 2>/dev/null; sleep 1
swap && result rolledback; rm -rf "$next" "$dir/ready.json"; start "$@"; exit 1
`;

/** Finds, checks, downloads and installs updates. Nothing is installed, and the app never restarts, until the person asks. */
export class Updater extends EventEmitter {
  #busy = null; #box = null; #m = null;
  constructor({ dir, current, bundleId, arch, app, home, feed, keys, fetch, auto = () => true, opener = '/usr/bin/open', free = (d) => { const s = fs.statfsSync(d); return s.bavail * s.bsize; }, retry = 1500, stall = 30_000, patience = 120, system = null, team = null, disabled = null }) {
    super(); Object.assign(this, { dir, current, bundleId, arch, app, home, feed, keys, fetch, auto, opener, free, retry, stall, patience, system, team, disabled });
    const s = readJson(path.join(dir, 'state.json'), {});
    this.s = { status: 'idle', checked: s.checked ?? null, progress: 0, error: null, note: null, found: null }; this.bad = s.bad ?? null; this.place = null; // bad: a version that failed to start here
  }
  get next() { return path.join(this.dir, 'next/Portico.app'); }
  state() { return { ...this.s, current: this.current, auto: this.auto(), disabled: this.disabled, place: this.place }; }
  #set(patch) { Object.assign(this.s, patch); this.emit('change'); }
  #keep() { writeJson(path.join(this.dir, 'state.json'), { checked: this.s.checked, bad: this.bad }); }
  #open(box) { return openFeed(box, this); }

  /** Call once at start: reports how the last update went and picks up one that is already downloaded. */
  async begin() {
    if (this.disabled) return;
    this.place = placeProblem(this.app, this.home); fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.rmSync(path.join(this.dir, 'previous'), { recursive: true, force: true }); // the version before last
    const file = path.join(this.dir, 'result.json'), r = readJson(file, null); fs.rmSync(file, { force: true });
    if (r?.status === 'rolledback' && isVersion(r.version)) { this.bad = r.version; this.#keep(); this.#set({ note: `Version ${r.version} did not start, so Portico went back to ${this.current}. Nothing was lost.` }); }
    if (r?.status === 'blocked') this.#set({ note: 'macOS did not let Portico replace itself. In System Settings, open Privacy & Security, then App Management, turn on Portico and try again.' });
    if (r?.status === 'failed') this.#set({ note: 'Portico did not quit in time, so the update was not installed. Try again.' });
    const box = readJson(path.join(this.dir, 'ready.json'), null); if (!box || r?.status === 'rolledback') return this.#clean();
    // This is the first start after an update. The installer still holds the old app, so leave its files alone for now.
    if (JSON.parse(box.signed ?? '{}').version === this.current) { this.#set({ note: `Portico was updated to ${this.current}.` }); setTimeout(() => this.#clean(), 10 * 60_000).unref?.(); return; }
    try { const m = this.#open(box); if (!newer(m.version, this.current)) throw new Refused('old'); await checkApp(this.next, m, this.team); this.#box = box; this.#m = m; this.#set({ status: 'ready', found: this.#show(m) }); } catch { this.#clean(); }
  }
  /** Tells the installer that this version works. Call when the window is up. */
  started() { if (this.disabled) return; try { fs.writeFileSync(path.join(this.dir, `started-${this.current}`), '', { mode: 0o600 }); } catch {} }
  #clean() { for (const f of ['ready.json', 'next', 'next.old']) fs.rmSync(path.join(this.dir, f), { recursive: true, force: true }); }
  #show(m) { return { version: m.version, size: m.size, date: String(m.date ?? '').slice(0, 10), notes: (Array.isArray(m.notes) ? m.notes : []).slice(0, 30).map((n) => String(n).slice(0, 300)) }; }

  schedule({ first = 20_000, every = 4 * 3600_000 } = {}) { if (this.disabled) return; const go = () => { if (this.auto()) this.check().then(() => { if (this.s.error && this.s.status !== 'ready') setTimeout(go, 15 * 60_000).unref?.(); }, () => {}); }; setTimeout(go, first).unref?.(); setInterval(go, every).unref?.(); }

  /** Looks for a newer version. With automatic updates on it also downloads it. */
  check({ manual = false } = {}) {
    if (this.disabled) return Promise.reject(new Error(this.disabled));
    return this.#busy ??= this.#check(manual).finally(() => { this.#busy = null; });
  }
  async #check(manual) {
    const before = this.s.status, had = this.#m; this.place = placeProblem(this.app, this.home); this.#set({ status: 'checking', error: null, ...(manual ? { note: null } : {}) });
    try {
      const res = await this.fetch(this.feed, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`The update server answered ${res.status}.`);
      const text = await res.text(); if (text.length > 100_000) throw new Refused('The update list is not valid.');
      let box; try { box = JSON.parse(text); } catch { throw new Refused('The update list is not valid.'); }
      const m = this.#open(box); this.s.checked = Date.now(); this.#keep();
      if (!newer(m.version, this.current) || (m.version === this.bad && !manual)) { if (before === 'ready' && newer(had.version, this.current)) return this.#set({ status: 'ready' }); return this.#set({ status: 'current', found: null }); }
      if (before === 'ready' && !newer(m.version, had.version)) return this.#set({ status: 'ready' });
      this.#box = box; this.#m = m; this.#set({ status: 'available', found: this.#show(m) });
      if (this.auto() && !placeProblem(this.app, this.home)) await this.#download();
    } catch (e) { this.#fail(e, before === 'ready' && this.#m === had ? 'ready' : null); }
  }
  #fail(e, back) {
    const offline = !(e instanceof Refused) && /fetch failed|net::ERR_|ENOTFOUND|ECONN|EAI_AGAIN|terminated|timeout|aborted/i.test(`${e.message} ${e.cause?.code ?? ''} ${e.name}`);
    this.#set({ status: back ?? (this.#m && newer(this.#m.version, this.current) ? 'available' : 'idle'), error: offline ? 'The connection was lost. Portico will pick up where it stopped.' : e.message });
  }
  download() { if (this.s.status !== 'available') return Promise.resolve(); return this.#busy ??= this.#download().catch((e) => this.#fail(e)).finally(() => { this.#busy = null; }); }

  async #download() {
    const m = this.#m, part = path.join(this.dir, `${m.sha256.slice(0, 16)}.part`);
    if (placeProblem(this.app, this.home)) throw new Error('Portico cannot be updated where it is now.');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (const f of fs.readdirSync(this.dir)) if (f.endsWith('.part') && f !== path.basename(part)) fs.rmSync(path.join(this.dir, f), { force: true });
    this.#clean();
    const have = () => { try { return fs.statSync(part).size; } catch { return 0; } };
    const need = m.size - have() + m.unpacked + SPARE, free = this.free(this.dir); if (free < need) throw new Error(`Not enough free space. The update needs ${gb(need)} and this Mac has ${gb(free)}.`);
    this.#set({ status: 'downloading', progress: Math.floor((have() / m.size) * 100), error: null });
    for (let tries = 0; have() < m.size;) {
      const from = have();
      try { await this.#piece(m, part, from); } catch (e) { if (e instanceof Refused || e.code === 'ENOSPC') throw e; if (have() > from) tries = 0; if (++tries >= 5) throw e; await new Promise((r) => setTimeout(r, this.retry * tries)); }
    }
    const hash = crypto.createHash('sha256'); for await (const c of fs.createReadStream(part)) hash.update(c);
    if (have() !== m.size || hash.digest('hex') !== m.sha256) { fs.rmSync(part, { force: true }); throw new Refused('The download does not match its signature, so it was thrown away.'); }
    const box = path.dirname(this.next); fs.mkdirSync(box, { recursive: true, mode: 0o700 });
    try {
      await exec('/usr/bin/ditto', ['-x', '-k', part, box]); if (fs.readdirSync(box).join() !== 'Portico.app') throw new Refused('The update has unexpected files in it.');
      await checkApp(this.next, m, this.team);
      await exec('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', this.next]).catch(() => {}); // our own signature was checked, which is stronger than the download flag
    } catch (e) { this.#clean(); fs.rmSync(part, { force: true }); throw e; }
    fs.rmSync(part, { force: true }); writeJson(path.join(this.dir, 'ready.json'), this.#box); this.#set({ status: 'ready', progress: 100 });
  }
  async #piece(m, part, from) {
    const ctl = new AbortController(); let timer; const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), this.stall); }; alive();
    let out;
    try {
      const res = await this.fetch(`${new URL(m.file, this.feed).href}?${m.sha256.slice(0, 16)}`, { redirect: 'error', signal: ctl.signal, headers: from ? { range: `bytes=${from}-` } : {} });
      if (from && res.status === 206) { if (!(res.headers.get('content-range') ?? '').startsWith(`bytes ${from}-`)) throw new Error('The update server sent the wrong part.'); }
      else if (res.status === 200) from = 0; else throw new Error(`The update server answered ${res.status}.`);
      out = fs.openSync(part, from ? 'a' : 'w', 0o600); let n = from, pct = -1;
      for await (const c of res.body) { alive(); n += c.length; if (n > m.size) { fs.closeSync(out); out = null; fs.rmSync(part, { force: true }); throw new Refused('The download is larger than it should be, so it was thrown away.'); } fs.writeSync(out, c); const p = Math.floor((n / m.size) * 100); if (p !== pct) { pct = p; this.#set({ progress: p }); } }
      if (n < m.size) throw new Error('fetch failed: ended early');
    } finally { clearTimeout(timer); ctl.abort(); if (out != null) fs.closeSync(out); }
  }

  /** Hands over to the installer. The caller must quit the app right after this resolves. */
  async install(args = [], pid = process.pid) {
    if (this.s.status !== 'ready') throw new Error('No update is ready.');
    if (placeProblem(this.app, this.home)) throw new Error('Portico cannot be updated where it is now.');
    this.#set({ status: 'installing', error: null, note: null });
    try {
      await checkApp(this.next, this.#open(this.#box), this.team); let next = this.next;
      if (fs.statSync(path.dirname(this.app)).dev !== fs.statSync(this.dir).dev) { // another disk: only a copy beside the app can be swapped in one step
        next = path.join(path.dirname(this.app), '.Portico-update.app'); fs.rmSync(next, { recursive: true, force: true }); await exec('/usr/bin/ditto', [this.next, next]); await checkApp(next, this.#m, this.team);
      }
      const log = fs.openSync(path.join(this.dir, 'install.log'), 'a', 0o600);
      spawn('/bin/sh', ['-c', HELPER, 'portico-update', String(pid), this.app, next, this.dir, this.#m.version, this.opener, String(this.patience), ...args], { detached: true, stdio: ['ignore', log, log], cwd: '/', env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: this.home } }).unref();
      fs.closeSync(log);
    } catch (e) { this.#clean(); this.#set({ status: 'available', error: e.message }); throw e; }
  }
}
