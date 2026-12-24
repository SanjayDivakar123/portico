const IDLE = 5 * 60_000;

/**
 * When an agent is done with a tab, the tab goes back to the user: the tag clears and, because `owner` is also what
 * grants access, so does the agent's right to use it.
 *  - Opened during a task: when that task finishes, fails or is stopped.
 *  - Opened outside a task: after five minutes without a call from the agent.
 * Never while one of the agent's calls is running or a question from it is waiting for the user.
 */
export class Leases {
  constructor({ tabs, tasks, activity, broker, registry, onRelease = () => {}, idle = IDLE, now = Date.now }) {
    Object.assign(this, { tabs, tasks, activity, broker, registry, onRelease, idle, now });
    const sweep = () => this.sweep();
    tasks.on('change', sweep); activity.on('settled', sweep); broker.on('prompts', sweep);
    registry.on('revoked', (a) => this.release((t) => t.owner === a.id));
    this.timer = setInterval(sweep, 15_000); this.timer.unref?.();
  }
  /** Call for every new tab. Popups inherit the owner, so they are stamped like any other tab. */
  stamp(t) { if (t.task) { t.forTasks = [t.task]; return; } if (t.owner) t.forTasks = this.tasks.list().filter((x) => x.agentId === t.owner && x.status === 'running' && !x.listener).map((x) => x.id); }
  #open(taskId) { return ['queued', 'running'].includes(this.tasks.get(taskId)?.status); }
  #done(t) {
    const a = this.registry.get(t.owner); if (!a) return true;
    const taskId = t.task ?? undefined; // set when the agent works on several tasks separately: then only that task matters
    if (this.activity.pending(a.id, taskId) || this.broker.prompts().some((p) => p.agentId === a.id && (!taskId || p.taskId === taskId))) return false;
    if (t.forTasks?.length) return !t.forTasks.some((x) => this.#open(x));
    if (this.tasks.list().some((x) => x.agentId === a.id && x.status === 'running' && !x.listener)) return false; // it may be thinking about a task
    return this.now() - (this.activity.lastCall(a.id) ?? a.lastSeen) >= this.idle;
  }
  sweep() { this.release((t) => t.owner && this.#done(t)); }
  release(match) {
    const gone = [...this.tabs()].filter((t) => t.owner && match(t));
    for (const t of gone) { t.owner = null; delete t.forTasks; delete t.task; t.last = this.now(); }
    if (gone.length) this.onRelease(gone);
  }
}
