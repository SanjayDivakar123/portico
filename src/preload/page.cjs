// Runs in every page, in an isolated world the page cannot see or change.
// Does nothing until the main process sends an operation.
const { ipcRenderer } = require('electron');

const refs = new Map(), ids = new WeakMap(); let counter = 0;
const guarded = new Set(); // WeakRefs to fields filled from the vault; never read back
const isGuarded = (el) => [...guarded].some((r) => r.deref() === el);
const refOf = (el) => { let r = ids.get(el); if (!r) { r = `e${++counter}`; ids.set(el, r); refs.set(r, new WeakRef(el)); } return r; };
const get = (r) => { const el = refs.get(String(r).replace(/[[\]]/g, ''))?.deref(); if (!el?.isConnected) throw new Error('That ref is out of date. Read the page again.'); return el; };
const squash = (s, n = 200) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };
const win = (el) => el.ownerDocument.defaultView;
const secretField = (el) => el.type === 'password' || isGuarded(el) || /\bcc-/.test(el.autocomplete || '') || cardField(el) !== null;

const visible = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: false });
const ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton']);
function role(el) {
  const r = el.getAttribute('role');
  if (r && ROLES.has(r)) return r;
  switch (el.localName) {
    case 'a': return el.hasAttribute('href') ? 'link' : null;
    case 'button': case 'summary': return 'button';
    case 'select': return 'dropdown';
    case 'textarea': return 'textbox';
    case 'input': return { checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button', image: 'button', range: 'slider', file: 'file picker', hidden: null }[el.type] ?? (el.type === 'hidden' ? null : el.type === 'password' ? 'password field' : 'textbox');
  }
  if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'textbox';
  if (el.hasAttribute('onclick')) return 'button';
  return null;
}
// A label's own words, without the text of the control inside it.
const labelText = (l) => [...l.childNodes].map((n) => (n.nodeType === 3 ? n.data : n.nodeType === 1 && !/^(select|textarea|input|script|style)$/.test(n.localName) ? labelText(n) : '')).join(' ');
function label(el) {
  const by = el.getAttribute('aria-labelledby');
  const t = (by && by.split(/\s+/).map((i) => el.getRootNode().getElementById?.(i)?.textContent ?? '').join(' ')) || el.getAttribute('aria-label')
    || (el.labels?.length && [...el.labels].map(labelText).join(' ')) || (['input', 'select', 'textarea'].includes(el.localName) ? '' : el.innerText)
    || el.getAttribute('placeholder') || el.getAttribute('title') || el.querySelector?.('img[alt]')?.alt || (['submit', 'button', 'reset'].includes(el.type) ? el.value : '') || el.name || '';
  return squash(t);
}
function describe(el, r) {
  let s = `[${refOf(el)}] ${r} "${label(el)}"`;
  if (el.localName === 'a') { try { const u = new URL(el.href); s += ` -> ${squash(u.origin === location.origin ? u.pathname + u.search : u.href, 150)}`; } catch {} }
  if (r === 'dropdown') s += secretField(el) ? ' = (hidden)' : ` = "${squash(el.selectedOptions[0]?.text)}" (options: ${[...el.options].slice(0, 30).map((o) => squash(o.text, 40)).join(' | ')})`;
  else if (['input', 'textarea'].includes(el.localName) && /textbox|password|slider|combobox|searchbox|spin/.test(r)) s += secretField(el) ? (el.value ? ' = (hidden)' : ' (empty)') : el.value ? ` = "${squash(el.value)}"` : ' (empty)';
  if (el.checked || el.getAttribute('aria-checked') === 'true') s += ' (checked)';
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') s += ' (disabled)';
  if (el.getAttribute('aria-expanded')) s += el.getAttribute('aria-expanded') === 'true' ? ' (open)' : ' (closed)';
  return s;
}
const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'head', 'meta', 'link']);
function readPage() {
  const lines = []; let buf = ''; let nodes = 0;
  const flush = (p = '') => { const t = buf.replace(/\s+/g, ' ').trim(); if (t) lines.push(p + t); buf = ''; };
  const walk = (node) => {
    if (++nodes > 60000 || lines.length > 6000) return;
    if (node.nodeType === 3) { buf += node.data; return; }
    if (node.nodeType !== 1) { if (node.nodeType === 11 || node.nodeType === 9) node.childNodes.forEach(walk); return; }
    const n = node.localName;
    if (SKIP.has(n)) return;
    if (n !== 'body' && !visible(node) && getComputedStyle(node).display !== 'contents') return;
    const r = role(node);
    if (r) { flush(); lines.push(describe(node, r)); return; }
    if (n === 'iframe') { flush(); let d = null; try { d = node.contentDocument; } catch {} if (d?.body) walk(d.body); else lines.push(`(embedded page from ${squash(node.src || 'unknown', 100)}: not readable)`); return; }
    if (n === 'img') { if (node.alt) buf += ` (image: ${squash(node.alt, 100)}) `; return; }
    const block = !/^inline/.test(getComputedStyle(node).display);
    if (block) flush();
    if (n === 'br') { flush(); return; }
    (node.shadowRoot ?? node).childNodes.forEach(walk);
    if (n === 'slot') node.assignedNodes().forEach(walk);
    if (block) flush(/^h[1-6]$/.test(n) ? `${'#'.repeat(+n[1])} ` : n === 'li' ? '- ' : '');
    else if (n === 'td' || n === 'th') buf += ' | ';
  };
  if (document.body) walk(document.body);
  flush();
  return { title: document.title, url: location.href, text: lines.join('\n') };
}

