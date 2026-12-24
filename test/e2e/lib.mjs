// Shared helpers for the end-to-end checks. Always a throwaway profile, never a real one.
import { _electron } from 'playwright-core'; import electronPath from 'electron';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn, execFile } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js'; import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
export const ROOT = path.resolve(import.meta.dirname, '../..'), OUT = path.join(import.meta.dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const until = async (f, what, ms = 8000) => { for (const e = Date.now() + ms; ;) { const v = await f(); if (v) return v; if (Date.now() > e) throw new Error(`timeout: ${what}`); await sleep(80); } };
let n = 0, fails = 0;
export const step = async (name, fn) => { try { await fn(); console.log(`ok   ${++n} ${name}`); } catch (e) { fails++; console.log(`FAIL ${++n} ${name}\n     ${String(e.stack).split('\n').slice(0, 5).join('\n     ')}`); } };
export const finish = () => { console.log(`${n - fails}/${n} passed`); process.exit(fails ? 1 : 0); };
export const tmpdir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `portico-${name}-`));

export async function launch(profile, { args = [], env = {}, root = ROOT, colorScheme = 'light' } = {}) {
  const app = await _electron.launch({ colorScheme, executablePath: process.env.PORTICO_ELECTRON || electronPath, args: [root, `--profile-dir=${profile}`, '--agent-port=27810', ...(args.some((x) => x.startsWith('--import-home')) ? [] : ['--import-home=/var/empty']), ...args], env: { ...process.env, ...env } });
  app.process().stderr.on('data', (d) => { const s = String(d); if (/Error|Unhandled/i.test(s) && !/DevTools|gpu|ssl|task_policy|rendezvous/i.test(s)) console.log('  [app]', s.trim().slice(0, 500)); });
  await until(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getURL().startsWith('portico-ui') && !w.isLoading()).length === 3), 'ui', 15000);
  await sleep(500);
  const inUi = (page, code) => app.evaluate(({ webContents }, [p, c]) => webContents.getAllWebContents().find((w) => w.getURL().includes(`app/${p}`)).executeJavaScript(c, true), [page, code]);
  const ui = (name, ...a) => inUi('shell', `window.portico.call(${JSON.stringify(name)}, ...${JSON.stringify(a)})`);
  const text = (page) => inUi(page, 'document.body.innerText');
  const click = (page, label) => until(() => inUi(page, `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.disabled);if(b)b.click();return !!b})()`), `button ${label} in ${page}`);
  const views = () => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].contentView.children.filter((v) => v.getVisible()).map((v) => ({ url: v.webContents.getURL(), ...v.getBounds() })));
  const shot = async (name) => {
    await sleep(450);
    const layers = await app.evaluate(async ({ BaseWindow }) => { const out = []; for (const v of BaseWindow.getAllWindows().find((w) => w.contentView?.children.length > 2).contentView.children) { if (!v.webContents || !v.getVisible() || (!out.length && !v.webContents.getURL().includes('shell.html'))) continue; const own = v.webContents.getURL().startsWith('portico-ui'); out.push({ png: (await v.webContents.capturePage()).toPNG().toString('base64'), b: v.getBounds(), r: own ? 0 : 10 }); } return out; });
    const p = spawn('python3', [path.join(import.meta.dirname, 'composite.py'), path.join(OUT, `${name}.png`)], { stdio: ['pipe', 'inherit', 'inherit'] }); p.stdin.end(JSON.stringify(layers)); await new Promise((r) => p.on('close', r));
  };
  const open = async (url) => { await ui('choose', { kind: 'url', url }, 'new'); return until(async () => { const s = await ui('state'), t = s.tabs.find((x) => x.id === s.active); return t && !t.loading && t.title && t; }, `open ${url}`, 25000); };
  const inPage = (tabUrl, code) => app.evaluate(({ webContents }, [u, c]) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(u)).executeJavaScript(c, true), [tabUrl, code]);
  return { app, inUi, ui, text, click, views, shot, open, inPage, close: () => app.close() };
}

/** Pairs a real MCP client with the running app, using the exact command the browser shows. */
export async function agent(a, name = 'Claude') {
  const dir = tmpdir('agent'), p = await a.ui('pair', { name, address: null }), env = { ...process.env, PORTICO_AGENT_DIR: dir };
  await new Promise((ok, no) => execFile('/bin/sh', ['-c', p.command], { cwd: dir, env }, (e, o, x) => (e ? no(new Error(o + x)) : ok(o))));
  const connect = async () => { const c = new Client({ name: 'e2e', version: '1' }); await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'connector/portico-agent.mjs'), 'mcp'], env })); return c; };
  let c = await connect(); const id = (await a.ui('state')).agents.find((x) => x.name === name).id;
  const call = async (tool, args = {}) => { const r = await c.callTool({ name: tool, arguments: args }, undefined, { timeout: 90_000 }); return { err: !!r.isError, text: r.content[0].text ?? '', image: r.content[0].data }; };
  const good = async (...x) => { const r = await call(...x); if (r.err) throw new Error(r.text); return r.text; };
  return { id, dir, call, good, reconnect: async () => { await c.close(); c = await connect(); }, close: async () => { await c.close().catch(() => {}); fs.rmSync(dir, { recursive: true, force: true }); } };
}
export const refFor = (page, label) => { const m = new RegExp(`\\[(e\\d+)\\] [\\w ]+ "${label}`).exec(page); if (!m) throw new Error(`no ${label} in\n${page}`); return m[1]; };
