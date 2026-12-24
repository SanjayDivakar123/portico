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
  running(agentId) { return this.#tasks.filter((t) => t.agentId === agentId && t.status === 'running'); }
  /**
   * Hands out the oldest waiting task. `listener` is the id of a connector that can work on several at once; `limit` says how
   * many. Without one (older connectors, plain MCP clients) tasks are not told apart, and the caller asks when it is free.
   */
  async next(agentId, waitMs, signal, { listener = null, limit = () => Infinity } = {}) {
    const until = Date.now() + waitMs;
    for (;;) {
      if (signal?.aborted) throw new AgentError('stopped', 'Stopped.');
      const t = this.#tasks.find((x) => x.agentId === agentId && x.status === 'queued'), full = listener && this.running(agentId).length >= limit();
      if (t && !full) { t.status = 'running'; t.started = Date.now(); if (listener) t.listener = listener; this.#changed(); return t; }
      const left = until - Date.now();
      if (left <= 0) return null;
      await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); this.off('queued', done); this.off('change', done); signal?.removeEventListener('abort', done); resolve(); };
        const timer = setTimeout(done, left);
        this.on('queued', done); if (full) this.on('change', done); signal?.addEventListener('abort', done);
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
  /** Calls and connectors that show signs of life, by listener id. Kept in memory: after a restart everyone gets a fresh start. */
  #seen = new Map(); #since = Date.now();
  heard(listener) { if (listener) this.#seen.set(listener, Date.now()); }
  /** A connector was started again: whatever its predecessor was doing died with it. */
  replaced(agentId, listener, quiet = 15_000) {
    let n = 0;
    for (const t of this.#tasks) if (t.agentId === agentId && t.status === 'running' && t.listener && t.listener !== listener && Date.now() - (this.#seen.get(t.listener) ?? this.#since) > quiet) { t.status = 'failed'; t.result = 'The connector on the agent’s computer was restarted while it worked on this. Send the task again.'; t.ended = Date.now(); n++; }
    if (n) this.#changed();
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
  /** Was this tab shared in an open task? With a task id only that task counts, without one only tasks that are not worked on separately. */
  openTabFor(agentId, tabId, taskId = null) { return this.#tasks.some((t) => t.agentId === agentId && t.tab?.id === tabId && OPEN.has(t.status) && (taskId ? t.id === taskId : !t.listener)); }
}
