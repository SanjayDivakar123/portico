import { EventEmitter } from 'node:events';
import { AgentError } from './util.js';

const LINGER = 6000; // keep the indicator up between quick steps

const keyOf = (o) => `${o.agent.id}|${o.taskId ?? ''}`; // one agent can work on several tasks at once

/** Who is doing what right now, and the Stop button. */
export class Activity extends EventEmitter {
  #ops = new Set(); #recent = new Map(); #last = new Map();
  constructor(registry) { super(); this.registry = registry; registry.on('revoked', (a) => this.#abort((o) => o.agent.id === a.id)); }

  /** `work` is false for calls that only wait for or report on tasks. They do not count as using a tab. */
  begin(agent, label, tabId, visible = true, work = true, taskId = null) {
    const live = this.registry.get(agent.id);
    if (!live) throw new AgentError('revoked', 'This agent was removed.');
    if (live.paused) throw new AgentError('stopped', 'The user stopped you. Do nothing more in the browser until they resume you or send a new task.');
    const op = { agent: live, label, tabId, visible, work, taskId, ctl: new AbortController() };
    this.#ops.add(op); if (work) this.#last.set(agent.id, Date.now());
    if (visible) this.#show(op);
    return { signal: op.ctl.signal, abort: () => op.ctl.abort(), tab: (t) => { op.tabId = t; if (visible) this.#show(op); },
      end: () => { this.#ops.delete(op); if (work) this.#last.set(agent.id, Date.now()); if (visible && !op.ctl.signal.aborted) this.#show(op); this.emit('settled', agent.id); } };
  }
  /** Is a call running? Leave the task out to ask about the whole agent. */
  pending(agentId, taskId) { return [...this.#ops].some((o) => o.work && o.agent.id === agentId && (taskId === undefined || o.taskId === taskId)); }
  lastCall(agentId) { return this.#last.get(agentId); }
  #show(op) {
    const key = keyOf(op); clearTimeout(this.#recent.get(key)?.timer);
    const timer = setTimeout(() => { if ([...this.#ops].some((o) => o.visible && keyOf(o) === key)) return; this.#recent.delete(key); this.emit('change'); }, LINGER);
    timer.unref?.();
    this.#recent.set(key, { agentId: op.agent.id, taskId: op.taskId, name: op.agent.name, label: op.label, tabId: op.tabId, timer });
    this.emit('change');
  }
  current() {
    const busy = new Map([...this.#recent].map(([k, { timer, ...v }]) => [k, v]));
    for (const o of this.#ops) if (o.visible) busy.set(keyOf(o), { agentId: o.agent.id, taskId: o.taskId, name: o.agent.name, label: o.label, tabId: o.tabId });
    return [...busy.values()];
  }
  #abort(match) {
    for (const o of [...this.#ops]) if (match(o)) o.ctl.abort();
    for (const [k, v] of this.#recent) if (match({ agent: { id: v.agentId }, taskId: v.taskId })) { clearTimeout(v.timer); this.#recent.delete(k); }
    this.emit('change');
  }
  /** Cuts off running calls and refuses new ones until resume. No id = every agent. */
  stop(agentId) {
    for (const a of this.registry.list()) if (!agentId || a.id === agentId) this.registry.update(a.id, { paused: true });
    this.#abort((o) => !agentId || o.agent.id === agentId);
    this.emit('stopped', agentId ?? null);
  }
  /** Tasks that have ended leave the display at once. */
  prune(running) { let n = 0; for (const [k, v] of this.#recent) if (v.taskId && !running(v.taskId)) { clearTimeout(v.timer); this.#recent.delete(k); n++; } if (n) this.emit('change'); }
  /** Cuts off one task and leaves the agent's other work alone. */
  stopTask(taskId) { this.#abort((o) => o.taskId === taskId); }
  resume(agentId) { this.registry.update(agentId, { paused: false }); this.emit('change'); }
}
