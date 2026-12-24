import { html, render, Component, useState, useEffect, useMemo, useRef } from '/lib/preact.js';
import { Icon, Fav, host, call, quiet } from './icons.js';

let drag = null;
const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(t).toLocaleDateString(); };
const at = (r) => `left:${r.x}px;top:${r.y}px;width:${r.width}px;height:${r.height}px`;

function Tab({ t, s }) {
  const [over, setOver] = useState(false);
  const busy = s.activity.some((a) => a.tabId === t.id);
  const drop = (e) => { e.preventDefault(); e.stopPropagation(); setOver(false); if (drag && drag !== t.id) quiet('move', drag, { pinned: t.pinned, before: t.id }); };
  return html`<div class=${`tab ${t.id === s.active && s.ui.view === 'page' ? 'on' : ''} ${t.live ? '' : 'sleep'} ${busy ? 'busy' : ''} ${over ? 'over' : ''}`} role="button" tabindex="0" title=${t.title || t.url} draggable="true"
    onClick=${() => quiet('activate', t.id)} onKeyDown=${(e) => e.key === 'Enter' && quiet('activate', t.id)} onContextMenu=${() => quiet('tabMenu', t.id)} onAuxClick=${(e) => e.button === 1 && quiet('close', t.id)}
    onDragStart=${() => { drag = t.id; }} onDragOver=${(e) => { e.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)} onDrop=${drop}>
    ${t.loading ? html`<i class="spin" />` : html`<${Fav} t=${t} />`}<span class="t">${t.title || host(t.url)}</span>
    ${t.muted ? html`<${Icon} n="mute" s="14" />` : t.audible ? html`<${Icon} n="sound" s="14" />` : null}${t.ownerName ? html`<span class="own" title=${`Opened by ${t.ownerName}`}>${t.ownerName}</span>` : null}
    <button class="ib c" aria-label="Close tab" onClick=${(e) => { e.stopPropagation(); quiet('close', t.id); }}><${Icon} n="x" s="13" /></button></div>`;
}
function Folder({ name, tabs, s }) {
  const [over, setOver] = useState(false), open = !!s.ui.folders?.[`${s.spaceId}/${name}`];
  return html`<div class=${`folder ${open ? 'open' : ''}`}><button class=${`fh ${over ? 'over' : ''}`} aria-expanded=${open} title=${name} onClick=${() => quiet('toggleFolder', name)} onContextMenu=${() => quiet('folderMenu', name)} onDragOver=${(e) => { e.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)} onDrop=${(e) => { e.stopPropagation(); setOver(false); if (drag) quiet('dropFolder', drag, name); }}><${Icon} n="folder" /><span class="t">${name}</span><small>${tabs.length}</small></button>
    ${open ? html`<div class="fb"><${TabList} tabs=${tabs} s=${s} pinned=${true} inner=${true} /></div>` : tabs.filter((t) => t.id === s.active).map((t) => html`<div class="fb"><${Tab} key=${t.id} t=${t} s=${s} /></div>`)}</div>`;
}
function TabList({ tabs, s, pinned, inner }) {
  const [over, setOver] = useState(false), done = new Set();
  const rows = tabs.map((t) => {
    if (done.has(t.id)) return null;
    if (t.folder && !inner) { const same = tabs.filter((x) => x.folder === t.folder); same.forEach((x) => done.add(x.id)); return html`<${Folder} key=${`f-${t.folder}`} name=${t.folder} tabs=${same} s=${s} />`; }
    const sp = s.splits.find((x) => x.ids.includes(t.id));
    if (!sp) return html`<${Tab} key=${t.id} t=${t} s=${s} />`;
    const pair = sp.ids.map((i) => s.tabs.find((x) => x.id === i)); if (pair.some((p) => p.pinned !== pinned)) return html`<${Tab} key=${t.id} t=${t} s=${s} />`;
    sp.ids.forEach((i) => done.add(i));
    return html`<div class="pair" key=${sp.ids.join()}>${pair.map((p) => html`<${Tab} key=${p.id} t=${p} s=${s} />`)}</div>`;
  });
  return html`<div class=${`drop ${over ? 'over' : ''}`} onDragOver=${(e) => { e.preventDefault(); if (e.target === e.currentTarget) setOver(true); }} onDragLeave=${() => setOver(false)} onDrop=${() => { setOver(false); if (drag) quiet('move', drag, { pinned }); }}>${rows}</div>`;
}
function useDrag(fn) { return { onPointerDown: (e) => { e.currentTarget.setPointerCapture(e.pointerId); quiet('peekHold', 'grip', true); }, onLostPointerCapture: () => quiet('peekHold', 'grip', false), onPointerMove: (e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) fn(e.clientX); } }; }

function Sidebar({ s }) {
  const mine = s.tabs.filter((t) => t.spaceId === s.spaceId), pinned = mine.filter((t) => t.pinned), today = mine.filter((t) => !t.pinned), a = s.tabs.find((t) => t.id === s.active);
  const space = s.spaces.find((x) => x.id === s.spaceId), size = useDrag((x) => quiet('sidebar', x)), dl = s.downloads[0];
  return html`<aside class="side" style=${`width:${s.ui.sidebar}px`}>
    <div class="top"><button class="ib" aria-label=${s.ui.hidden ? 'Keep sidebar open' : 'Hide sidebar'} title=${s.ui.hidden ? 'Keep sidebar open (⌘S)' : 'Hide sidebar (⌘S)'} onClick=${() => quiet('toggleSidebar')}><${Icon} n="sidebar" /></button><span class="sp" />
      <button class="ib" aria-label="Back" disabled=${!s.nav.back} onClick=${() => quiet('nav', 'back')}><${Icon} n="back" /></button><button class="ib" aria-label="Forward" disabled=${!s.nav.forward} onClick=${() => quiet('nav', 'forward')}><${Icon} n="forward" /></button>
      <button class="ib" aria-label=${a?.loading ? 'Stop loading' : 'Reload'} disabled=${!a} onClick=${() => quiet('nav', a.loading ? 'stop' : 'reload')}><${Icon} n=${a?.loading ? 'x' : 'reload'} /></button></div>
    <div class="addr"><button class=${`u ${a ? '' : 'none'}`} title=${a?.url ?? ''} onClick=${() => quiet('command', true)}>${a ? host(a.url) : 'Search or enter address'}</button>
      ${a && /^http:\/\/(?!localhost|127\.|\[::1\])/.test(a.url) ? html`<span class="mute" title="This page is not encrypted" style="padding-right:5px"><${Icon} n="alert" s="14" /></span>` : null}
      ${a && s.vault.exists ? html`<button class="ib" title="Fill password or card (⇧⌘L)" aria-label="Fill password or card" style=${s.vault.here ? 'color:var(--accent)' : ''} onClick=${() => quiet('fillMine')}><${Icon} n="key" s="15" /></button>` : null}</div>
    ${s.toolbar.length ? html`<div class="exts" role="toolbar" aria-label="Extensions">${s.toolbar.map((x) => html`<button key=${x.id} class="ib" title=${x.title} aria-label=${x.title} onClick=${(e) => { const b = e.currentTarget.getBoundingClientRect(); quiet('extensionClick', x.id, { x: b.x, y: b.y, width: b.width, height: b.height }); }} onContextMenu=${() => quiet('extensionMenu', x.id)}>${x.icon ? html`<img src=${x.icon} width="17" height="17" alt="" />` : html`<${Icon} n="puzzle" />`}${x.text ? html`<i style=${x.color ? `background:${x.color}` : ''}>${x.text}</i>` : null}</button>`)}</div>` : null}
    <div class="lists">
      <div class="name"><button onClick=${() => quiet('spaceDialog', space.id)}>${space.name}</button></div>
      <${TabList} tabs=${pinned} s=${s} pinned=${true} />
      <div class="rule"><span>Today</span>${today.length > 1 ? html`<button onClick=${() => quiet('clearToday')}>Clear</button>` : null}</div>
      <button class="new" onClick=${() => quiet('command')}><${Icon} n="plus" />New Tab</button>
      <${TabList} tabs=${today} s=${s} pinned=${false} />
    </div>
    <div class="foot">
      ${s.unsaved ? html`<div class="dl" role="alert"><span class="err"><${Icon} n="alert" s="15" /></span><span style="padding:6px 0;line-height:1.35">${s.unsaved}</span></div>` : null}
      ${s.update.status === 'ready' ? html`<div class="dl upd"><${Icon} n="update" s="15" /><button class="t" title="What’s new" onClick=${() => quiet('view', 'updates')}>Update ready: ${s.update.found.version}</button><button class="btn main" title="Portico closes and opens again. Your tabs come back." onClick=${() => call('updateInstall').catch(() => quiet('view', 'updates'))}>Restart</button></div>` : null}
      ${dl ? html`<div class="dl"><${Icon} n="down" s="15" /><button class="t" title=${dl.name} onClick=${() => quiet('showDownload', dl.id)}>${dl.name}</button><span class="mute">${dl.state === 'going' ? `${dl.pct}%` : dl.state === 'done' ? '' : 'Failed'}</span><button class="ib" style="width:22px;height:22px" aria-label="Dismiss" onClick=${() => quiet('clearDownloads')}><${Icon} n="x" s="13" /></button></div>` : null}
      <div class="row"><button class="ib" aria-label="Agents, passwords and settings" title="Settings (⌘,)" aria-pressed=${s.ui.view !== 'page'} onClick=${() => quiet('view', s.ui.view === 'page' ? 'agents' : 'page')}><${Icon} n="gear" /></button>
        <div class="dots">${s.spaces.map((x) => html`<button key=${x.id} class=${`dot ${x.id === s.spaceId ? 'on' : ''}`} data-color=${x.color} title=${x.name} aria-label=${x.name} onClick=${() => quiet('setSpace', x.id)} onContextMenu=${() => quiet('spaceMenu', x.id)}><i /></button>`)}<button class="ib" style="width:24px" aria-label="New space" title="New space" onClick=${() => quiet('spaceDialog')}><${Icon} n="plus" s="14" /></button></div>
        <button class="ib" aria-label="Tasks" title="Tasks (⌘J)" aria-pressed=${s.ui.panel} onClick=${() => quiet('panel')}><${Icon} n="tasks" /></button></div></div>
    <div class="grip" style="right:-4px" ...${size} /></aside>`;
}

