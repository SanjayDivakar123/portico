// Stands in for an agent: does one task through the real MCP connector. Task text: "<name> <url> <seconds>".
import { Client } from '@modelcontextprotocol/sdk/client/index.js'; import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
let input = ''; for await (const c of process.stdin) input += c; const [name, url, secs] = input.split(/\s+/), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const c = new Client({ name: 'worker', version: '1' }); await c.connect(new StdioClientTransport({ command: process.execPath, args: [process.env.CONNECTOR, 'mcp'], env: process.env }));
const call = async (tool, args = {}) => { for (let n = 0; ; n++) { const r = await c.callTool({ name: tool, arguments: args }).catch((e) => ({ isError: true, content: [{ text: e.message }] })), t = r.content[0].text; if (!r.isError) return t; if (n > 40 || !/not reachable/.test(t)) throw new Error(t); await sleep(500); } };
const id = process.env.PORTICO_TASK_ID, tab = JSON.parse(await call('open_tab', { url })).tab_id; await call('update_task', { task_id: id, text: `${name}: page is open` });
const find = async () => /\[(e\d+)\] textbox "Search products"/.exec(await call('read_page', { tab_id: tab }))[1]; let ref = await find(); if (name === 'broken') { console.error('could not do it'); process.exit(2); }
for (const end = Date.now() + secs * 1000; Date.now() < end;) { await call('type_text', { tab_id: tab, ref, text: name }).catch(async (e) => { if (!/out of date|did not answer/.test(e.message)) throw e; ref = await find(); }); await sleep(700); } // a reloaded page has new refs
console.log(`${name} saw ${/textbox "Search products" = "([^"]*)"/.exec(await call('read_page', { tab_id: tab }))[1]}`); await c.close(); process.exit(0);
