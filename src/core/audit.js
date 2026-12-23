import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

const FIELDS = ['agent', 'agentId', 'action', 'kind', 'item', 'itemId', 'field', 'site', 'outcome'];

/** Append-only log. Only the fields above are ever written, so a secret cannot slip in by accident. */
export class Audit extends EventEmitter {
  constructor(file) { super(); this.file = file; }
  add(entry) {
    const row = { t: new Date().toISOString() };
    for (const f of FIELDS) if (entry[f] != null) row[f] = String(entry[f]).slice(0, 300);
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(this.file, JSON.stringify(row) + '\n', { mode: 0o600 });
    this.emit('add', row);
  }
  recent(n = 300) {
    let text = '';
    try { text = fs.readFileSync(this.file, 'utf8'); } catch { return []; }
    return text.trim().split('\n').slice(-n).reverse().flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  }
}