/** Centre of an element in top-frame coordinates, after scrolling it into view. */
async function locate(r) {
  const el = get(r);
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  await new Promise((f) => setTimeout(f, 60));
  if (el.disabled) throw new Error('That element is disabled.');
  const rects = [...el.getClientRects()].filter((q) => q.width > 0 && q.height > 0);
  const b = rects[0] ?? el.getBoundingClientRect();
  let x = b.left + b.width / 2, y = b.top + b.height / 2;
  let hit = el.getRootNode().elementFromPoint?.(x, y);
  const ok = !!hit && (el.contains(hit) || hit.contains(el) || [...(el.labels ?? [])].some((l) => l.contains(hit)));
  for (let w = win(el); w !== window; w = w.parent) { const f = w.frameElement.getBoundingClientRect(); x += f.left + w.frameElement.clientLeft; y += f.top + w.frameElement.clientTop; }
  return { x, y, ok: ok && b.width > 0, label: label(el), file: el.type === 'file' };
}
const setValue = (el, v) => {
  const w = win(el), proto = { input: w.HTMLInputElement, textarea: w.HTMLTextAreaElement, select: w.HTMLSelectElement }[el.localName].prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
  el.dispatchEvent(new w.Event('input', { bubbles: true, composed: true })); el.dispatchEvent(new w.Event('change', { bubbles: true }));
};
function type({ ref, text, append }) {
  const el = get(ref);
  el.scrollIntoView({ block: 'center', behavior: 'instant' }); el.focus({ preventScroll: true });
  if (el.disabled || el.readOnly) throw new Error('That field cannot be edited.');
  const native = ['input', 'textarea'].includes(el.localName);
  if (!native && !el.isContentEditable) throw new Error('That element is not a text field.');
  if (native && ['checkbox', 'radio', 'file', 'submit', 'button'].includes(el.type)) throw new Error('That element does not take text.');
  if (native && /^(date|time|month|week|datetime-local|color|range|number)$/.test(el.type)) { setValue(el, text); wrote(el, 'agent'); return true; }
  const doc = el.ownerDocument;
  if (native) { if (append) { try { el.setSelectionRange(el.value.length, el.value.length); } catch {} } else el.select(); }
  else { const s = doc.getSelection(); s.selectAllChildren(el); if (append) s.collapseToEnd(); }
  const want = native ? (append ? el.value : '') + text : null;
  agentTyping = true; try { if (text === '') doc.execCommand('delete'); else doc.execCommand('insertText', false, text); } finally { agentTyping = false; }
  if (native && want && el.value === '') setValue(el, want); if (native) wrote(el, 'agent'); // editing command refused by the page
  return true;
}
function select({ ref, option }) {
  const el = get(ref);
  if (el.localName !== 'select') throw new Error('That is not a drop-down. Click it and read the page instead.');
  const o = [...el.options].find((x) => x.text.trim() === option || x.value === option) ?? [...el.options].find((x) => x.text.toLowerCase().includes(option.toLowerCase()));
  if (!o) throw new Error('No such option.');
  setValue(el, o.value); return o.text.trim();
}