function Strips({ s }) {
  const { box } = s.rects, out = []; const place = (i) => `left:${box.x}px;width:${box.width}px;top:${8 + i * 44}px`;
  const act = s.activity;
  if (act.length) {
    const one = act.length === 1 ? act[0] : null, same = act.every((x) => x.agentId === act[0].agentId), tab = one && s.tabs.find((t) => t.id === one.tabId), shown = tab && s.rects.panes[tab.id] && s.ui.view === 'page';
    out.push(html`<div class="strip act" role="status" key="act" style=${place(out.length)}><i class="pulse" /><span class="g"><b>${one || same ? act[0].name : `${new Set(act.map((x) => x.agentId)).size} agents`}</b>${one ? `  ${one.label}${tab ? ` · ${shown ? 'this tab' : tab.title || host(tab.url)}` : ''}` : same ? `  working on ${act.length} tasks` : ' are working'}</span>
      ${tab && !shown ? html`<button class="btn" onClick=${() => quiet('watch', tab.id)}>Watch</button>` : null}<button class="btn stop" title="Stop (⌘.)" onClick=${() => (one?.taskId ? quiet('stopTask', one.taskId) : quiet('stop', same ? act[0].agentId : undefined))}>${act.length > 1 ? 'Stop All' : 'Stop'}</button></div>`);
  }
  if (s.saveOffer) { const o = s.saveOffer, update = o.act === 'update'; out.push(html`<div class="strip" key="save" role="status" style=${place(out.length)}><${Icon} n="key" /><span class="g">${update ? 'Update' : 'Save'} the password${o.username ? html` for <b>${o.username}</b>` : ''} on ${host(o.site)}?</span><button class="btn" onClick=${() => quiet('neverSave')}>Never for This Site</button><button class="btn" onClick=${() => quiet('saveOffer', false)}>Not Now</button><button class="btn main" onClick=${() => quiet('saveOffer', true)}>${o.vault === 'none' ? 'Set Up Vault and Save' : o.vault === 'locked' ? 'Unlock and Save' : update ? 'Update' : 'Save'}</button></div>`); }
  if (s.storeOffer) out.push(html`<${StoreOffer} key="store" x=${s.storeOffer} style=${place(out.length)} />`);
  if (s.find) out.push(html`<${Find} key="find" s=${s} style=${place(out.length)} />`);
  return out;
}
function StoreOffer({ x, style }) {
  const [st, setSt] = useState(''), go = () => { setSt('wait'); call('extensionPrepare', x.id).then(() => setSt(''), (e) => setSt(e.message)); };
  return html`<div class="strip" style=${style}><${Icon} n="puzzle" /><span class=${`g ${st && st !== 'wait' ? 'err' : ''}`}>${st && st !== 'wait' ? st : `Use ${x.name} in Portico`}</span><button class="btn main" disabled=${st === 'wait'} onClick=${go}>${st === 'wait' ? 'Getting it…' : 'Add to Portico'}</button></div>`;
}
function Find({ s, style }) {
  const ref = useRef(); useEffect(() => { const f = () => { ref.current?.focus(); ref.current?.select(); }; f(); return window.portico.on('focus-find', f); }, []);
  const go = (fwd) => quiet('find', ref.current.value, { findNext: false, forward: fwd });
  return html`<div class="strip" style=${style}><${Icon} n="search" /><input class="field" ref=${ref} placeholder="Find in page" aria-label="Find in page" onInput=${(e) => quiet('find', e.target.value, { findNext: true })} onKeyDown=${(e) => { if (e.key === 'Enter') go(!e.shiftKey); if (e.key === 'Escape') quiet('find', null); }} />
    <span class="mute g">${s.find.text ? (s.find.of ? `${s.find.at} of ${s.find.of}` : 'Not found') : ''}</span><button class="ib" aria-label="Previous match" onClick=${() => go(false)}><${Icon} n="up" /></button><button class="ib" aria-label="Next match" onClick=${() => go(true)}><${Icon} n="dn" /></button><button class="ib" aria-label="Close find" onClick=${() => quiet('find', null)}><${Icon} n="x" /></button></div>`;
}

// Agents often answer in Markdown. Show bold and code; everything else stays plain text. Never HTML.
const rich = (s) => s.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((p) => (/^\*\*.+\*\*$/.test(p) ? html`<b>${p.slice(2, -2)}</b>` : /^`.+`$/.test(p) ? html`<code>${p.slice(1, -1)}</code>` : p.replace(/^#{1,4} /gm, '')));
const OPEN = { queued: 1, running: 1 };
const STATUS = { queued: ['Waiting for agent', 'mute'], running: ['Working', ''], done: ['Done', 'ok'], failed: ['Failed', 'err'], stopped: ['Stopped', 'mute'] };
function Panel({ s }) {
  const [text, setText] = useState(''), [who, setWho] = useState(''), [att, setAtt] = useState(true), [err, setErr] = useState(''); const ref = useRef();
  useEffect(() => { const f = () => ref.current?.focus(); f(); return window.portico.on('focus-task', f); }, []);
  const agent = s.agents.find((a) => a.id === who) ?? s.agents[0], tab = s.ui.view === 'page' ? s.tabs.find((t) => t.id === s.active) : null;
  const send = () => { if (!text.trim() || !agent) return; call('sendTask', agent.id, text, att && !!tab).then(() => { setText(''); setErr(''); }, (e) => setErr(e.message)); };
  return html`<section class="panel"><header><span>Tasks</span><button class="ib" aria-label="Close tasks" onClick=${() => quiet('panel', false)}><${Icon} n="x" /></button></header>
    ${s.agents.length ? html`<div class="compose"><textarea ref=${ref} class="field" aria-label="Task" placeholder=${`What should ${agent.name} do?`} value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } }} />
      ${tab ? html`<label class="att"><input type="checkbox" checked=${att} onChange=${(e) => setAtt(e.target.checked)} /><span>Share this tab: ${tab.title || host(tab.url)}</span></label>` : null}
      <div class="row"><select aria-label="Agent" value=${agent.id} onChange=${(e) => setWho(e.target.value)}>${s.agents.map((a) => html`<option value=${a.id}>${a.name}</option>`)}</select><button class="go" aria-label="Send task" disabled=${!text.trim()} onClick=${send}><${Icon} n="send" /></button></div>${err ? html`<p class="err">${err}</p>` : null}</div>
    ${s.tasks.some((t) => t.status === 'running') && s.tasks.filter((t) => OPEN[t.status]).length > 1 ? html`<p class="count" role="status">${[['running', 'working'], ['queued', 'waiting']].map(([k, l]) => [s.tasks.filter((t) => t.status === k).length, l]).filter(([n]) => n).map(([n, l]) => `${n} ${l}`).join(', ')}</p>` : null}
    <div class="tasks">${s.tasks.length ? s.tasks.map((t) => { const a = s.agents.find((x) => x.id === t.agentId), [label, tone] = STATUS[t.status], p = t.progress.at(-1), ahead = s.tasks.filter((x) => x.agentId === t.agentId && x.status === 'running').length, late = t.status === 'queued' && !ahead && Date.now() - t.created > 20_000;
      return html`<article class="task" key=${t.id}><div class="h"><b>${a?.name ?? 'Removed agent'}</b>${ago(t.created)}<span class="s" style=${tone === 'ok' ? 'color:var(--ok)' : tone === 'err' ? 'color:var(--stop)' : ''}>${t.status === 'running' ? html`<i class="spin" style="width:11px;height:11px" />` : null}${label}</span></div>
        <div class="q">${t.text}</div>${t.tab ? html`<div class="p"><${Icon} n="link" s="12" /><span>${t.tab.title || host(t.tab.url)}</span></div>` : null}
        ${p && t.status === 'running' ? html`<div class="p">${p.text}</div>` : null}${late ? html`<div class="p">${a?.name ?? 'The agent'} has not picked this up. Check that it is running and listening.</div>` : t.status === 'queued' && ahead ? html`<div class="p">${ahead === 1 ? 'Starts when the running task is done.' : `Starts when one of the ${ahead} running tasks is done.`}</div>` : null}${t.result ? html`<div class="res">${rich(t.result)}</div>` : null}
        <div class="x">${['queued', 'running'].includes(t.status) ? html`<button class="btn danger" onClick=${() => quiet('stopTask', t.id)}>${t.status === 'queued' ? 'Cancel' : 'Stop'}</button>` : html`${t.result ? html`<button class="btn" onClick=${() => quiet('copyText', t.result)}>Copy</button>` : null}<button class="btn" onClick=${() => { setText(t.text); ref.current?.focus(); }}>Use Again</button><button class="btn" onClick=${() => quiet('removeTask', t.id)}>Remove</button>`}</div></article>`; })
      : html`<div class="empty" style="height:auto;padding-top:60px"><p>Tasks and their results appear here.</p></div>`}</div>`
    : html`<div class="empty"><h1>No agents yet</h1><p>Pair an agent, on this Mac or another computer, and you can hand it work from here.</p><button class="btn main" onClick=${() => quiet('view', 'agents')}>Pair an Agent</button></div>`}</section>`;
}

