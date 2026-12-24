import Foundation

@MainActor protocol Leasable: AnyObject { var owner: String? { get set }; var forTasks: [String] { get set }; var task: String? { get set } }

/// When an agent is done with a tab, the tab goes back to the person: the tag clears and, because `owner` is also what
/// grants access, so does the agent's right to use it.
///  - Opened during a task: when every task running at that moment has finished, failed or been stopped.
///  - Opened outside a task: after five minutes without a call from the agent.
/// Never while one of the agent's calls is running or a question from it is waiting for the person.
@MainActor final class Leases {
    private let tabs: () -> [Leasable], tasks: TaskStore, activity: Activity, broker: Broker, registry: AgentRegistry, idle: TimeInterval, now: () -> Date
    var onRelease: ([Leasable]) -> Void = { _ in }
    private var timer: Timer?
    init(tabs: @escaping () -> [Leasable], tasks: TaskStore, activity: Activity, broker: Broker, registry: AgentRegistry, idle: TimeInterval = 300, now: @escaping () -> Date = Date.init) {
        self.tabs = tabs; self.tasks = tasks; self.activity = activity; self.broker = broker; self.registry = registry; self.idle = idle; self.now = now
        tasks.onChange.append { [weak self] in self?.sweep() }
        activity.onSettled.append { [weak self] in self?.sweep() }
        broker.onSettled.append { [weak self] in self?.sweep() }
        registry.onRevoked.append { [weak self] a in self?.release { $0.owner == a.id } }
        timer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in Task { @MainActor in self?.sweep() } }
    }
    func stamp(_ t: Leasable) {
        if let k = t.task { t.forTasks = [k] } else if let o = t.owner { t.forTasks = tasks.running(o).filter { $0.listener == nil }.map(\.id) }
    }
    private func done(_ t: Leasable) -> Bool {
        guard let a = registry.get(t.owner) else { return true }
        if activity.pending(a.id, task: t.task) || broker.prompts.contains(where: { $0.agentID == a.id && (t.task == nil || $0.taskID == t.task) }) { return false }
        if !t.forTasks.isEmpty { return !t.forTasks.contains { tasks.get($0)?.status.open ?? false } }
        if tasks.running(a.id).contains(where: { $0.listener == nil }) { return false } // it may be thinking about a task
        return now().timeIntervalSince(activity.lastCall(a.id) ?? a.lastSeen) >= idle
    }
    func sweep() { release { self.done($0) } }
    private func release(_ match: (Leasable) -> Bool) {
        let gone = tabs().filter { $0.owner != nil && match($0) }
        for t in gone { t.owner = nil; t.forTasks = []; t.task = nil }
        if !gone.isEmpty { onRelease(gone) }
    }
}