// ---- filling from the vault
const deep = (root, out = []) => { for (const el of root.querySelectorAll('*')) { if (['input', 'select'].includes(el.localName)) out.push(el); if (el.shadowRoot) deep(el.shadowRoot, out); } return out; };
const fields = () => deep(document).filter((e) => visible(e) && !e.disabled && !e.readOnly);
function cardField(el) {
  const ac = el.autocomplete || '';
  const m = /\bcc-(number|exp-month|exp-year|exp|csc|name)\b/.exec(ac);
  if (m) return m[1];
  if (el.localName !== 'input' || !/^(text|tel|number|password)$/.test(el.type)) return null;
  const h = `${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('aria-label') ?? ''} ${el.dataset.fieldtype ?? ''} ${el.dataset.elementsStableFieldName ?? ''}`.toLowerCase();
  if (/card.?(number|no\b|num)|cc.?num/.test(h)) return 'number';
  if (/\b(cvc|cvv|csc)\d?\b|security.?code|card.?code/.test(h)) return 'csc';
  if (/exp/.test(h) && /card|cc|mm|exp(iry|iration|\b)/.test(h)) return /month|mm\s*$/.test(h) && !/yy/.test(h) ? 'exp-month' : /year/.test(h) && !/mm/.test(h) ? 'exp-year' : 'exp';
  if (/name.?on.?card|card.?holder|cc.?name/.test(h)) return 'name';
  return null;
}
const isPostal = (el) => el.localName === 'input' && /^(text|tel|)$/.test(el.type) && (/postal-code/.test(el.autocomplete) || /postal|zip|post.?code/.test(`${el.name} ${el.id} ${el.getAttribute('aria-label') ?? ''}`.toLowerCase()));
async function fill({ origin, kind, data, provider = false, skip = [] }) {
  if (location.origin !== origin) throw new Error('wrong_site'); // the main process picked this frame and checked the page around it
  const put = (el, v) => { if (!v) return false; guarded.add(new WeakRef(el)); setValue(el, v); wrote(el, 'vault'); return true; };
  const done = [], all = fields();
  const leaves = (el) => { const a = el.form?.getAttribute('action'); if (!a) return false; try { return new URL(a, location.href).protocol === 'http:' && location.protocol === 'https:'; } catch { return true; } };
  if (kind === 'login') {
    const pws = all.filter((e) => e.type === 'password' && e.autocomplete !== 'new-password' && cardField(e) === null);
    const pw = pws.find((e) => e === document.activeElement) ?? pws[0];
    const texts = all.filter((e) => e.localName === 'input' && /^(text|email|tel)$/.test(e.type) && cardField(e) === null);
    let user = pw ? texts.filter((e) => e.form === pw.form && (e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING)).pop() : null;
    user ??= texts.find((e) => /username|email/.test(e.autocomplete) || (!pw && /user|email|login/i.test(`${e.name} ${e.id}`)));
    if ((pw && leaves(pw)) || (user && leaves(user))) throw new Error('insecure_form');
    if (user && put(user, data.username)) { guarded.forEach((r) => r.deref() === user && guarded.delete(r)); done.push('username'); } // a username is not secret
    if (pw && put(pw, data.password)) done.push('password');
  } else {
    const [mm, yy] = data.exp.split('/'); const seen = new Set(), put2 = [];
    const v = { number: data.number, csc: data.cvc, name: data.holder, exp: `${mm}/${yy}`, 'exp-month': mm, 'exp-year': yy, postal: data.postal };
    const say = { number: 'card number', csc: 'security code', name: 'name', exp: 'expiry', 'exp-month': 'expiry month', 'exp-year': 'expiry year', postal: 'postcode' };
    for (const el of all) {
      const f = cardField(el) ?? (provider && isPostal(el) ? 'postal' : null); // a shop's own postcode field may be for delivery
      if (!f || seen.has(f) || skip.includes(say[f]) || el.getAttribute('aria-hidden') === 'true') continue;
      if (leaves(el)) throw new Error('insecure_form');
      let val = v[f];
      if (el.localName === 'select') { const o = [...el.options].find((x) => [x.value, x.text.trim()].some((s) => s === val || s === String(+val) || s === `20${val}`)); if (!o) continue; val = o.value; }
      else if (f === 'exp-year' && (el.maxLength === 4 || /yyyy/i.test(el.placeholder))) val = `20${yy}`;
      if (put(el, val)) { seen.add(f); put2.push([el, val, say[f]]); }
    }
    if (provider && put2.length) await settle(put2); for (const [el, , what] of put2) if (el.value) done.push(what);
  }
  return done;
}
/** Some card forms only believe an edit that looks typed. If the value did not stick, insert it as text. Never presses a key. */
async function settle(list) {
  const bare = (s) => String(s).replace(/\D/g, '') || String(s).trim(); await new Promise((r) => setTimeout(r, 60)); // one wait for all: timers are slow in tabs that are not on screen
  for (const [el, v] of list) if (bare(el.value) !== bare(v) && el.localName !== 'select') { el.focus({ preventScroll: true }); el.select(); agentTyping = true; try { el.ownerDocument.execCommand('insertText', false, v); } finally { agentTyping = false; } wrote(el, 'vault'); }
}
/** Hides secret fields while an agent's screenshot is taken. */
let masked = [], cover = null;
function mask(on, whole = false) {
  // Card forms of payment companies keep copies of the number in odd places, so the whole frame is covered.
  cover?.remove(); cover = null; if (on && whole && document.documentElement) { cover = document.createElement('div'); cover.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;background:#c9cfd3'; document.documentElement.append(cover); }
  for (const [el, a, b] of masked) { el.style.setProperty('-webkit-text-security', a); el.style.setProperty('color', b); }
  masked = [];
  if (on) for (const el of deep(document)) if (secretField(el) && el.value) {
    masked.push([el, el.style.getPropertyValue('-webkit-text-security'), el.style.getPropertyValue('color')]);
    el.style.setProperty('-webkit-text-security', 'disc', 'important'); if (el.localName === 'select') el.style.setProperty('color', 'transparent', 'important');
  }
  const text = () => (cover ? '' : pageText());
  return new Promise((r) => { const t = setTimeout(() => r(text()), 300); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(text()); })); });
}
// All text the page shows, except fields that are masked above.
const pageText = () => `${document.body?.innerText ?? ''}\n${deep(document).filter((e) => !secretField(e)).map((e) => e.value).join('\n')}`;