// ---------- settings
const Seg = ({ value, options, onPick, disabled, label }) => html`<div class="seg" role="group" aria-label=${label}>${options.map(([v, l, off]) => html`<button aria-pressed=${value === v} disabled=${disabled || off} onClick=${() => onPick(v)}>${l}</button>`)}</div>`;
const LEVELS = [['off', 'Off'], ['ask', 'Ask every time'], ['allow', 'Allow']], RANK = { off: 0, ask: 1, allow: 2 };

// Run in the folder that holds portico-agent.mjs. The file comes from the project's public repository.
const UPDATE = 'curl -fsSL https://raw.githubusercontent.com/SanjayDivakar123/portico/main/connector/portico-agent.mjs -o portico-agent.mjs.new && mv portico-agent.mjs.new portico-agent.mjs';
function AgentCard({ a, s }) {
  const [copied, setCopied] = useState(false), [err, setErr] = useState(''), [sure, setSure] = useState(false); const set = (kind, field, v) => call('grant', a.id, kind, field, v).then(() => setErr(''), (e) => setErr(e.message));
  const locked = !s.vault.unlocked, g = a.grant;
  const kinds = [['passwords', 'Passwords', 'Fill into pages', 'Only on the site each password was saved for. The agent does not see the password.'], ['cards', 'Cards', 'Fill into pages', 'A new site always asks you first, even with Allow. The agent does not see the number.']];
  return html`<div class="agent"><div class="hd"><${Icon} n="agent" /><div><div class="n">${a.name}</div><small class="mute">${a.paused ? 'Stopped' : a.busy ? 'Working now' : `Last seen ${ago(a.lastSeen)}`}${a.lastAddr && !/127\.0\.0\.1/.test(a.lastAddr) ? ` from ${a.lastAddr.replace('::ffff:', '')}` : ' on this Mac'}</small></div><span class="sp" />
      ${a.paused ? html`<button class="btn" onClick=${() => quiet('resume', a.id)}>Resume</button>` : html`<button class="btn" onClick=${() => quiet('stop', a.id)}>Stop</button>`}
      ${sure ? html`<button class="btn danger" onClick=${() => quiet('revoke', a.id)}>Remove Now</button><button class="btn" onClick=${() => setSure(false)}>Keep</button>` : html`<button class="btn danger" onClick=${() => setSure(true)}>Remove</button>`}</div>
    <div class="r"><div class="l">Tabs<small>${a.tabs === 'all' ? 'It can read and use every open tab.' : 'It can use tabs it opens and tabs you share in a task. They become ordinary tabs when it is done.'}</small></div><${Seg} label="Tabs" value=${a.tabs} options=${[['own', 'Its own'], ['all', 'All tabs']]} onPick=${(v) => quiet('tabsAccess', a.id, v)} /></div>
    <div class="r"><div class="l">Tasks at the same time<small>${a.connector === 1 ? 'More tasks than this wait their turn.' : 'Each runs on its own, with its own tabs. More tasks than this wait their turn.'}</small>${a.connector === 1 ? html`<small class="err">The connector on its computer is an older one and does one task at a time. Update it there: you do not have to pair again. <button class="link" onClick=${() => { quiet('copyText', UPDATE); setCopied(true); }}>${copied ? 'Copied' : 'Copy Update Command'}</button></small>` : null}</div><select aria-label="Tasks at the same time" value=${a.parallel ?? 3} onChange=${(e) => quiet('parallel', a.id, e.target.value)}>${Array.from({ length: 10 }, (_, i) => html`<option value=${i + 1} selected=${(a.parallel ?? 3) === i + 1}>${i + 1}</option>`)}</select></div>
    ${!s.vault.exists ? html`<div class="r"><div class="l">Passwords and cards<small>Off. Set up the vault to save some and share them.</small></div><button class="btn" onClick=${() => quiet('view', 'vault')}>Set Up Vault</button></div>`
    : locked ? html`<div class="r"><div class="l">Passwords and cards<small>${a.hint.passwords === 'off' && a.hint.cards === 'off' && (a.hint.save ?? 'off') === 'off' ? 'Off.' : `Passwords: ${LEVELS[RANK[a.hint.passwords]][1]}. Cards: ${LEVELS[RANK[a.hint.cards]][1]}. Save new: ${LEVELS[RANK[a.hint.save ?? 'off']][1]}.`} Unlock the vault to change this.</small></div><button class="btn" onClick=${() => quiet('view', 'vault')}>Unlock</button></div>`
    : kinds.map(([k, title, , note]) => html`<div class="r"><div class="l">${title}<small>${note}</small></div><${Seg} label=${title} value=${g[k].access} options=${LEVELS} onPick=${(v) => set(k, 'access', v)} /></div>
      ${g[k].access !== 'off' ? html`<div class="r sub"><div class="l">See the actual ${k === 'cards' ? 'card details' : 'password'}<small>The value is sent to the agent and its AI provider. Leave this off unless you need it.</small></div><${Seg} label=${`Reveal ${title}`} value=${RANK[g[k].reveal] > RANK[g[k].access] ? g[k].access : g[k].reveal} options=${LEVELS.map(([v, l]) => [v, l, RANK[v] > RANK[g[k].access]])} onPick=${(v) => set(k, 'reveal', v)} /></div>` : null}`)}
    ${s.vault.unlocked ? html`<div class="r"><div class="l">Save new passwords<small>Separate from the above: it can add logins, not read or use them. Changing a saved one always asks. A password you type into a task is seen by the agent and its AI provider.</small></div><${Seg} label="Save new passwords" value=${g.passwords.save} options=${LEVELS} onPick=${(v) => set('passwords', 'save', v)} /></div>` : null}
    ${err ? html`<div class="r err">${err}</div>` : null}</div>`;
}
function Pair({ s, close }) {
  const [name, setName] = useState(''), [where, setWhere] = useState('here'), [nets, setNets] = useState([]), [addr, setAddr] = useState(''), [p, setP] = useState(null), [err, setErr] = useState(''), [, tick] = useState(0), [copied, setCopied] = useState(false);
  const had = useRef(new Set(s.agents.map((a) => a.id))); const added = s.agents.find((a) => !had.current.has(a.id));
  useEffect(() => { call('addresses').then((n) => { setNets(n); setAddr(s.remote.address ?? n[0]?.address ?? ''); }); const t = setInterval(() => tick((x) => x + 1), 1000); return () => { clearInterval(t); quiet('cancelPair'); }; }, []);
  const make = async () => { setErr(''); try { if (where === 'there' && s.remote.address !== addr) await call('setRemote', addr); setP(await call('pair', { name, address: where === 'there' ? addr : null })); setCopied(false); } catch (e) { setErr(e.message); } };
  const left = p ? Math.max(0, Math.ceil((p.expires - Date.now()) / 1000)) : 0;
  if (added) return html`<div class="form"><div class="acts"><span style="color:var(--ok)"><${Icon} n="check" /></span><b>${added.name} is paired.</b><span class="sp" /><button class="btn main" onClick=${close}>Done</button></div><p class="mute">It can open its own tabs and take tasks. It has no access to passwords or cards until you turn that on below.</p></div>`;
  if (p) return html`<div class="form"><b>${where === 'here' ? 'Run this in Terminal on this Mac' : 'Run this in a terminal on the other computer'}</b><div class="cmd">${p.command}</div>
    <div class="acts"><button class="btn main" onClick=${() => { quiet('copyText', p.command); setCopied(true); }}>${copied ? 'Copied' : 'Copy Command'}</button>${left ? html`<span class="mute">Works once. Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}</span>` : html`<span class="err">Expired.</span><button class="btn" onClick=${make}>New Code</button>`}<span class="sp" /><button class="btn" onClick=${close}>Cancel</button></div>
    <p class="mute">Needs Node 18 or newer there. The command shows the next step for Claude Code, OpenClaw and other MCP apps.</p></div>`;
  return html`<form class="form" onSubmit=${(e) => { e.preventDefault(); make(); }}><label>Name<input class="field" autofocus value=${name} maxlength="40" placeholder="Claude on my laptop" onInput=${(e) => setName(e.target.value)} /></label>
    <div><${Seg} label="Where the agent runs" value=${where} options=${[['here', 'On this Mac'], ['there', 'On another computer', !nets.length]]} onPick=${setWhere} /></div>
    ${where === 'there' ? html`<label>Reach this Mac through<select class="field" value=${addr} onChange=${(e) => setAddr(e.target.value)}>${nets.map((n) => html`<option value=${n.address}>${n.label} (${n.address})</option>`)}</select></label><p class="mute">Both computers must be on that network. This opens an encrypted port on that address only, and only paired agents can use it.</p>` : null}
    ${err ? html`<p class="err">${err}</p>` : null}<div class="acts"><button class="btn main" disabled=${!name.trim()}>Create Code</button><button type="button" class="btn" onClick=${close}>Cancel</button></div></form>`;
}
function Agents({ s }) {
  const [pair, setPair] = useState(false);
  return html`<div><h1>Agents</h1><p class="lead">AI agents you have paired with this browser. You decide what each one can use. An agent cannot open this page or change these choices.</p>
    ${pair ? html`<${Pair} s=${s} close=${() => setPair(false)} />` : html`<div class="acts" style="margin-bottom:18px"><button class="btn main" onClick=${() => setPair(true)}><${Icon} n="plus" s="14" />Pair an Agent</button></div>`}
    ${s.agents.map((a) => html`<${AgentCard} key=${a.id} a=${a} s=${s} />`)}
    <h2>Other computers</h2><div class="opt" style="border:0;padding-top:0"><div class="l">${s.remote.address ? `Listening on ${s.remote.address}` : 'Off'}<small>${s.remote.address ? 'Encrypted. Paired agents only.' : 'Turned on when you pair an agent on another computer.'}</small>${s.remote.error ? html`<small class="err">${s.remote.error}</small>` : null}</div>${s.remote.address ? html`<button class="btn" onClick=${() => quiet('setRemote', null)}>Turn Off</button>` : null}</div></div>`;
}
function Pass({ s }) {
  const [a, setA] = useState(''), [b, setB] = useState(''), [err, setErr] = useState(''), [wait, setWait] = useState(false); const make = !s.vault.exists;
  const go = (e) => { e.preventDefault(); if (make && a !== b) return setErr('The two entries are different.'); setWait(true); call(make ? 'vaultCreate' : 'vaultUnlock', a).catch((x) => setErr(x.message)).finally(() => setWait(false)); };
  return html`<form class="form" style="max-width:420px" onSubmit=${go}><label>${make ? 'New vault passphrase' : 'Vault passphrase'}<input class="field" type="password" autofocus value=${a} onInput=${(e) => { setA(e.target.value); setErr(''); }} /></label>
    ${make ? html`<label>Repeat it<input class="field" type="password" value=${b} onInput=${(e) => { setB(e.target.value); setErr(''); }} /></label><p class="mute">At least 10 characters. It cannot be recovered: if you forget it, the vault cannot be opened.</p>` : null}
    ${err ? html`<p class="err">${err}</p>` : null}<div class="acts"><button class="btn main" disabled=${!a || wait}>${make ? 'Create Vault' : 'Unlock'}</button></div></form>`;
}
function ItemForm({ kind, item, done }) {
  const [v, setV] = useState(item ?? {}), [err, setErr] = useState(''); const f = (k, l, more = {}) => html`<label>${l}<input class="field" value=${v[k] ?? ''} onInput=${(e) => setV({ ...v, [k]: e.target.value })} ...${more} /></label>`;
  const save = (e) => { e.preventDefault(); call(kind === 'card' ? 'saveCard' : 'saveLogin', v).then(done, (x) => setErr(x.message)); };
  return html`<form class="form" onSubmit=${save}>${kind === 'login' ? html`<div class="two">${f('origin', 'Website', { placeholder: 'https://example.com', autofocus: true })}${f('title', 'Name (optional)')}</div><div class="two">${f('username', 'Username or email')}${f('password', 'Password', { type: 'password', placeholder: item ? 'Unchanged' : '' })}</div>`
    : html`<div class="two">${f('number', 'Card number', { inputmode: 'numeric', placeholder: item ? `Ends in ${item.last4}` : '', autofocus: true })}${f('holder', 'Name on card')}</div><div class="two">${f('exp', 'Expiry', { placeholder: 'MM/YY' })}${f('cvc', 'Security code (optional)', { type: 'password', placeholder: item?.hasCvc ? 'Unchanged' : '' })}</div><div class="two">${f('postal', 'Billing postcode (optional)')}${f('label', 'Label (optional)')}</div>`}
    ${err ? html`<p class="err">${err}</p>` : null}<div class="acts"><button class="btn main">Save</button><button type="button" class="btn" onClick=${done}>Cancel</button></div></form>`;
}
function VaultView({ s }) {
  const [items, setItems] = useState(null), [edit, setEdit] = useState(null), [shown, setShown] = useState({}), [note, setNote] = useState(''), [q, setQ] = useState(''), [chg, setChg] = useState(null);
  const load = () => call('vaultItems').then(setItems, () => setItems(null));
  useEffect(() => { setShown({}); setEdit(null); if (s.vault.unlocked) load(); else setItems(null); }, [s.vault.unlocked]);
  useEffect(() => { if (note) { const t = setTimeout(() => setNote(''), 5000); return () => clearTimeout(t); } }, [note]);
  if (!s.vault.unlocked || !items) return html`<div><h1>Passwords and Cards</h1><p class="lead">${s.vault.exists ? 'The vault is locked. Agents cannot use anything in it until you unlock it.' : 'Save passwords and cards in a vault that is encrypted on this Mac. Agents get none of it unless you allow it, per agent.'}</p><${Pass} s=${s} /></div>`;
  const done = () => { setEdit(null); load(); }, peek = (k, i, f) => (shown[i] ? setShown({ ...shown, [i]: null }) : call('reveal', k, i, f).then((v) => setShown({ ...shown, [i]: v })));
  const row = (k, i, title, sub, f) => (edit?.id === i.id ? html`<div style="padding:12px 12px 0"><${ItemForm} kind=${k} item=${i} done=${done} /></div>` : html`<div class="item" key=${i.id}><span class="mute"><${Icon} n=${k === 'card' ? 'card' : 'key'} /></span><div class="l"><div>${title}</div><div>${shown[i.id] ? html`<code>${shown[i.id]}</code>` : html`<small>${sub}</small>`}</div></div>
    <button class="btn" onClick=${() => peek(k, i.id, f)}>${shown[i.id] ? 'Hide' : 'Show'}</button><button class="btn" onClick=${() => { quiet('copy', k, i.id, f); setNote('Copied. The clipboard clears in 30 seconds.'); }}>Copy</button><button class="btn" onClick=${() => setEdit({ k, id: i.id })}>Edit</button>${k === 'login' && i.past?.length ? html`<button class="btn" title=${`Replaced ${ago(i.past[0])}`} onClick=${() => call('restorePassword', i.id).then(() => { setNote('The earlier password is back. The other one is kept.'); setShown({}); load(); })}>Undo Change</button>` : null}<button class="btn danger" onClick=${() => { if (edit?.del === i.id) call('removeItem', k, i.id).then(done); else setEdit({ del: i.id }); }}>${edit?.del === i.id ? 'Really Delete?' : 'Delete'}</button></div>`);
  const logins = items.logins.filter((l) => `${l.title} ${l.origin} ${l.username}`.toLowerCase().includes(q.toLowerCase()));
  return html`<div><h1>Passwords and Cards</h1><p class="lead">Encrypted on this Mac. Who can use them is set per agent under Agents.</p>
    <div class="acts"><button class="btn" onClick=${() => quiet('vaultLock')}><${Icon} n="lock" s="14" />Lock Now</button><button class="btn" onClick=${() => setChg(chg ? null : { a: '', b: '' })}>Change Passphrase</button><span class="mute" role="status">${note}</span></div>
    ${chg ? html`<form class="form" style="margin-top:12px" onSubmit=${(e) => { e.preventDefault(); call('vaultPass', chg.a, chg.b).then(() => { setChg(null); setNote('Passphrase changed.'); }, (x) => setChg({ ...chg, err: x.message })); }}><div class="two"><label>Current passphrase<input type="password" class="field" value=${chg.a} onInput=${(e) => setChg({ ...chg, a: e.target.value })} /></label><label>New passphrase<input type="password" class="field" value=${chg.b} onInput=${(e) => setChg({ ...chg, b: e.target.value })} /></label></div>${chg.err ? html`<p class="err">${chg.err}</p>` : null}<div class="acts"><button class="btn main">Change</button></div></form>` : null}
    <h2>Passwords<span class="sp" />${items.logins.length > 6 ? html`<input class="field" style="width:170px;height:28px;font-weight:400" placeholder="Search" value=${q} onInput=${(e) => setQ(e.target.value)} />` : null}<button class="btn" onClick=${() => call('importCsv').then((r) => { if (r) { setNote(`${r.added} added, ${r.skipped} skipped. Delete the CSV file: it is not encrypted.`); load(); } }, (e) => setNote(e.message))}>Import CSV</button><button class="btn" onClick=${() => setEdit({ k: 'login', add: true })}>Add</button></h2>
    ${edit?.add && edit.k === 'login' ? html`<${ItemForm} kind="login" done=${done} />` : null}${logins.length ? html`<div class="list">${logins.map((l) => row('login', l, l.title, `${l.username ? `${l.username} · ` : ''}${host(l.origin)}`, 'password'))}</div>` : html`<p class="mute">${q ? 'Nothing matches.' : 'No saved passwords.'}</p>`}
    ${s.settings.neverSave?.length ? html`<h2>Never offered</h2><div class="list">${s.settings.neverSave.map((x) => html`<div class="item" key=${x}><div class="l"><div>${host(x)}</div></div><button class="btn" onClick=${() => quiet('allowSave', x)}>Offer Again</button></div>`)}</div>` : null}
    <h2>Cards<span class="sp" /><button class="btn" onClick=${() => setEdit({ k: 'card', add: true })}>Add</button></h2>
    ${edit?.add && edit.k === 'card' ? html`<${ItemForm} kind="card" done=${done} />` : null}${items.cards.length ? html`<div class="list">${items.cards.map((c) => html`${row('card', c, c.label, `${c.brand} ending in ${c.last4} · ${c.exp}`, 'number')}${c.origins.length ? html`<div class="item" style="min-height:0;padding-top:4px;border:0"><small class="l">Agents with Allow can use it without asking on ${c.origins.map((o) => { const [site, via] = o.split(' via '); return `${host(site)}${via ? ` (${via})` : ''}`; }).join(', ')}.</small><button class="btn" onClick=${() => call('forgetSites', c.id).then(load)}>Forget Sites</button></div>` : null}`)}</div>` : html`<p class="mute">No saved cards.</p>`}</div>`;
}
function ActivityView() {
  const [rows, setRows] = useState([]); useEffect(() => { const f = () => call('audit').then(setRows); f(); return window.portico.on('audit', f); }, []);
  return html`<div><h1>Vault Activity</h1><p class="lead">Every time an agent used, or tried to use, a saved password or card. Values are never written here.</p>
    ${rows.length ? html`<table><thead><tr><th>When</th><th>Agent</th><th>What</th><th>Site</th><th>Result</th></tr></thead><tbody>${rows.map((r) => html`<tr><td class="w">${new Date(r.t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td><td>${r.agent}</td><td>${{ list: 'Listed', fill: 'Fill', reveal: 'Read value of', save: 'Save' }[r.action] ?? r.action} ${r.item ?? (r.kind === 'card' ? 'cards' : r.action === 'save' ? 'a password' : 'passwords')}${r.field ? ` (${r.field})` : ''}</td><td>${r.site ? host(r.site) : ''}</td><td>${r.outcome}</td></tr>`)}</tbody></table>` : html`<p class="mute">Nothing yet.</p>`}</div>`;
}
function BookmarksView({ s }) {
  const [all, setAll] = useState([]), [q, setQ] = useState(''); useEffect(() => { call('bookmarks').then(setAll); }, [s.bookmarks.count]);
  const hits = all.filter((b) => `${b.title} ${b.url} ${b.folder}`.toLowerCase().includes(q.toLowerCase())), groups = new Map(); for (const b of hits.slice(0, 400)) groups.set(b.folder, [...(groups.get(b.folder) ?? []), b]);
  return html`<div><h1>Bookmarks</h1><p class="lead">Press ⇧⌘D on a page to save it. Bookmarks also show up when you type in the command bar.</p>
    ${all.length ? html`<input class="field" placeholder=${`Search ${all.length} bookmarks`} aria-label="Search bookmarks" value=${q} onInput=${(e) => setQ(e.target.value)} />` : html`<div class="acts"><button class="btn main" onClick=${() => quiet('view', 'import')}>Import Bookmarks</button></div>`}
    ${[...groups].map(([f, list]) => html`<h2 key=${f}>${f || 'Bookmarks'}</h2><div class="list">${list.map((b) => html`<div class="item" key=${b.id}><button class="l" onClick=${() => quiet('openBookmark', b.id)}><div>${b.title}</div><div><small>${host(b.url)}</small></div></button><button class="btn danger" onClick=${() => quiet('removeBookmark', b.id)}>Remove</button></div>`)}</div>`)}
    ${hits.length > 400 ? html`<p class="mute" style="margin-top:12px">Showing the first 400. Search to narrow this down.</p>` : null}${all.length && !hits.length ? html`<p class="mute" style="margin-top:14px">Nothing matches.</p>` : null}</div>`;
}
// ---------- history
const clock = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }), short = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' }), site = (u) => { try { return new URL(u).origin; } catch { return ''; } };
/** One line. Only drawn again when something in it changed: there can be thousands. */
class Visit extends Component {
  shouldComponentUpdate(n) { const a = this.props; return a.on !== n.on || a.icon !== n.icon || a.r.title !== n.r.title || a.r.t !== n.r.t; }
  render({ r, on, icon, act, closed }) {
    const name = r.title || host(r.url), time = !r.t ? '' : closed && new Date(r.t).toDateString() !== new Date().toDateString() ? short.format(r.t) : clock.format(r.t);
    return html`<li class=${`visit ${on ? 'on' : ''}`}>${closed ? null : html`<input type="checkbox" aria-label=${`Select ${name}`} checked=${on} onClick=${(e) => act.current.pick(r.url, e.shiftKey)} />`}
      <button class="open" title=${r.url} aria-label=${[name, host(r.url), time].filter(Boolean).join(', ')} onClick=${(e) => act.current.open(r.url, e.metaKey, closed)} onAuxClick=${(e) => e.button === 1 && act.current.open(r.url, true, closed)} onKeyDown=${(e) => act.current.key(e, r.url, closed)}><span class="w">${time}</span><${Fav} t=${{ favicon: icon }} /><span class="t">${name}</span><small>${host(r.url)}</small></button>
      <button class="ib" title=${closed ? 'Remove from this list' : 'Delete from history'} aria-label=${closed ? `Remove ${name} from closed tabs` : `Delete ${name} from history`} onClick=${(e) => act.current.del(r.url, closed, e.currentTarget)}><${Icon} n="x" s="13" /></button></li>`;
  }
}
const STEP = 200;
function HistoryView({ s }) {
  const [q, setQ] = useState(''), [limit, setLimit] = useState(STEP), [d, setD] = useState(null), [sel, setSel] = useState(new Set()), [note, setNote] = useState(''), [wide, setWide] = useState(false);
  const root = useRef(), field = useRef(), more = useRef(), turn = useRef(0), from = useRef(null), next = useRef(null), act = useRef({});
  const load = () => { const me = ++turn.current; return call('history', q, limit).then((r) => { if (me === turn.current) setD(r); }, (e) => setNote(e.message)); };
  // Visits made while this page is open are left out until something else changes, so the list does not move under the pointer.
  useEffect(() => { load(); }, [q, limit, s.history.rev]);
  useEffect(() => { const f = () => { field.current?.focus(); field.current?.select(); }; f(); return window.portico.on('focus-history', f); }, []);
  useEffect(() => { const day = new Date().getDate(), t = setInterval(() => new Date().getDate() !== day && load(), 30_000); return () => clearInterval(t); }, [d]);
  useEffect(() => { if (!d?.more || !more.current) return; const o = new IntersectionObserver((x) => x.some((y) => y.isIntersecting) && setLimit(limit + STEP * 2), { root: root.current.closest('.body'), rootMargin: '900px' }); o.observe(more.current); return () => o.disconnect(); }, [d]);
  const rows = () => [...root.current.querySelectorAll('.visit .open')];
  // After a delete the keyboard stays where it was instead of jumping to the top.
  useEffect(() => { if (next.current === null) return; const l = rows(), b = l[Math.min(next.current, l.length - 1)]; next.current = null; (b ?? field.current)?.focus(); }, [d]);
  const search = (v) => { setQ(v); setLimit(STEP); setSel(new Set()); from.current = null; setNote(''); root.current.closest('.body').scrollTop = 0; };
  const remove = (what) => call('historyDelete', what).then((r) => { if (r.canceled) { next.current = null; return; } setSel(new Set()); from.current = null; setNote(r.saved === false ? 'Deleted here, but this Mac could not write to disk yet. Portico keeps trying.' : r.deleted ? `${count(r.deleted, 'page')} deleted.` : 'Nothing to delete.'); }, (e) => setNote(e.message));
  act.current = {
    open: (url, back, closed) => { if (back) setNote('Opened in the background.'); quiet(closed ? 'closedOpen' : 'historyOpen', url, back); },
    pick: (url, shift) => {
      const all = d.days.flatMap((x) => x.rows.map((r) => r.url)), a = all.indexOf(from.current), b = all.indexOf(url), on = !sel.has(url), to = new Set(sel);
      for (const u of shift && a >= 0 ? all.slice(Math.min(a, b), Math.max(a, b) + 1) : [url]) if (on) to.add(u); else to.delete(u); from.current = url; setSel(to);
    },
    del: (url, closed, el) => { next.current = el ? rows().indexOf(el.closest('.visit').querySelector('.open')) : null; if (closed) quiet('closedRemove', url); else remove({ urls: [url] }); },
    key: (e, url, closed) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const l = rows(), i = l.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1); if (i < 0) field.current.focus(); else l[i]?.focus(); }
      else if (e.key === 'Enter' && e.metaKey) { e.preventDefault(); act.current.open(url, true, closed); }
      else if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); if (sel.size && !closed) remove({ urls: [...sel] }); else act.current.del(url, closed, e.currentTarget); }
    },
  };
  const closed = d?.closed ?? [], few = wide || q ? closed.slice(0, 200) : closed.slice(0, 3);
  const list = useMemo(() => d && html`${few.length ? html`<section aria-label="Recently closed"><h2>Recently closed${closed.length > 3 && !q ? html`<span class="sp" /><button class="btn" aria-expanded=${wide} onClick=${() => setWide(!wide)}>${wide ? 'Show Fewer' : `Show All ${closed.length}`}</button>` : null}</h2><ul class="list" role="list">${few.map((r) => html`<${Visit} key=${r.url} r=${r} icon=${d.icons[site(r.url)]} on=${false} act=${act} closed=${true} />`)}</ul></section>` : null}
    ${d.days.map((x) => html`<section key=${x.day} aria-label=${x.label}><h2>${x.label}<small class="mute">${x.count.toLocaleString()}</small><span class="sp" />${q ? null : html`<button class="btn" aria-label=${`Delete everything from ${x.label}`} onClick=${() => remove({ day: x.day })}>Delete Day</button>`}</h2><ul class="list" role="list">${x.rows.map((r) => html`<${Visit} key=${r.url} r=${r} icon=${d.icons[site(r.url)]} on=${sel.has(r.url)} act=${act} />`)}</ul></section>`)}`, [d, sel, wide]);
  return html`<div ref=${root} class="hist" onKeyDown=${(e) => { if (e.key === 'Escape' && (sel.size || q)) { if (sel.size) setSel(new Set()); else search(''); } }}><h1>History</h1><p class="lead">Each page is listed once, at your latest visit. Stored only on this Mac. Agents cannot see or change it.</p>
    <div class="tools"><input ref=${field} class="field" type="search" placeholder="Search by title or address" aria-label="Search history" value=${q} onInput=${(e) => search(e.target.value)} onKeyDown=${(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); rows()[0]?.focus(); } }} />
      <div class="acts">${sel.size ? html`<button class="btn danger" onClick=${() => remove({ urls: [...sel] })}>Delete ${sel.size.toLocaleString()} Selected</button><button class="btn" onClick=${() => setSel(new Set())}>Clear Selection</button>`
        : q ? (d?.total ? html`<button class="btn" onClick=${() => call('historyUrls', q).then((u) => setSel(new Set(u)))}>Select All ${d.total.toLocaleString()} Found</button>` : null)
        : d?.all || closed.length ? html`<button class="btn" onClick=${() => remove({ range: 'hour' })}>Delete Last Hour</button><button class="btn" onClick=${() => remove({ range: 'today' })}>Delete Today</button><button class="btn danger" onClick=${() => remove({ range: 'all' })}>Delete All…</button>` : null}<span class="mute" role="status">${note}</span></div></div>
    ${list}${d?.more ? html`<button ref=${more} class="btn" style="margin-top:14px" onClick=${() => setLimit(limit + STEP * 2)}>Show More</button>` : null}
    ${d && !d.total ? html`<p class="mute" style="margin-top:22px">${q ? (closed.length ? 'Nothing else matches.' : 'Nothing matches.') : 'Nothing here yet. Pages you visit are listed here, newest first.'}</p>` : null}</div>`;
}
const count = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
function ImportView({ s }) {
  const [found, setFound] = useState(null), [src, setSrc] = useState(null), [prof, setProf] = useState(null), [pick, setPick] = useState(''), [see, setSee] = useState(null), [want, setWant] = useState({ bookmarks: true, history: true, pinned: true, open: true, extensions: true }), [err, setErr] = useState(null), [wait, setWait] = useState(false), [done, setDone] = useState(null), [steps, setSteps] = useState([]), [csv, setCsv] = useState(null), turn = useRef(0); // answers for a browser you have since left are dropped
  useEffect(() => { call('importSources').then(setFound); return () => quiet('importDone'); }, []);
  const load = (b, p) => { const me = ++turn.current, mine = (f) => (v) => me === turn.current && f(v); setPick(p); setSee(null); setErr(null); setWait(true); setTimeout(() => call('importPreview', b.id, p).then(mine(setSee), mine((e) => setErr(e.message))).finally(mine(() => setWait(false))), 30); };
  const choose = (b) => { const me = ++turn.current; setWait(false); setPick(''); setSrc(b); setProf(null); setSee(null); setErr(null); setDone(null); setCsv(null); call('passwordSteps', b.id).then(setSteps); call('importProfiles', b.id).then((r) => { if (me !== turn.current) return; setProf(r); if (r.profiles.length === 1) load(b, r.profiles[0].id); if (!r.profiles.length) setErr(`${b.name} has no profile with data in it.`); }, (e) => me === turn.current && setErr(e.message)); };
  const blocked = err && /blocking access/.test(err), run = () => { setWait(true); call('importRun', { ...want, from: `${src.id}:${pick}` }).then((r) => { setDone(r); setSee(null); }, (e) => setErr(e.message)).finally(() => setWait(false)); };
  const row = (k, title, n, note) => html`<label class=${`opt ${n ? '' : 'off'}`}><input type="checkbox" disabled=${!n} checked=${!!n && want[k]} onChange=${(e) => setWant({ ...want, [k]: e.target.checked })} /><div class="l">${title}<small>${n ? note : 'None found'}</small></div></label>`;
  const got = done && [done.tabs && (done.tabs.tabs || done.tabs.spaces) ? `${count(done.tabs.tabs, 'tab')}${done.tabs.spaces ? ` in ${count(done.tabs.spaces, 'new space')}` : ''}` : null, done.bookmarks?.added ? count(done.bookmarks.added, 'bookmark') : null, done.history?.added ? count(done.history.added, 'history entry', 'history entries') : null].filter(Boolean);
  return html`<div>${s.first ? html`<h1>Welcome to Portico</h1><p class="lead">Bring your things over from the browser you use now, or start empty. You can do this later under Settings.</p>` : html`<h1>Import from Another Browser</h1><p class="lead">Copies things into Portico. Nothing in the other browser is changed, and importing twice does not make duplicates.</p>`}
    ${found?.length ? html`<div class="srcs" role="group" aria-label="Browser">${found.map((b) => html`<button key=${b.id} aria-pressed=${src?.id === b.id} onClick=${() => choose(b)}><b data-b=${b.id}>${b.name[0]}</b>${b.name}</button>`)}</div>` : found ? html`<p class="mute">No other browser was found on this Mac.</p>` : null}
    ${s.first ? html`<div class="acts" style="margin-top:16px"><button class="btn" onClick=${() => quiet('importDone').then(() => quiet('view', 'page'))}>Start Empty</button></div>` : null}
    ${prof && prof.profiles.length > 1 ? html`<h2>Profile</h2><div class="acts" style="flex-wrap:wrap"><${Seg} label="Profile" value=${pick} options=${prof.profiles.map((p) => [p.id, p.name])} onPick=${(p) => load(src, p)} /></div>` : null}
    ${wait ? html`<p class="mute" style="margin-top:16px;display:flex;gap:8px;align-items:center"><i class="spin" />Reading ${src?.name}…</p>` : null}
    ${blocked ? html`<div class="form" style="margin-top:18px"><b>macOS is protecting ${src.name}’s files</b><ol><li>Open Full Disk Access in System Settings</li><li>Turn on Portico (use + to add it if it is not listed)</li><li>Quit and reopen Portico, then come back here</li></ol><div class="acts"><button class="btn main" onClick=${() => quiet('openAccess')}>Open System Settings</button><button class="btn" onClick=${() => choose(src)}>Try Again</button></div><p class="mute">You can turn it off again after the import.</p></div>` : err ? html`<p class="err" style="margin-top:16px">${err}</p>` : null}
    ${see ? html`<h2>What to bring over</h2>${row('pinned', src.id === 'arc' ? 'Spaces and pinned tabs' : 'Pinned tabs', see.pinned || (src.id === 'arc' ? see.spaces.length : 0), src.id === 'arc' ? `${count(see.spaces.length, 'space')}, ${count(see.pinned, 'pinned tab')}. Folders are kept.` : `${count(see.pinned, 'tab')}, in a space called ${src.name}`)}${row('open', 'Open tabs', see.open, `${count(see.open, 'tab')}. They load when you click them.`)}${row('bookmarks', 'Bookmarks', see.bookmarks, count(see.bookmarks, 'bookmark'))}${row('history', 'History', see.history, `${count(see.history, 'page')}${see.history >= 10000 ? ', the most recent ones' : ''}. Used for suggestions.`)}${row('extensions', 'Extension list', see.extensions, `${count(see.extensions, 'extension')}. You choose which to install again.`)}
      ${see.problems.map((p) => html`<p class="err" style="margin-top:8px">${p}</p>`)}${prof?.open ? html`<p class="mute" style="margin-top:10px">${src.name} is open. That is fine, but its last few seconds may be missing.</p>` : null}
      <div class="acts" style="margin-top:16px"><button class="btn main" disabled=${wait || !Object.entries(want).some(([k, v]) => v && see[k])} onClick=${run}>Import from ${src.name}</button></div>` : null}
    ${done ? html`<div class="form" style="margin-top:18px" role="status"><div class="acts"><span style="color:var(--ok)"><${Icon} n="check" /></span><b>${got.length ? `Added ${got.join(', ')}.` : 'Everything was already here.'}</b></div>${done.extensions?.length ? html`<${Again} list=${done.extensions} s=${s} />` : null}<div class="acts"><button class="btn main" onClick=${() => quiet('view', 'page')}>Go to Tabs</button></div></div>` : null}
    ${src && !blocked ? html`<h2>Passwords from ${src.name}</h2><p class="mute">These are separate. ${src.id === 'safari' ? 'The Passwords app' : src.name} exports them itself after you confirm, and Portico puts them in your encrypted vault. The export file is not encrypted, so delete it afterwards.</p><ol>${steps.map((x) => html`<li>${x}</li>`)}</ol>
      <div class="acts">${s.vault.unlocked ? html`<button class="btn" onClick=${() => call('importCsv').then((r) => r && setCsv(r), (e) => setCsv({ err: e.message }))}>Choose Export File</button>` : html`<button class="btn" onClick=${() => quiet('view', 'vault')}>${s.vault.exists ? 'Unlock Vault' : 'Set Up Vault'}</button>`}${csv?.file ? html`<button class="btn danger" onClick=${() => call('deleteCsv').then(() => setCsv({ ...csv, file: null, gone: true }), (e) => setCsv({ err: e.message }))}>Delete ${csv.file}</button>` : null}</div>
      ${csv ? html`<p class=${csv.err ? 'err' : 'mute'} style="margin-top:8px" role="status">${csv.err ?? `${count(csv.added, 'password')} added, ${csv.skipped} skipped (already saved, or not a secure website).${csv.gone ? ' The export file is deleted.' : ''}`}</p>` : null}` : null}
    <h2>Not copied</h2><p class="mute">Logins (cookies) stay where they are, so you will sign in to each site again. Saved cards are not copied either.</p></div>`;
}
function ExtensionsView({ s }) {
  const [link, setLink] = useState(''), [err, setErr] = useState(''), [wait, setWait] = useState(''), [sure, setSure] = useState(null); const go = (what, ...a) => { setErr(''); setWait(what); return call(what, ...a).then((r) => { setWait(''); return r; }, (e) => { setWait(''); setErr(e.message); }); };
  return html`<div><h1>Extensions</h1><p class="lead">Add-ons made for Chrome. Many work, some only partly, because Portico does not have every Chrome feature. Agents cannot add, change or use them.</p>
    <form class="acts" onSubmit=${(e) => { e.preventDefault(); if (link.trim()) go('extensionPrepare', link).then((r) => r && setLink('')); }}><input class="field" aria-label="Chrome Web Store address" placeholder="Paste a Chrome Web Store address" value=${link} onInput=${(e) => { setLink(e.target.value); setErr(''); }} /><button class="btn main" disabled=${!link.trim() || wait === 'extensionPrepare'}>${wait === 'extensionPrepare' ? 'Getting it…' : 'Add'}</button></form>
    <div class="acts" style="margin-top:8px"><button class="btn" onClick=${() => quiet('choose', { kind: 'url', url: 'https://chromewebstore.google.com/' }, 'new')}>Open Chrome Web Store</button><button class="btn" onClick=${() => go('extensionFolder')}>Load from a Folder</button>${s.extensions.some((x) => x.source === 'store') ? html`<button class="btn" disabled=${wait === 'extensionUpdate'} onClick=${() => go('extensionUpdate')}>${wait === 'extensionUpdate' ? 'Checking…' : 'Check for New Versions'}</button>` : null}</div>
    ${err ? html`<p class="err" role="alert" style="margin-top:10px">${err}</p>` : null}
    ${s.elsewhere.length ? html`<h2>On your other Macs</h2><${Again} s=${s} list=${s.elsewhere.map((x) => ({ ...x, store: true, on: true }))} />` : null}
    ${s.extensions.length ? html`<h2>Yours</h2>${s.extensions.map((x) => html`<div class=${`ext ${x.enabled ? '' : 'off'}`} key=${x.id}><div class="hd">${x.icon ? html`<img src=${x.icon} width="32" height="32" alt="" />` : html`<span class="xi"><${Icon} n="puzzle" /></span>`}<div class="l"><b>${x.name}</b> <small class="mute">${x.version}${x.folder ? ' · from a folder' : ''}</small><div class="mute">${x.about}</div></div><label class="onoff"><input type="checkbox" checked=${x.enabled} aria-label=${`${x.name} on`} onChange=${(e) => go('extensionEnable', x.id, e.target.checked)} />${x.enabled ? 'On' : 'Off'}</label></div>
      ${x.error ? html`<p class="err">It does not start: ${x.error}</p>` : null}${x.next ? html`<div class="note">Version ${x.next.version} wants to do more: ${x.next.more.join('; ')}. <button class="link" onClick=${() => go('extensionPrepare', x.id)}>Review</button></div>` : null}
      <ul class="notes">${x.can.map((c) => html`<li>${c}</li>`)}${x.lacks.length ? html`<li class="mute">May miss: ${x.lacks.join(', ')}</li>` : null}</ul>
      <div class="acts">${x.options ? html`<button class="btn" disabled=${!x.enabled} onClick=${() => quiet('extensionOptions', x.id)}>Options</button>` : null}<button class="btn danger" onClick=${() => (sure === x.id ? go('extensionRemove', x.id) : setSure(x.id))}>${sure === x.id ? 'Really Remove?' : 'Remove'}</button></div></div>`)}` : null}</div>`;
}
const Again = ({ list, s }) => html`<div class="list">${list.map((x) => html`<div class="item" key=${x.id}><div class="l"><div>${x.name}</div><div><small>${x.store ? (x.on ? '' : 'Was turned off') : 'Firefox add-on. Look for a Chrome version.'}</small></div></div>${x.store ? (s.extensions.some((y) => y.id === x.id) ? html`<span class="mute" style="padding-right:8px">Added</span>` : html`<${AddAgain} id=${x.id} />`) : null}</div>`)}</div>`;
function AddAgain({ id }) { const [st, setSt] = useState(''); return html`${st && st !== 'wait' ? html`<small class="err">${st}</small>` : null}<button class="btn" disabled=${st === 'wait'} onClick=${() => { setSt('wait'); call('extensionPrepare', id).then(() => setSt(''), (e) => setSt(e.message)); }}>${st === 'wait' ? 'Getting it…' : 'Add'}</button>`; }
function SyncView({ s }) {
  const y = s.sync, [mode, setMode] = useState(null), [nets, setNets] = useState([]), [addr, setAddr] = useState(''), [code, setCode] = useState(null), [link, setLink] = useState(''), [err, setErr] = useState(''), [wait, setWait] = useState(false), [copied, setCopied] = useState(false), [sure, setSure] = useState(null), [, tick] = useState(0), [name, setName] = useState(y.name), had = useRef(y.peers.length);
  useEffect(() => { call('addresses').then((n) => { setNets(n); setAddr(s.remote.address ?? n[0]?.address ?? ''); }); const t = setInterval(() => tick((x) => x + 1), 1000); return () => { clearInterval(t); quiet('syncCancel'); }; }, []);
  useEffect(() => { if (y.peers.length > had.current && mode === 'give') { setMode(null); setCode(null); } had.current = y.peers.length; }, [y.peers.length]);
  const give = async () => { setErr(''); try { if (s.remote.address !== addr) await call('setRemote', addr); setCode(await call('syncCode', addr)); setCopied(false); } catch (e) { setErr(e.message); } }, join = (e) => { e.preventDefault(); setErr(''); setWait(true); call('syncJoin', link).then(() => { setMode(null); setLink(''); }, (x) => setErr(x.message)).finally(() => setWait(false)); }, left = code ? Math.max(0, Math.ceil((code.expires - Date.now()) / 1000)) : 0;
  const share = (k, title, note) => html`<label class="opt"><div class="l">${title}<small>${note}</small></div><input type="checkbox" checked=${y.share[k]} disabled=${!s.vault.exists && !y.share[k]} onChange=${(e) => quiet('syncSet', k, e.target.checked)} /></label>`;
  return html`<div><h1>Sync</h1><p class="lead">Keeps spaces, tabs, bookmarks, the search engine and the list of extensions the same on your own Macs. They talk to each other directly and encrypted, over Tailscale or your local network. Nothing goes through a server.</p>
    ${y.removed ? html`<div class="note">${y.removed} removed this Mac from sync. Everything that was here stays.</div>` : null}
    ${mode === 'give' ? html`<div class="form"><b>Add another Mac</b>${code && left ? html`<p class="mute">On the other Mac, open Settings, Sync, Join, and paste this:</p><div class="cmd">${code.link}</div><div class="acts"><button class="btn main" onClick=${() => { quiet('copyText', code.link); setCopied(true); }}>${copied ? 'Copied' : 'Copy'}</button><span class="mute">Works once. Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}</span><span class="sp" /><button class="btn" onClick=${() => { setMode(null); setCode(null); quiet('syncCancel'); }}>Cancel</button></div>`
      : html`<label>Reach this Mac through<select class="field" value=${addr} onChange=${(e) => setAddr(e.target.value)}>${nets.map((n) => html`<option value=${n.address}>${n.label} (${n.address})</option>`)}</select></label><p class="mute">Both Macs must be on that network. This opens an encrypted port on that address only. This Mac has to be on for the others to sync.</p><div class="acts"><button class="btn main" disabled=${!addr} onClick=${give}>${code ? 'New Code' : 'Create Code'}</button><button class="btn" onClick=${() => setMode(null)}>Cancel</button></div>`}</div>`
    : mode === 'join' ? html`<form class="form" onSubmit=${join}><label>Code from the other Mac<input class="field" autofocus value=${link} placeholder="portico-sync://…" onInput=${(e) => { setLink(e.target.value); setErr(''); }} /></label><p class="mute">Tabs and bookmarks of both Macs are put together. Nothing is removed.</p><div class="acts"><button class="btn main" disabled=${!link.trim() || wait}>${wait ? 'Joining…' : 'Join'}</button><button type="button" class="btn" onClick=${() => { setMode(null); setErr(''); }}>Cancel</button></div></form>`
    : html`<div class="acts"><button class="btn main" onClick=${() => setMode('give')}>Add Another Mac</button><button class="btn" onClick=${() => setMode('join')}>Join With a Code</button>${y.peers.length ? html`<button class="btn" onClick=${() => quiet('syncNow')}>Sync Now</button>` : null}</div>`}
    ${err ? html`<p class="err" role="alert" style="margin-top:8px">${err}</p>` : null}
    ${y.peers.length ? html`<h2>Your other Macs</h2><div class="list">${y.peers.map((p) => html`<div class="item" key=${p.device}><span class="mute"><${Icon} n="macs" /></span><div class="l"><div>${p.name}</div><div><small class=${p.error ? 'err' : ''} style=${p.error ? 'color:var(--stop);white-space:normal' : ''}>${p.error ?? (p.last ? `Synced ${ago(p.last)}` : 'Waiting for it')}</small></div></div><button class="btn danger" onClick=${() => (sure === p.device ? (setSure(null), quiet('syncRemove', p.device)) : setSure(p.device))}>${sure === p.device ? 'Really Remove?' : 'Remove'}</button></div>`)}</div><p class="mute" style="margin-top:8px">Removing a Mac stops sync. What it already has stays on it, so also delete things there if you give it away.</p>` : null}
    <h2>Also sync</h2>${share('passwords', 'Passwords', 'Off unless you turn it on here and on the other Mac. Only while both vaults are unlocked. Each Mac keeps its own vault and passphrase.')}${share('cards', 'Cards', 'Same as above.')}
    <h2>This Mac</h2><div class="opt"><div class="l">Name<small>How it shows up on your other Macs.</small></div><input class="field" style="width:210px" value=${name} maxlength="40" onInput=${(e) => setName(e.target.value)} onBlur=${() => name.trim() && name !== y.name && quiet('syncSet', 'name', name)} /></div>
    <p class="mute" style="margin-top:14px">If the same thing was changed on two Macs, the later change wins; a password that loses is kept with the login. Agents, their permissions and what you allowed them never sync. Neither do sign-ins on websites, history or tasks.</p></div>`;
}
const size = (n) => `${Math.round(n / 1e6)} MB`;
const Notes = ({ list }) => html`<ul class="notes">${list.map((n) => html`<li>${n}</li>`)}</ul>`;
function Updates({ s }) {
  const u = s.update, f = u.found, [err, setErr] = useState(''), go = (n) => () => { setErr(''); call(n).catch((e) => setErr(e.message)); }, busy = ['checking', 'downloading', 'installing'].includes(u.status);
  const title = { checking: 'Checking…', current: 'Portico is up to date', available: `Version ${f?.version} is available`, downloading: `Downloading version ${f?.version}`, ready: `Version ${f?.version} is ready`, installing: 'Restarting…' }[u.status] ?? `Portico ${u.current}`;
  return html`<div><h1>Updates</h1><p class="lead">You have version ${u.current}. ${u.checked ? `Last checked ${ago(u.checked)}.` : 'Not checked yet.'}</p>
    ${u.note ? html`<div class="note" role="status">${u.note}</div>` : null}
    <div class="form upbox"><div class="acts"><span class="ic"><${Icon} n=${u.status === 'current' ? 'check' : 'update'} /></span><div class="l" role="status"><b>${title}</b><small class="mute">${u.disabled ?? (u.status === 'downloading' ? `${u.progress}% of ${size(f.size)}. You can keep browsing.` : u.status === 'ready' ? 'Portico closes and opens again. Your tabs come back; the vault will be locked.' : u.status === 'available' ? size(f.size) : '')}</small></div>
        ${u.disabled ? null : u.status === 'ready' ? html`<button class="btn main" onClick=${go('updateInstall')}>Restart to Update</button>` : u.status === 'available' && !u.place ? html`<button class="btn main" onClick=${go('updateDownload')}>Download</button>` : html`<button class="btn" disabled=${busy} onClick=${go('updateCheck')}>Check Now</button>`}</div>
      ${u.status === 'downloading' ? html`<div class="bar" role="progressbar" aria-valuenow=${u.progress} aria-valuemin="0" aria-valuemax="100"><i style=${`width:${u.progress}%`} /></div>` : null}
      ${err || u.error ? html`<p class="err">${err || u.error}</p>` : null}
      ${f?.notes.length && ['available', 'downloading', 'ready'].includes(u.status) ? html`<div><b>What’s new in ${f.version}</b><${Notes} list=${f.notes} /></div>` : null}</div>
    ${u.place === 'move' ? html`<div class="form"><b>Move Portico to Applications first</b><p class="mute">It is running from a place where it cannot update itself, such as Downloads. Moving it keeps your tabs, passwords and agents.</p><div class="acts"><button class="btn main" onClick=${go('moveApp')}>Move to Applications</button></div></div>`
    : u.place === 'permission' ? html`<div class="form"><b>Portico cannot replace itself here</b><p class="mute">Your Mac account may not change apps in this folder. Ask an administrator, or drag Portico to the Applications folder inside your home folder.</p></div>` : null}
    <label class="opt"><div class="l">Update automatically<small>Checks every few hours and downloads in the background. It only restarts when you press Restart.</small></div><input type="checkbox" checked=${s.settings.autoUpdate} onChange=${(e) => quiet('setting', 'autoUpdate', e.target.checked)} /></label>
    ${s.changes.length ? html`<h2>New in ${u.current}</h2><${Notes} list=${s.changes} />` : null}
    <p class="mute" style="margin-top:20px">Every update is signed. Portico checks the signature before installing and refuses anything altered or older.</p></div>`;
}
function General({ s }) {
  const pick = (k, opts) => html`<select value=${s.settings[k]} onChange=${(e) => quiet('setting', k, e.target.value)}>${opts.map(([v, l]) => html`<option value=${v} selected=${String(v) === String(s.settings[k])}>${l}</option>`)}</select>`;
  return html`<div><h1>General</h1><p class="lead">Portico ${s.version}. Free and open source, under the MIT license.</p>
    <div class="opt"><div class="l">Search engine</div>${pick('search', s.searches)}</div>
    <div class="opt"><div class="l">Close unused Today tabs<small>Pinned tabs stay.</small></div>${pick('archiveHours', [[12, 'After 12 hours'], [24, 'After 1 day'], [168, 'After 7 days'], [0, 'Never']])}</div>
    <div class="opt"><div class="l">Lock the vault<small>It also locks when the screen locks, unless you choose “Only when I quit”.</small></div>${pick('lockMinutes', [[15, 'After 15 minutes away'], [60, 'After 1 hour away'], [240, 'After 4 hours away'], [0, 'Only when I quit']])}</div>
    <div class="opt"><div class="l">History and closed tabs<small>Search, open or delete them. Stored only on this Mac.</small></div><button class="btn" onClick=${() => quiet('view', 'history')}>Open History</button></div></div>`;
}
const VIEWS = [['agents', 'Agents', 'agent', Agents], ['vault', 'Passwords and Cards', 'key', VaultView], ['bookmarks', 'Bookmarks', 'star', BookmarksView], ['history', 'History', 'history', HistoryView], ['extensions', 'Extensions', 'puzzle', ExtensionsView], ['import', 'Import', 'inbox', ImportView], ['activity', 'Vault Activity', 'lock', ActivityView], ['sync', 'Sync', 'macs', SyncView], ['updates', 'Updates', 'update', Updates], ['general', 'General', 'gear', General]];
function Settings({ s }) {
  const V = VIEWS.find((v) => v[0] === s.ui.view)[3];
  return html`<div class="set"><nav>${VIEWS.map(([k, l, i]) => html`<button aria-current=${k === s.ui.view} onClick=${() => quiet('view', k)}><${Icon} n=${i} />${l}</button>`)}<span class="sp" /><button onClick=${() => quiet('view', 'page')}><${Icon} n="back" />Back to Tabs</button></nav><div class="body"><${V} key=${s.ui.view} s=${s} /></div></div>`;
}

