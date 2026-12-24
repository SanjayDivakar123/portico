import { html, render, useState, useEffect, useRef } from '/lib/preact.js';
import { Icon, Fav, host, call, quiet } from './icons.js';

function Bar({ s }) {
  const o = s.overlay, [q, setQ] = useState(o.text ?? ''), [rows, setRows] = useState([]), [i, setI] = useState(0); const ref = useRef(), turn = useRef(0);
  useEffect(() => { ref.current.focus(); ref.current.select(); }, []);
  useEffect(() => { const n = ++turn.current; call('suggest', o.edit && q === o.text ? '' : q).then((r) => { if (n === turn.current) { setRows(r); setI(0); } }); }, [q]);
  const pick = async (r) => { if (!r) return; quiet('choose', r, o.split && ['tab', 'url', 'search', 'history', 'bookmark'].includes(r.kind) ? 'split' : o.edit ? 'edit' : 'new'); };
  const key = async (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setI((i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % Math.max(1, rows.length)); }
    if (e.key === 'Escape') quiet('closeOverlay');
    if (e.key === 'Enter') { e.preventDefault(); if (o.edit && q === o.text) return quiet('closeOverlay'); pick(i > 0 || !q.trim() ? rows[i] : (await call('suggest', q))[0]); } // never act on suggestions for older text
  };
  const icon = { search: 'search', url: 'globe', command: 'command', history: 'history', bookmark: 'star' };
  return html`<div class="veil" onMouseDown=${() => quiet('closeOverlay')} /><div class="box cb" role="dialog" aria-label="Command bar"><div class="q"><${Icon} n=${o.split ? 'split' : 'search'} s="18" /><input ref=${ref} value=${q} spellcheck=${false} aria-label="Search or enter address" placeholder=${o.split ? 'Open beside this tab' : 'Search, enter an address, or run a command'} onInput=${(e) => setQ(e.target.value)} onKeyDown=${key} /></div>
    ${rows.length ? html`<ul role="listbox">${rows.map((r, n) => html`<li role="option" aria-selected=${n === i} onMouseMove=${() => n !== i && setI(n)} onClick=${() => pick(r)}>${r.kind === 'tab' ? html`<${Fav} t=${r} />` : html`<${Icon} n=${icon[r.kind]} />`}<span class="t">${r.title}</span><span class="s">${r.kind === 'tab' ? host(r.url) : r.sub ?? ''}</span>${r.kind === 'tab' ? html`<span class="k">Switch to Tab</span>` : null}</li>`)}</ul>` : null}</div>`;
}
function Unlock({ title, text, cancel, label = 'Unlock' }) {
  const [p, setP] = useState(''), [err, setErr] = useState(''), [wait, setWait] = useState(false); const ref = useRef(); useEffect(() => ref.current.focus(), []);
  const go = (e) => { e.preventDefault(); setWait(true); call('vaultUnlock', p).then(() => { if (cancel.after) cancel.after(); }, (x) => setErr(x.message)).finally(() => setWait(false)); };
  return html`<form class="box ask" role="dialog" onSubmit=${go}><h1>${title}</h1><p>${text}</p><label class="f">Vault passphrase<input ref=${ref} type="password" class="field" value=${p} onInput=${(e) => { setP(e.target.value); setErr(''); }} /></label>${err ? html`<p class="err">${err}</p>` : null}<div class="acts"><button type="button" class="btn" onClick=${cancel.go}>Not Now</button><button class="btn main" disabled=${!p || wait}>${label}</button></div></form>`;
}
/** First password ever saved: make the vault, then save it. */
function Create({ s }) {
  const o = s.overlay.save, [a, setA] = useState(''), [b, setB] = useState(''), [err, setErr] = useState(''), [wait, setWait] = useState(false); const ref = useRef(); useEffect(() => ref.current.focus(), []);
  const go = (e) => { e.preventDefault(); if (a !== b) return setErr('The two entries are different.'); setWait(true); call('vaultCreate', a).then(() => call('saveOffer', true)).then(() => quiet('closeOverlay'), (x) => setErr(x.message)).finally(() => setWait(false)); };
  return html`<form class="box ask" role="dialog" onSubmit=${go} onKeyDown=${(e) => e.key === 'Escape' && quiet('closeOverlay')}><h1>Set up your vault</h1><p>Passwords are kept in a vault on this Mac, locked with a passphrase only you know. ${o ? `Then the password for ${host(o.site)} is saved.` : ''}</p>
    <label class="f">New vault passphrase<input ref=${ref} type="password" class="field" value=${a} onInput=${(e) => { setA(e.target.value); setErr(''); }} /></label><label class="f">Repeat it<input type="password" class="field" value=${b} onInput=${(e) => { setB(e.target.value); setErr(''); }} /></label>
    <p>At least 10 characters. It cannot be recovered if you forget it.</p>${err ? html`<p class="err">${err}</p>` : null}<div class="acts"><button type="button" class="btn" onClick=${() => quiet('closeOverlay')}>Not Now</button><button class="btn main" disabled=${!a || !b || wait}>Create and Save</button></div></form>`;
}
/** An agent wants to add logins. All of them in one list, each can be left out. */
function Review({ p, s }) {
  const [ready, setReady] = useState(false), [off, setOff] = useState({}), [shown, setShown] = useState({}), [err, setErr] = useState(''); useEffect(() => { const t = setTimeout(() => setReady(true), 700); return () => clearTimeout(t); }, [p.items.length]); // a login that has just joined the list cannot be approved by a click already on its way
  const keep = p.items.filter((i) => !off[i.n]).map((i) => i.n), many = p.items.length > 1, changes = p.items.filter((i) => i.change).length, show = (n) => (shown[n] ? setShown({ ...shown, [n]: null }) : call('peekSave', p.id, n).then((v) => setShown({ ...shown, [n]: v })));
  if (!s.vault.unlocked) return html`<${Unlock} title=${`${p.agentName} wants to save a password`} text="The vault was locked in the meantime. Unlock it to review the list." cancel=${{ go: () => quiet('answer', p.id, false) }} />`;
  return html`<div class="box ask wide" role="alertdialog"><h1>${many ? `Let ${p.agentName} save ${p.items.length} passwords?` : p.items[0].change ? `Let ${p.agentName} change a saved password?` : `Let ${p.agentName} save a password?`}</h1>
    <div class="review">${p.items.map((i) => html`<div class="ri" key=${i.n}>${many ? html`<input type="checkbox" aria-label=${`Save ${i.username} on ${i.site}`} checked=${!off[i.n]} onChange=${(e) => setOff({ ...off, [i.n]: !e.target.checked })} />` : null}<div class="l"><div><b>${i.site.replace('https://', '')}</b>${i.change ? html`<span class="tag">Replaces saved password</span>` : null}</div><div class="mute">${i.username || 'No user name'}${i.title ? ` · ${i.title}` : ''}</div><code>${shown[i.n] ?? '••••••••••'}</code></div><button class="btn" onClick=${() => show(i.n)}>${shown[i.n] ? 'Hide' : 'Show'}</button></div>`)}</div>
    <p>${changes ? 'A replaced password is kept with the login, so you can go back to it. ' : ''}Saving does not let ${p.agentName} read or use ${many ? 'them' : 'it'} later.</p>${err ? html`<p class="err">${err}</p>` : null}
    <div class="acts"><button class="btn" onClick=${() => quiet('answer', p.id, false)}>Don’t Save</button><button class="btn main" disabled=${!ready || !keep.length} onClick=${() => call('answer', p.id, true, { keep }).catch((e) => setErr(e.message))}>${many ? `Save ${keep.length}` : p.items[0].change ? 'Change' : 'Save'}</button></div></div>`;
}
function Ask({ p }) {
  const [ready, setReady] = useState(false), [rem, setRem] = useState(false); useEffect(() => { const t = setTimeout(() => setReady(true), 700); return () => clearTimeout(t); }, []); // so a click or key meant for the page cannot approve
  const answer = (y) => quiet('answer', p.id, y, { remember: rem });
  if (p.type === 'extension') return html`<div class="box ask" role="alertdialog"><h1>${p.name} wants more access</h1><ul class="can">${p.can.map((c) => html`<li>${c}</li>`)}</ul><div class="acts"><button class="btn" onClick=${() => answer(false)}>Don’t Allow</button><button class="btn main" disabled=${!ready} onClick=${() => answer(true)}>Allow</button></div></div>`;
  if (p.type === 'permission') return html`<div class="box ask" role="alertdialog"><h1>Allow ${host(p.site)} to ${p.what}?</h1><p>Your answer is kept until you quit.</p><div class="acts"><button class="btn" onClick=${() => answer(false)}>Don’t Allow</button><button class="btn main" disabled=${!ready} onClick=${() => answer(true)}>Allow</button></div></div>`;
  if (p.type === 'unlock') return html`<${Unlock} title=${p.kind === 'save' ? `${p.agentName} wants to save a password` : `${p.agentName} wants to use a saved ${p.kind === 'card' ? 'card' : 'password'}`} text="You gave it access, but the vault is locked. Unlock it to continue." cancel=${{ go: () => answer(false) }} />`;
  const card = p.kind === 'card', reveal = p.type === 'reveal', what = { password: 'password', username: 'username', number: 'full card number', cvc: 'security code', exp: 'expiry date', holder: 'name on card' }[p.field];
  return html`<div class="box ask" role="alertdialog"><h1>${reveal ? `Show ${p.agentName} your ${what}?` : `Let ${p.agentName} fill in your ${card ? 'card' : 'password'}?`}</h1>
    <dl class="facts"><div><dt>${card ? 'Card' : 'Login'}</dt><dd>${p.item}${p.detail ? html`<span class="mute"> · ${p.detail}</span>` : null}</dd></div>${p.site ? html`<div><dt>${p.via ? 'Shop' : 'Site'}</dt><dd>${p.site}</dd></div>` : null}${p.via ? html`<div><dt>Goes to</dt><dd>${p.via.join(', ')}<span class="mute"> · card form inside the page</span></dd></div>` : null}</dl>
    ${p.readers ? html`<div class="note"><${Icon} n="puzzle" /><span>${p.readers.length === 1 ? `The extension ${p.readers[0]} can` : `${p.readers.length} extensions can`} read this page, including what is filled in${p.readers.length > 1 ? `: ${p.readers.join(', ')}` : ''}.</span></div>` : null}
    ${reveal ? html`<div class="note"><${Icon} n="alert" /><span>The value itself goes to the agent and its AI provider. You cannot take it back.</span></div>` : p.newSite ? html`<div class="note"><${Icon} n="alert" /><span>No agent has been cleared to use this card on this site. Check that the address is right.</span></div>` : html`<p>It fills ${p.via ? 'the card form' : 'the page'} directly and does not submit anything. ${p.agentName} does not see the ${card ? 'number' : 'password'}.</p>`}
    ${p.canRemember ? html`<label class="rem"><input type="checkbox" checked=${rem} onChange=${(e) => setRem(e.target.checked)} />Don’t ask again for this card on this site</label>` : null}
    <div class="acts"><button class="btn" onClick=${() => answer(false)}>Don’t Allow</button><button class="btn main" disabled=${!ready} onClick=${() => answer(true)}>${reveal ? 'Show Once' : rem ? 'Fill and Remember' : 'Fill Once'}</button></div></div>`;
}
function Extension({ s }) {
  const x = s.overlay.ext, [ready, setReady] = useState(false), [wait, setWait] = useState(false), [err, setErr] = useState(''); useEffect(() => { const t = setTimeout(() => setReady(true), 700); return () => clearTimeout(t); }, []);
  const go = () => { setWait(true); call('extensionAdd').then(() => quiet('view', 'extensions').then(() => quiet('closeOverlay')), (e) => { setErr(e.message); setWait(false); }); };
  return html`<div class="box ask wide" role="alertdialog"><div class="xh">${x.icon ? html`<img src=${x.icon} width="40" height="40" alt="" />` : html`<span class="xi"><${Icon} n="puzzle" s="20" /></span>`}<div><h1>${x.known ? 'Replace' : 'Add'} ${x.name}?</h1><small class="mute">Version ${x.version}${x.folder ? ` · from ${x.folder}` : ' · Chrome Web Store'}</small></div></div>
    <div><p>It can:</p><ul class="can">${x.can.length ? x.can.map((c) => html`<li>${c}</li>`) : html`<li>Nothing that needs a warning</li>`}</ul></div>
    ${x.reads ? html`<div class="note"><${Icon} n="alert" /><span>An extension that can read a page also sees passwords and cards you or an agent fill in there. It cannot open your vault or answer Portico’s questions. Add it only if you trust who made it.</span></div>` : null}
    ${x.lacks.length ? html`<p>Portico does not have everything it asks for (${x.lacks.join(', ')}), so parts of it may not work.</p>` : null}${err ? html`<p class="err">${err}</p>` : null}
    <div class="acts"><button class="btn" onClick=${() => quiet('extensionDrop')}>${err ? 'Close' : 'Cancel'}</button>${err ? null : html`<button class="btn main" disabled=${!ready || wait} onClick=${go}>${wait ? 'Adding…' : 'Add Extension'}</button>`}</div></div>`;
}
function Space({ s }) {
  const old = s.spaces.find((x) => x.id === s.overlay.space), [name, setName] = useState(old?.name ?? ''), [color, setColor] = useState(old?.color ?? 'teal'), [own, setOwn] = useState(false); const ref = useRef(); useEffect(() => { ref.current.focus(); ref.current.select(); }, []);
  const go = (e) => { e.preventDefault(); if (name.trim()) quiet(...(old ? ['editSpace', old.id, { name, color }] : ['addSpace', { name, color, own }])); };
  return html`<div class="veil" onMouseDown=${() => quiet('closeOverlay')} /><form class="box ask" role="dialog" data-color=${color} onSubmit=${go} onKeyDown=${(e) => e.key === 'Escape' && quiet('closeOverlay')}><h1>${old ? 'Edit Space' : 'New Space'}</h1><label class="f">Name<input class="field" ref=${ref} value=${name} maxlength="40" onInput=${(e) => setName(e.target.value)} /></label>
    <div class="sw" role="group" aria-label="Color">${['violet', 'blue', 'teal', 'green', 'amber', 'rose', 'slate'].map((c) => html`<button type="button" data-color=${c} aria-label=${c} aria-pressed=${c === color} onClick=${() => setColor(c)} />`)}</div>
    ${old ? null : html`<label class="rem"><input type="checkbox" checked=${own} onChange=${(e) => setOwn(e.target.checked)} />Keep logins separate from other spaces</label>`}<div class="acts"><button type="button" class="btn" onClick=${() => quiet('closeOverlay')}>Cancel</button><button class="btn main" disabled=${!name.trim()}>${old ? 'Save' : 'Create'}</button></div></form>`;
}
function Folder({ s }) {
  const o = s.overlay, [name, setName] = useState(o.folder ?? ''); const ref = useRef(); useEffect(() => { ref.current.focus(); ref.current.select(); }, []);
  return html`<div class="veil" onMouseDown=${() => quiet('closeOverlay')} /><form class="box ask" role="dialog" onSubmit=${(e) => { e.preventDefault(); if (name.trim()) quiet('saveFolder', { tab: o.tab, folder: o.folder, name }); }} onKeyDown=${(e) => e.key === 'Escape' && quiet('closeOverlay')}><h1>${o.folder ? 'Rename Folder' : 'New Folder'}</h1><label class="f">Name<input class="field" ref=${ref} value=${name} maxlength="80" onInput=${(e) => setName(e.target.value)} /></label><div class="acts"><button type="button" class="btn" onClick=${() => quiet('closeOverlay')}>Cancel</button><button class="btn main" disabled=${!name.trim()}>${o.folder ? 'Rename' : 'Create'}</button></div></form>`;
}
function App() {
  const [s, setS] = useState(null); useEffect(() => { const off = window.portico.on('state', setS); call('state').then(setS); return off; }, []);
  useEffect(() => { if (s) document.body.dataset.color = s.spaces.find((x) => x.id === s.spaceId).color; });
  if (!s) return null; const p = s.prompts[0], o = s.overlay;
  if (p) return html`<div class="veil hard" />${s.prompts.length > 1 || p.taskText ? html`<div class="from">${p.taskText ? html`<span>Task: ${p.taskText}</span>` : null}${s.prompts.length > 1 ? html`<b>1 of ${s.prompts.length}</b>` : null}</div>` : null}<${p.type === 'save' ? Review : Ask} key=${p.id} p=${p} s=${s} />`;
  if (o.mode === 'command') return html`<${Bar} key=${o.n} s=${s} />`;
  if (o.mode === 'folder') return html`<${Folder} key=${o.n} s=${s} />`;
  if (o.mode === 'extension' && o.ext) return html`<div class="veil hard" /><${Extension} key=${o.n} s=${s} />`;
  if (o.mode === 'space') return html`<${Space} key=${o.n} s=${s} />`;
  if (o.mode === 'create') return html`<div class="veil hard" /><${Create} key=${o.n} s=${s} />`;
  if (o.mode === 'unlock') return html`<div class="veil hard" /><${Unlock} key=${o.n} title="Unlock the vault" text=${o.save ? `Then the password for ${host(o.save.site)} is saved.` : 'Your passwords and cards are locked.'} label=${o.save ? 'Unlock and Save' : 'Unlock'} cancel=${{ go: () => quiet('closeOverlay'), after: () => (o.save ? call('saveOffer', true) : Promise.resolve()).finally(() => quiet('closeOverlay')) }} />`;
  return null;
}
render(html`<${App} />`, document.getElementById('app'));