const OPS = {
  read: readPage, locate: (a) => locate(a.ref), type, select, fill, mask: (a) => mask(a.on, a.cover),
  clickNode: (a) => { get(a.ref).click(); return true; },
  cardFields: () => (innerWidth < 20 || innerHeight < 8 ? 0 : fields().filter((e) => cardField(e) && e.getAttribute('aria-hidden') !== 'true').length),
  loginState: () => { const pws = fields().filter((e) => e.type === 'password' && isPassword(e)); return { password: pws.length > 0, empty: pws.length > 0 && pws.every((e) => !e.value), error: says(pws[0]) }; },
  hasText: (a) => (document.body?.innerText ?? '').toLowerCase().includes(a.text.toLowerCase()),
  scroll: (a) => { const h = innerHeight * 0.85; const el = document.scrollingElement; if (a.direction === 'top') el.scrollTo(0, 0); else if (a.direction === 'bottom') el.scrollTo(0, el.scrollHeight); else scrollBy({ top: a.direction === 'up' ? -h : h, behavior: 'instant' }); return { at: Math.round(scrollY), of: el.scrollHeight - innerHeight }; },
};
ipcRenderer.on('page-op', async (_e, { id, op, args }) => {
  try { ipcRenderer.send('page-op-result', { id, value: await OPS[op](args ?? {}) }); }
  catch (e) { ipcRenderer.send('page-op-result', { id, error: String(e.message).slice(0, 300) }); }
});