function Main({ s }) {
  if (s.ui.view !== 'page') return html`<div class="pane" style=${at(s.rects.box)}><${Settings} s=${s} /></div>`;
  const ids = Object.keys(s.rects.panes), split = ids.length > 1, sp = split && s.splits.find((x) => x.ids.includes(s.active));
  const size = useDrag((x) => quiet('ratio', (x - s.rects.box.x) / s.rects.box.width));
  return html`${ids.map((i) => { const t = s.tabs.find((x) => x.id === i), busy = s.activity.some((a) => a.tabId === i);
    return html`<div key=${i} class=${`pane ${busy ? 'agent' : split && i === s.active ? 'focus' : ''}`} style=${at(s.rects.panes[i])}>${t?.error ? html`<div class="empty"><h1>${t.error.code ? `${host(t.error.url)} is not available` : 'This page stopped working'}</h1><p>${reason(t.error)}</p><button class="btn main" onClick=${() => { quiet('activate', i).then(() => quiet('nav', 'reload')); }}>Try Again</button></div>`
      : t ? null : html`<div class="empty"><h1>${s.spaces.find((x) => x.id === s.spaceId).name}</h1><p>Nothing open here.</p>${s.tabs.length ? null : html`<button class="btn" onClick=${() => quiet('view', 'import')}>Import from Another Browser</button>`}<div class="keys"><span>New tab or search</span><kbd>⌘ T</kbd><span>Give an agent a task</span><kbd>⌘ J</kbd><span>Split view</span><kbd>⌃ ⇧ =</kbd><span>Reopen closed tab</span><kbd>⌘ ⇧ T</kbd><span>History</span><kbd>⌘ Y</kbd></div></div>`}</div>`; })}
    ${sp ? html`<div class="grip" key="grip" style=${`left:${s.rects.panes[sp.ids[1]].x - 8}px;top:${s.rects.box.y}px;height:${s.rects.box.height}px;bottom:auto`} ...${size} />` : null}`;
}
const reason = (e) => ({ '-105': 'The address could not be found. Check the spelling.', '-106': 'This Mac is offline.', '-102': 'The site refused the connection.', '-118': 'The site took too long to answer.' }[e.code] ?? (e.code <= -200 && e.code > -300 ? 'The site’s security certificate is not valid, so the page was blocked.' : e.code ? `The page could not be loaded (${e.desc}).` : 'Reload it to continue.'));

