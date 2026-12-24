// Runs in every frame, in a separate world that the page cannot see or change. Adapted from src/preload/page.cjs.
// Does nothing on its own except hide secrets for screenshots and notice a sign-in the person typed.
(() => {
  if (globalThis.portico) return;
  const post = (m) => { try { webkit.messageHandlers.portico.postMessage(m); } catch {} };
  const refs = new Map(), ids = new WeakMap(); let counter = 0;
  const guarded = new WeakSet(); // filled from the vault; never read back
  const agentTyped = new WeakSet();
  const refOf = (el) => { let r = ids.get(el); if (!r) { r = `e${++counter}`; ids.set(el, r); refs.set(r, new WeakRef(el)); } return r; };
  const get = (r) => { const el = refs.get(String(r).replace(/[[\]]/g, ''))?.deref(); if (!el?.isConnected) throw new Error('That ref is out of date. Read the page again.'); return el; };
  const squash = (s, n = 200) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };
  const win = (el) => el.ownerDocument.defaultView;
  const sleep = (ms) => new Promise((f) => setTimeout(f, ms));
  const wasPassword = new WeakSet(); // a "show password" button must not unmask a field
  const secretField = (el) => { if (el.type === 'password') wasPassword.add(el); return wasPassword.has(el) || guarded.has(el) || /\bcc-/.test(el.autocomplete || '') || cardField(el) !== null; };

  const visible = (el) => {
    if (el.checkVisibility) return el.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true });
    for (let e = el; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.display === 'none' || s.opacity === '0') return false; }
    return getComputedStyle(el).visibility === 'visible';
  };
  const ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton']);
  function role(el) {
    const r = el.getAttribute('role');
    if (r && ROLES.has(r)) return r;
    switch (el.localName) {
      case 'a': return el.hasAttribute('href') ? 'link' : null;
      case 'button': case 'summary': return 'button';
      case 'select': return 'dropdown';
      case 'textarea': return 'textbox';
      case 'input': return el.type === 'hidden' ? null : { checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button', image: 'button', range: 'slider', file: 'file picker', password: 'password field' }[el.type] ?? 'textbox';
    }
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'textbox';
    if (el.hasAttribute('onclick')) return 'button';
    return null;
  }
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
  function read() {
    const lines = []; let buf = '', nodes = 0;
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

  // iOS gives apps no way to send a real touch into a page, so these are script events (isTrusted is false).
  const mouse = (el, type, x, y, buttons = 0) => { const w = win(el), C = type.startsWith('pointer') ? w.PointerEvent : w.MouseEvent;
    return el.dispatchEvent(new C(type, { bubbles: !/enter|leave/.test(type), cancelable: true, composed: true, view: w, clientX: x, clientY: y, button: type === 'pointermove' ? -1 : 0, buttons, detail: 1, ...(C === w.PointerEvent ? { pointerId: 1, pointerType: 'touch', isPrimary: true } : {}) })); };
  async function click({ ref }) {
    const el = get(ref);
    if (el.type === 'file') throw new Error('needs_user');
    if (el.disabled) throw new Error('That element is disabled.');
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    await sleep(50);
    const b = [...el.getClientRects()].find((q) => q.width > 0 && q.height > 0) ?? el.getBoundingClientRect();
    const x = b.left + b.width / 2, y = b.top + b.height / 2, hit = el.getRootNode().elementFromPoint?.(x, y);
    const at = hit && el.contains(hit) ? hit : el, said = label(el);
    mouse(at, 'pointerover', x, y); mouse(at, 'pointerenter', x, y); mouse(at, 'mouseover', x, y); mouse(at, 'pointerdown', x, y, 1);
    if (mouse(at, 'mousedown', x, y, 1)) el.focus?.({ preventScroll: true });
    mouse(at, 'pointerup', x, y); mouse(at, 'mouseup', x, y);
    if (typeof at.click === 'function') at.click(); else mouse(at, 'click', x, y);
    return said;
  }
  const setValue = (el, v) => {
    const w = win(el), proto = { input: w.HTMLInputElement, textarea: w.HTMLTextAreaElement, select: w.HTMLSelectElement }[el.localName].prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new w.Event('input', { bubbles: true, composed: true })); el.dispatchEvent(new w.Event('change', { bubbles: true }));
  };
  const native = (el) => ['input', 'textarea'].includes(el.localName);
  function type({ ref, text, append }) {
    const el = get(ref);
    if (el.disabled || el.readOnly) throw new Error('That field cannot be edited.');
    if (!native(el) && !el.isContentEditable) throw new Error('That element is not a text field.');
    if (native(el) && ['checkbox', 'radio', 'file', 'submit', 'button'].includes(el.type)) throw new Error('That element does not take text.');
    if (append && secretField(el) && el.value && !agentTyped.has(el)) throw new Error('That field holds a hidden value and cannot be added to.');
    el.scrollIntoView({ block: 'center', behavior: 'instant' }); el.focus({ preventScroll: true });
    agentTyped.add(el);
    if (native(el)) {
      const want = (append ? el.value : '') + text;
      if (/^(date|time|month|week|datetime-local|color|range|number|email)$/.test(el.type)) { setValue(el, want); return true; }
      if (append) { try { el.setSelectionRange(el.value.length, el.value.length); } catch {} } else el.select();
      const doc = el.ownerDocument;
      if (doc.activeElement === el || el.getRootNode().activeElement === el) { if (text === '') doc.execCommand('delete'); else doc.execCommand('insertText', false, text); }
      const plain = (s) => s.replace(/\r\n?/g, '\n');
      if (el.value === (append ? want.slice(0, want.length - text.length) : '') && want !== el.value || (!append && plain(el.value).length === 0 && text)) setValue(el, want); // the editing command was refused
      return true;
    }
    const doc = el.ownerDocument, s = doc.getSelection(); s.selectAllChildren(el); if (append) s.collapseToEnd();
    if (text === '') doc.execCommand('delete'); else doc.execCommand('insertText', false, text);
    return true;
  }
  function select({ ref, option }) {
    const el = get(ref);
    if (el.localName !== 'select') throw new Error('That is not a drop-down. Click it and read the page instead.');
    const o = [...el.options].find((x) => x.text.trim() === option || x.value === option) ?? [...el.options].find((x) => x.text.toLowerCase().includes(option.toLowerCase()));
    if (!o) throw new Error('No such option.');
    setValue(el, o.value); return o.text.trim();
  }
  // Sends the key to the page, then does what the key normally does if the page did not handle it.
  function key({ key: k }) {
    let el = document.activeElement ?? document.body;
    for (;;) { let inner = null; try { inner = el.shadowRoot?.activeElement ?? (el.localName === 'iframe' ? el.contentDocument?.activeElement : null); } catch {} if (!inner) break; el = inner; }
    const w = win(el), v = k === 'Space' ? ' ' : k, code = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, PageUp: 33, PageDown: 34, Home: 36, End: 35, Space: 32 }[k];
    const fire = (t) => { const e = new w.KeyboardEvent(t, { key: v, code: k, bubbles: true, cancelable: true, composed: true, view: w }); for (const p of ['keyCode', 'which']) try { Object.defineProperty(e, p, { get: () => code }); } catch {} return el.dispatchEvent(e); };
    const go = fire('keydown') && (!/^(Enter|Space)$/.test(k) || fire('keypress'));
    if (go) {
      const text = native(el) || el.isContentEditable, area = el.localName === 'textarea' || el.isContentEditable, doc = el.ownerDocument, h = w.innerHeight * 0.85;
      const move = (n) => { try { const p = Math.max(0, Math.min(el.value.length, n)); el.setSelectionRange(p, p); } catch {} };
      if (k === 'Enter') {
        if (area) doc.execCommand('insertText', false, '\n');
        else if (el.localName === 'input' && el.form) { const f = el.form, b = [...f.elements].find((x) => x.type === 'submit' || (x.localName === 'input' && x.type === 'image')); if (b) { if (!b.disabled) b.click(); } else f.requestSubmit(); }
        else if (/^(a|button|summary)$/.test(el.localName)) el.click();
      } else if (k === 'Space') { if (text && !/^(checkbox|radio|button|submit)$/.test(el.type)) doc.execCommand('insertText', false, ' '); else if (el !== doc.body) el.click(); else w.scrollBy(0, h); }
      else if (k === 'Backspace') doc.execCommand('delete'); else if (k === 'Delete') doc.execCommand('forwardDelete');
      else if (k === 'Tab') { const all = [...doc.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')].filter((e) => e.tabIndex >= 0 && !e.disabled && e.type !== 'hidden' && visible(e)); (all[all.indexOf(el) + 1] ?? all[0])?.focus(); }
      else if (text && el.value !== undefined && /^(ArrowLeft|ArrowRight|Home|End)$/.test(k)) move({ ArrowLeft: el.selectionStart - 1, ArrowRight: el.selectionEnd + 1, Home: 0, End: el.value.length }[k]);
      else if (el.localName === 'select' && /^Arrow(Up|Down)$/.test(k)) { const o = el.options[el.selectedIndex + (k === 'ArrowUp' ? -1 : 1)]; if (o) setValue(el, o.value); }
      else if (!text) { if (k === 'Home') w.scrollTo(0, 0); else if (k === 'End') w.scrollTo(0, doc.scrollingElement.scrollHeight); else if (/^Page/.test(k)) w.scrollBy(0, k === 'PageUp' ? -h : h); else if (/Up|Down/.test(k)) w.scrollBy(0, k === 'ArrowUp' ? -40 : 40); }
    }
    fire('keyup'); return true;
  }

  // ---- filling from the vault. Top frame only: fields inside any embedded frame are never touched.
  const deep = (root, out = []) => { for (const el of root.querySelectorAll('*')) { if (['input', 'select', 'textarea'].includes(el.localName)) out.push(el); if (el.shadowRoot) deep(el.shadowRoot, out); } return out; };
  const fields = () => deep(document).filter((e) => e.localName !== 'textarea' && visible(e) && !e.disabled && !e.readOnly);
  function cardField(el) {
    const ac = el.autocomplete || '', m = /\bcc-(number|exp-month|exp-year|exp|csc|name)\b/.exec(ac);
    if (m) return m[1];
    if (el.localName !== 'input' || !/^(text|tel|number|password)$/.test(el.type)) return null;
    const h = `${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('aria-label') ?? ''}`.toLowerCase();
    if (/card.?(number|no\b|num)|cc.?num/.test(h)) return 'number';
    if (/\b(cvc|cvv|csc)\d?\b|security.?code|card.?code/.test(h)) return 'csc';
    if (/exp/.test(h) && /card|cc|mm|exp(iry|iration|\b)/.test(h)) return /month|mm\s*$/.test(h) && !/yy/.test(h) ? 'exp-month' : /year/.test(h) && !/mm/.test(h) ? 'exp-year' : 'exp';
    if (/name.?on.?card|card.?holder|cc.?name/.test(h)) return 'name';
    return null;
  }
  function fill({ origin, kind, data }) {
    if (window.top !== window || self.origin !== origin || location.origin !== origin) throw new Error('wrong_site');
    const put = (el, v) => { if (!v) return false; guarded.add(el); setValue(el, v); return true; };
    const done = [], all = fields();
    const leaves = (el) => { const a = el.form?.getAttribute('action'); if (!a) return false; try { return new URL(a, location.href).protocol === 'http:' && location.protocol === 'https:'; } catch { return true; } };
    if (kind === 'login') {
      const pws = all.filter((e) => e.type === 'password' && e.autocomplete !== 'new-password' && cardField(e) === null);
      const pw = pws.find((e) => e === document.activeElement) ?? pws[0];
      const texts = all.filter((e) => e.localName === 'input' && /^(text|email|tel)$/.test(e.type) && cardField(e) === null);
      let user = pw ? texts.filter((e) => e.form === pw.form && (e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING)).pop() : null;
      user ??= texts.find((e) => /username|email/.test(e.autocomplete) || (!pw && /user|email|login/i.test(`${e.name} ${e.id}`)));
      if ((pw && leaves(pw)) || (user && leaves(user))) throw new Error('insecure_form');
      if (user && data.username) { setValue(user, data.username); done.push('username'); } // a username is not secret
      if (pw && put(pw, data.password)) done.push('password');
    } else {
      const [mm, yy] = data.exp.split('/'), seen = new Set();
      const v = { number: data.number, csc: data.cvc, name: data.holder, exp: `${mm}/${yy}`, 'exp-month': mm, 'exp-year': yy };
      const say = { number: 'card number', csc: 'security code', name: 'name', exp: 'expiry', 'exp-month': 'expiry month', 'exp-year': 'expiry year' };
      for (const el of all) {
        const f = cardField(el);
        if (!f || seen.has(f)) continue;
        if (leaves(el)) throw new Error('insecure_form');
        let val = v[f];
        if (el.localName === 'select') { const o = [...el.options].find((x) => [x.value, x.text.trim()].some((s) => s === val || s === String(+val) || s === `20${val}`)); if (!o) continue; val = o.value; }
        else if (f === 'exp-year' && (el.maxLength === 4 || /yyyy/i.test(el.placeholder))) val = `20${yy}`;
        if (put(el, val)) { seen.add(f); done.push(say[f]); }
      }
    }
    return done;
  }
  // Hides secret fields while an agent's screenshot is taken. Called in every frame. Returns all other text shown.
  let masked = [];
  function mask({ on }) {
    for (const [el, css] of masked) el.style.cssText = css;
    masked = [];
    if (on) for (const el of deep(document)) if (secretField(el) && el.value) {
      masked.push([el, el.style.cssText]);
      el.style.setProperty('-webkit-text-security', 'disc', 'important');
      el.style.setProperty('color', 'transparent', 'important'); el.style.setProperty('-webkit-text-fill-color', 'transparent', 'important'); el.style.setProperty('text-shadow', 'none', 'important');
    }
    const text = () => `${document.body?.innerText ?? ''}\n${deep(document).filter((e) => !secretField(e)).map((e) => e.value).join('\n')}`;
    return new Promise((r) => { const t = setTimeout(() => r(text()), 300); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(text()); })); });
  }
  function icon() {
    const l = [...document.querySelectorAll('link[rel~="apple-touch-icon"],link[rel="apple-touch-icon-precomposed"],link[rel~="icon"]')].filter((x) => x.type !== 'image/svg+xml' && !/\.svg(\?|$)/.test(x.href));
    return (l.find((x) => /apple/.test(x.rel)) ?? l.sort((a, b) => (parseInt(b.sizes?.value) || 0) - (parseInt(a.sizes?.value) || 0))[0])?.href ?? `${location.origin}/favicon.ico`;
  }
  const scroll = ({ direction: d }) => { const el = document.scrollingElement, h = innerHeight * 0.85; if (d === 'top') el.scrollTo({ top: 0, behavior: 'instant' }); else if (d === 'bottom') el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }); else scrollBy({ top: d === 'up' ? -h : h, behavior: 'instant' }); return { at: Math.round(scrollY), of: Math.max(0, el.scrollHeight - innerHeight) }; };

  const OPS = { read, click, type, select, key, fill, mask, scroll, icon, origin: () => self.origin, hasText: ({ text }) => (document.body?.innerText ?? '').toLowerCase().includes(text.toLowerCase()) };
  globalThis.portico = { run: async (op, args) => { try { return JSON.stringify({ value: (await OPS[op](args ?? {})) ?? null }); } catch (e) { return JSON.stringify({ error: String(e.message).slice(0, 300) }); } } };

  // ---- frames report themselves so screenshots can mask fields inside them too
  post({ k: 'frame' });
  addEventListener('pageshow', (e) => { if (e.persisted) post({ k: 'frame' }); });

  // ---- offer to save a sign-in the person typed. Top frame only, real touches and keys only.
  if (window.top !== window) return;
  const offer = (root) => {
    const inputs = deep(root ?? document).filter((e) => e.localName === 'input');
    const pw = inputs.find((e) => e.type === 'password' && e.value && !guarded.has(e) && !agentTyped.has(e) && cardField(e) === null && e.autocomplete !== 'one-time-code');
    const user = inputs.filter((e) => /^(text|email|tel)$/.test(e.type) && e.value && !agentTyped.has(e) && cardField(e) === null && (!pw || (e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING))).pop();
    if (pw) post({ k: 'login', username: user?.value ?? '', password: pw.value });
    else if (user && (user.type === 'email' || /user|email|login/i.test(`${user.name} ${user.id} ${user.autocomplete}`))) post({ k: 'user', username: user.value });
  };
  addEventListener('submit', (e) => { if (e.isTrusted) offer(e.target); }, true);
  addEventListener('keydown', (e) => { if (e.isTrusted && e.key === 'Enter' && e.target?.localName === 'input') offer(e.target.form); }, true);
  addEventListener('click', (e) => { if (!e.isTrusted) return; const b = e.composedPath().find((x) => x.matches?.('button,[role=button],input[type=submit]')); if (b && (b.type === 'submit' || /next|sign.?in|log.?in|continue|submit/i.test(label(b)))) offer(b.form); }, true);
})();