// ---- noticing a login the person typed, so the browser can offer to save it. Runs in every frame.
const source = new WeakMap(), wasPassword = new WeakSet(); // who last wrote each field: 'user', 'agent' or 'vault'
let agentTyping = false, draft = null, watching = null, away = false;
const from = (el) => source.get(el)?.by;
const wrote = (el, by) => source.set(el, { by, last: el.value });
const hint = (el) => `${el.name} ${el.id} ${el.placeholder} ${el.autocomplete} ${el.getAttribute('aria-label') ?? ''} ${[...(el.labels ?? [])].map((l) => l.textContent).join(' ')}`.toLowerCase();
const isCode = (el) => /one-time-code/.test(el.autocomplete) || (/\b(otp|2fa|mfa|totp|one.?time|verification|security code|access code|passcode|pin|token|code)\b/.test(hint(el).replace(/[_-]/g, ' ')) && /^[\d\s-]{0,10}$/.test(el.value));
const isPassword = (el) => (el.type === 'password' || wasPassword.has(el)) && cardField(el) === null && !isCode(el);
const isName = (el) => el.localName === 'input' && /^(text|email|tel|search|)$/.test(el.type) && !wasPassword.has(el) && cardField(el) === null && !isCode(el);
const NAME = /user|e-?mail|log.?in|identifier|account|phone|member|customer/;

