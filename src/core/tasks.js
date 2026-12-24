import { EventEmitter } from 'node:events';
import { id, readJson, writeJson, AgentError } from './util.js';

const OPEN = new Set(['queued', 'running']);

/** Tasks the user gives to one agent. An agent can only see its own. */
export class Tasks extends EventEmitter {
  #file; #tasks;
  constructor(file) { super(); this.setMaxListeners(100); this.#file = file; this.#tasks = readJson(file, []); }
  #changed() { this.#tasks = this.#tasks.slice(-200); writeJson(this.#file, this.#tasks); this.emit('change'); }
  list() { return this.#tasks; }
  get(taskId) { return this.#tasks.find((t) => t.id === taskId) ?? null; }

  create(agentId, text, tab = null) {
    const clean = String(text ?? '').trim().slice(0, 20_000);
    if (!clean) throw new Error('Write what the agent should do.');
    const t = { id: id('task_'), agentId, text: clean, tab, status: 'queued', progress: [], result: null, created: Date.now() };
    this.#tasks.push(t);
    this.#changed();
    this.emit('queued', agentId);
    return t;
  }
  mine(agentId, taskId) {
    const t = this.get(taskId);
    if (!t || t.agentId !== agentId) throw new AgentError('not_found', 'You have no task with that id.');
    return t;
  }
  async next(agentId, waitMs, signal) {
    const until = Date.now() + waitMs;
    for (;;) {
      if (signal?.aborted) throw new AgentError('stopped', 'Stopped.');
      const t = this.#tasks.find((x) => x.agentId === agentId && x.status === 'queued');
      if (t) { t.status = 'running'; t.started = Date.now(); this.#changed(); return t; }
      const left = until - Date.now();
      if (left <= 0) return null;
      await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); this.off('queued', done); signal?.removeEventListener('abort', done); resolve(); };
        const timer = setTimeout(done, left);
        this.on('queued', done); signal?.addEventListener('abort', done);
      });
    }
  }
  progress(agentId, taskId, text) {
    const t = this.mine(agentId, taskId);
    if (!OPEN.has(t.status)) return t;
    t.progress.push({ t: Date.now(), text: String(text).slice(0, 500) });
    t.progress = t.progress.slice(-50);
    this.#changed();
    return t;
  }
  finish(agentId, taskId, ok, result) {
    const t = this.mine(agentId, taskId);
    if (!OPEN.has(t.status)) return t; // already finished or stopped by the user
    t.status = ok ? 'done' : 'failed'; t.result = String(result ?? '').slice(0, 50_000); t.ended = Date.now();
    this.#changed();
    return t;
  }
  stop(filter) {
    let n = 0;
    for (const t of this.#tasks) if (OPEN.has(t.status) && filter(t)) { t.status = 'stopped'; t.ended = Date.now(); n++; }
    if (n) this.#changed();
  }
  /** Takes a saved password out of the stored text of every task. */
  redact(clean) {
    let hit = false; const fix = (s) => { const c = s && clean(s); if (c !== s) hit = true; return c; };
    for (const t of this.#tasks) { t.text = fix(t.text); t.result = fix(t.result); for (const p of t.progress) p.text = fix(p.text); }
    if (hit) this.#changed();
  }
  remove(taskId) { this.#tasks = this.#tasks.filter((t) => t.id !== taskId || OPEN.has(t.status)); this.#changed(); }
  openTabFor(agentId, tabId) { return this.#tasks.some((t) => t.agentId === agentId && t.tab?.id === tabId && OPEN.has(t.status)); }
}