/** The sidebar on its own, sliding over the page while the docked one is hidden. */
function PeekApp() {
  const [s, setS] = useState(null), [mode, setMode] = useState('closed');
  useEffect(() => { const off = [window.portico.on('state', setS), window.portico.on('peek', setMode)]; call('state').then(setS);
    // Keep it open while something in it is being used.
    const hold = (why, on) => () => quiet('peekHold', why, on), field = (e) => /^(input|textarea|select)$/i.test(e.target.tagName);
    addEventListener('dragstart', hold('drag', true)); addEventListener('dragend', hold('drag', false)); addEventListener('drop', hold('drag', false));
    addEventListener('focusin', (e) => field(e) && quiet('peekHold', 'field', true)); addEventListener('focusout', (e) => field(e) && quiet('peekHold', 'field', false));
    return () => off.forEach((f) => f()); }, []);
  useEffect(() => { document.body.dataset.peek = mode; if (s) document.body.dataset.color = s.spaces.find((x) => x.id === s.spaceId).color; });
  if (!s) return null;
  if (mode === 'hint') return html`<div class="hint" role="status"><${Icon} n="sidebar" /><span>Sidebar hidden. Move the pointer to the left edge to see it, or press ⌘S.</span></div>`;
  return html`<div class=${s.full ? 'full' : ''}><${Sidebar} s=${s} /></div>`;
}
function App() {
  const [s, setS] = useState(null);
  useEffect(() => { const off = window.portico.on('state', setS); call('state').then(setS); return off; }, []);
  useEffect(() => { if (s) document.body.dataset.color = s.spaces.find((x) => x.id === s.spaceId).color; });
  if (!s) return null;
  return html`<div class=${s.full ? 'full' : ''}>${s.ui.hidden ? html`<button class="edge" aria-label="Show sidebar" title="Show sidebar (⌘S)" onClick=${() => quiet('toggleSidebar')}><i /></button>` : html`<${Sidebar} s=${s} />`}<${Main} s=${s} key=${s.ui.view === 'page'} /><${Strips} s=${s} />${s.ui.panel ? html`<${Panel} s=${s} />` : null}</div>`;
}
render(html`<${document.body.dataset.peek ? PeekApp : App} />`, document.getElementById('app'));