/** The password as typed by the person, with the name that goes with it. */
function typedLogin() {
  const all = deep(document).filter((e) => e.localName === 'input'), pws = all.filter((e) => isPassword(e) && e.value && from(e) === 'user' && !isGuarded(e)); if (!pws.length) return null;
  const pw = pws.findLast((e) => /new-password/.test(e.autocomplete)) ?? pws.at(-1); // on a change form the new one comes last
  const names = all.filter((e) => isName(e) && e.value && from(e) !== 'agent'), before = names.filter((e) => e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING);
  const shown = before.filter(visible), user = shown.findLast((e) => /username|email/.test(e.autocomplete)) ?? shown.findLast((e) => e.type === 'email' || NAME.test(hint(e))) ?? names.find((e) => /username/.test(e.autocomplete) || (e.type === 'email' && !visible(e))) ?? (shown.length === 1 && from(shown[0]) === 'user' ? shown[0] : null);
  return { el: pw, username: user?.value.trim() ?? '', password: pw.value };
}
const tell = (step, x = {}) => ipcRenderer.send('page-login', { step, username: x.username ?? '', ...(x.password ? { password: x.password } : {}) });
const WRONG = /wrong|incorrect|invalid|not (match|correct|valid|recogni[sz]ed|found|right)|(does|did)n.t match|try again|could ?n.t (sign|log|find|verify)|unable to (sign|log)|(sign|log).?in failed|too many|incorrect[oa]|falsch|ungültig|invalide|errad[oa]/i;
function says(el) { // does the page say it was wrong?
  if (el?.getAttribute('aria-invalid') === 'true') return true;
  const near = [...document.querySelectorAll('[role=alert],[aria-live=assertive],[aria-live=polite],.error,.alert,[class*=error i],[id*=error i]')].filter((e) => visible(e)).map((e) => e.innerText ?? '').join('\n');
  return WRONG.test(near) || WRONG.test((el?.form ?? el?.closest('main,section,dialog,[role=dialog]'))?.innerText?.slice(0, 3000) ?? '');
}
function sent() {
  const x = typedLogin();
  if (!x) { const n = deep(document).filter((e) => isName(e) && e.value && from(e) === 'user' && visible(e)), u = n.find((e) => /username|email/.test(e.autocomplete) || e.type === 'email' || NAME.test(hint(e))) ?? (n.length === 1 ? n[0] : null); if (u) tell('user', { username: u.value }); return; }
  away = false; draft = x; tell('password', x); clearInterval(watching); const start = Date.now(), before = says(x.el); let calm = before;
  watching = setInterval(() => {
    const t = Date.now() - start, over = (s) => { clearInterval(watching); if (s === 'gone' || s === 'failed') draft = null; tell(s); };
    if (!x.el.isConnected || !visible(x.el)) return over('gone');
    const bad = says(x.el); if (!bad) calm = false; // an old message does not count until it has gone away once
    if (t > 500 && ((bad && !calm) || x.el.value === '')) return over('failed');
    if (t > 5000) over(bad ? 'failed' : 'still');
  }, 250);
}
addEventListener('input', (e) => {
  const el = e.composedPath()[0]; if (!e.isTrusted || el?.localName !== 'input') return;
  if (el.type === 'password') wasPassword.add(el);
  const old = source.get(el), more = old?.last && el.value.length > 1 && (el.value.includes(old.last) || old.last.includes(el.value)); // editing what someone else wrote does not make it the person's
  wrote(el, agentTyping ? 'agent' : more ? old.by : 'user'); if (wasPassword.has(el)) { away = false; draft = typedLogin(); }
}, true);
const STOP = /cancel|close|dismiss|\bback\b|forgot|reset|\bshow\b|\bhide\b|reveal|toggle|\bhelp\b|another|different|other (way|account)|\bwith (google|apple|facebook|microsoft|github|sso|passkey)|passkey/i;
const GO = /next|continue|proceed|sign|log.?(in|on)|submit|\benter\b|\bgo\b|verify|confirm|unlock|save|change|update|register|create|join|weiter|anmelden|einloggen|suivant|connexion|connecter|siguiente|continuar|iniciar|entrar|acceder|avanti|accedi|volgende|inloggen|→|›/i;
addEventListener('click', (e) => {
  if (!e.isTrusted) return; const path = e.composedPath().filter((n) => n.nodeType === 1);
  const b = path.find((n) => n.matches('button,[role=button],input[type=submit],input[type=button],input[type=image],a')) ?? path.find((n) => n.localName !== 'input' && (n.innerText ?? '').trim().length < 30 && GO.test(n.innerText ?? '') && !n.matches('body,html,label,form'));
  if (!b) return; const text = `${label(b)} ${b.getAttribute('aria-label') ?? ''}`;
  if (STOP.test(text)) { away = true; return; } if (b.localName === 'a' && b.hasAttribute('href') && !/^(#|javascript:)/.test(b.getAttribute('href')) && !b.matches('[role=button]')) { away = true; return; }
  if (GO.test(text) || b.type === 'submit' || (draft && b.form && b.form === draft.el.form)) sent();
}, true);
addEventListener('keydown', (e) => { const el = e.composedPath()[0]; if (e.isTrusted && e.key === 'Enter' && !e.isComposing && el?.localName === 'input' && (isPassword(el) || isName(el))) sent(); }, true);
addEventListener('submit', () => sent(), true);
addEventListener('pagehide', () => { if (draft && !away) tell('leave', draft); });
// The field can vanish without any of the above, for example after a passcode is accepted by itself.
setInterval(() => { if (draft && !away && (!draft.el.isConnected || !visible(draft.el))) { const d = draft; draft = null; clearInterval(watching); if (d.password) tell('password', d); tell('gone'); } }, 500);
