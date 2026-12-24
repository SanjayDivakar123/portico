import { EventEmitter } from 'node:events';
import { webOrigin, originIsSecure, sameSite } from './util.js';

const USER_TTL = 10 * 60_000, PENDING_TTL = 3 * 60_000, SHOWN_TTL = 5 * 60_000;

/**
 * Decides when to offer to save a login the person typed. Pages report what happened (see page.cjs); passwords stay in this
 * object's memory until the offer is answered or runs out, and never go to a log, a file or an agent.
 *   user      a name was typed and Next pressed, with no password on the page yet
 *   password  a password was sent with a button, Enter or a form
 *   leave     the page went away after a password was typed
 *   gone      the password field disappeared; failed: the page says it was wrong; still: nothing visible happened
 */
export class Offers extends EventEmitter {
  #users = new Map(); #pending = new Map(); shown = null;
  constructor({ vault, never = () => [], loading = () => false, probe = async () => null, now = Date.now, wait = 900 }) { super(); Object.assign(this, { vault, never, loading, probe, now, wait }); }

  report(tabId, origin, top, m = {}) {
    const site = webOrigin(origin); if (!site || !originIsSecure(site) || (top !== site && !sameSite(top, site))) return;
    const name = String(m.username ?? '').trim().slice(0, 300), p = this.#pending.get(tabId);
    if (m.step === 'user') { if (name) this.#users.set(tabId, { site, name, t: this.now() }); return; }
    if ((m.step === 'password' || m.step === 'leave') && typeof m.password === 'string' && m.password) {
      if (m.step === 'leave' && p?.password === m.password) p.left = true;
      else { const u = this.#users.get(tabId), known = u && this.now() - u.t < USER_TTL && sameSite(u.site, site) ? u.name : ''; this.#pending.set(tabId, { tabId, site, username: name || known, password: m.password.slice(0, 2000), t: this.now(), left: m.step === 'leave' }); }
      if (m.step === 'leave') this.#settle(tabId); return;
    }
    if (!p) return;
    if (m.step === 'gone' || m.step === 'still') { p.left = true; this.#settle(tabId); }
    if (m.step === 'failed') this.#failed(tabId);
  }
  /** The tab's main page changed, or finished loading. Redirects after a sign-in only move the moment of the offer. */
  navigated(tabId) { const p = this.#pending.get(tabId); if (p) p.left = true; }
  loaded(tabId) { if (this.#pending.get(tabId)?.left) this.#settle(tabId); }
  closed(tabId) { this.#pending.delete(tabId); this.#users.delete(tabId); if (this.shown?.tabId === tabId) this.dismiss(); }
  #failed(tabId) { const p = this.#pending.get(tabId); this.#pending.delete(tabId); if (this.shown?.tabId === tabId && (!p || this.shown.password === p.password)) this.dismiss(); }

  #settle(tabId) {
    const p = this.#pending.get(tabId); clearTimeout(p.timer);
    p.timer = setTimeout(async () => {
      if (this.#pending.get(tabId) !== p) return; if (this.now() - p.t > PENDING_TTL) return void this.#pending.delete(tabId);
      if (this.loading(tabId)) return this.#settle(tabId);
      const s = await this.probe(tabId, p.site).catch(() => null); if (this.#pending.get(tabId) !== p) return;
      if (s?.password && (s.error || s.empty)) return this.#failed(tabId); // back at the sign-in form
      this.#pending.delete(tabId); this.#show(p);
      setTimeout(async () => { if (this.shown !== p) return; const again = await this.probe(tabId, p.site).catch(() => null); if (this.shown === p && again?.password && again.error) this.dismiss(); }, this.wait * 3).unref?.();
    }, this.wait); p.timer.unref?.();
  }
  /** What saving would do: 'save', 'update', or null when it is already there. Unknown while the vault is locked. */
  #plan(o) {
    if (!this.vault.unlocked) return { act: 'save' };
    const here = this.vault.logins().filter((l) => l.origin === o.site), same = o.username ? here.find((l) => l.username.toLowerCase() === o.username.toLowerCase()) : here.length === 1 ? here[0] : null;
    if (here.some((l) => (!o.username || l.username.toLowerCase() === o.username.toLowerCase()) && this.vault.login(l.id).password === o.password)) return null;
    return same ? { act: 'update', id: same.id, username: same.username } : { act: 'save' };
  }
  #show(o) {
    if (this.never().includes(o.site) || !this.#plan(o)) return;
    clearTimeout(this.expiry); this.shown = o; this.expiry = setTimeout(() => this.shown === o && this.dismiss(), SHOWN_TTL); this.expiry.unref?.(); this.emit('change');
  }
  /** Safe to show: never the password. */
  view() { const o = this.shown; if (!o) return null; const plan = this.#plan(o); return { site: o.site, username: plan?.username || o.username, act: plan?.act ?? 'save', vault: !this.vault.exists ? 'none' : this.vault.unlocked ? 'open' : 'locked' }; }
  dismiss() { clearTimeout(this.expiry); if (!this.shown) return; this.shown = null; this.emit('change'); }
  save() {
    const o = this.shown; if (!o) return; const plan = this.#plan(o);
    if (plan) { const old = plan.id && this.vault.login(plan.id); this.vault.saveLogin({ id: plan.id, title: old?.title, origin: o.site, username: plan.username || o.username, password: o.password }); }
    this.dismiss();
  }
}
