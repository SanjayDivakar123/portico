import Foundation
import Observation

/// Who is doing what right now, and the Stop button.
@MainActor @Observable final class Activity {
    final class Op {
        let agentID: String, agentName: String, taskID: String?, visible: Bool, work: Bool
        fileprivate(set) var label: String, tabID: String?
        fileprivate(set) var aborted = false
        var via = Via()
        fileprivate var onAbort: [() -> Void] = []
        fileprivate init(_ a: Agent, _ label: String, _ tab: String?, _ visible: Bool, _ work: Bool) { agentID = a.id; agentName = a.name; taskID = a.taskID; self.label = label; tabID = tab; self.visible = visible; self.work = work }
        @MainActor func whenAborted(_ f: @escaping () -> Void) { if aborted { f() } else { onAbort.append(f) } }
        @MainActor func abort() { guard !aborted else { return }; aborted = true; onAbort.forEach { $0() }; onAbort = [] }
    }
    struct Now: Identifiable, Equatable { let agentID: String, taskID: String?, name: String, label: String, tabID: String?; var id: String { "\(agentID)|\(taskID ?? "")" } }

    /// One entry per agent, or per task when it works on several.
    private(set) var current: [Now] = []
    @ObservationIgnored private var ops: [ObjectIdentifier: Op] = [:]
    @ObservationIgnored private var fades: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var last: [String: Date] = [:]
    let registry: AgentRegistry
    let linger: Duration
    @ObservationIgnored var onSettled: [() -> Void] = []
    @ObservationIgnored var onStopped: [(String?) -> Void] = []

    init(registry: AgentRegistry, linger: Duration = .seconds(6)) {
        self.registry = registry; self.linger = linger
        registry.onRevoked.append { [weak self] a in self?.abort { $0 == a.id } }
    }
    /// `work` is false for calls that only wait for or report on tasks. They do not count as using a tab.
    func begin(_ agent: Agent, _ label: String, tab: String?, visible: Bool = true, work: Bool = true) throws -> Op {
        guard let live = registry.get(agent.id) else { throw AgentError("revoked", "This agent was removed.") }
        if live.paused { throw AgentError("stopped", "The user stopped you. Do nothing more in the browser until they resume you or send a new task.") }
        var who = live; who.taskID = agent.taskID
        let op = Op(who, label, tab, visible, work)
        ops[ObjectIdentifier(op)] = op
        if work { last[agent.id] = Date() }
        show(op); return op
    }
    func setTab(_ op: Op, _ tab: String) { op.tabID = tab; show(op) }
    func end(_ op: Op) {
        ops[ObjectIdentifier(op)] = nil
        if op.work { last[op.agentID] = Date() }
        fade(op); onSettled.forEach { $0() }
    }
    func pending(_ agentID: String, task: String? = nil) -> Bool { ops.values.contains { $0.work && $0.agentID == agentID && (task == nil || $0.taskID == task) } }
    func lastCall(_ agentID: String) -> Date? { last[agentID] }

    private func show(_ op: Op) {
        guard op.visible else { return }
        let n = Now(agentID: op.agentID, taskID: op.taskID, name: op.agentName, label: op.label, tabID: op.tabID)
        fades.removeValue(forKey: n.id)?.cancel()
        if let i = current.firstIndex(where: { $0.id == n.id }) { current[i] = n } else { current.append(n) }
    }
    private func fade(_ op: Op) {
        guard op.visible, !op.aborted else { return }
        let key = "\(op.agentID)|\(op.taskID ?? "")"
        fades[key]?.cancel()
        fades[key] = Task { [weak self, linger] in // keeps the indicator up between quick steps
            try? await Task.sleep(for: linger)
            guard let self, !Task.isCancelled, !self.ops.values.contains(where: { $0.visible && "\($0.agentID)|\($0.taskID ?? "")" == key }) else { return }
            self.current.removeAll { $0.id == key }
        }
    }
    private func abort(_ match: (String) -> Bool) {
        for o in ops.values where match(o.agentID) { o.abort() }
        current.removeAll { match($0.agentID) }
    }
    /// Cuts off running calls and refuses new ones until resume. No id means every agent.
    func stop(_ agentID: String?) {
        for a in registry.agents where agentID == nil || a.id == agentID { registry.update(a.id) { $0.paused = true } }
        abort { agentID == nil || $0 == agentID }
        onStopped.forEach { $0(agentID) }
    }
    /// Cuts off one task and leaves the agent's other work alone.
    func stopTask(_ id: String) { for o in ops.values where o.taskID == id { o.abort() }; current.removeAll { $0.taskID == id } }
    /// Tasks that have ended leave the display at once.
    func prune(_ running: (String) -> Bool) { if current.contains(where: { $0.taskID.map { !running($0) } ?? false }) { current.removeAll { $0.taskID.map { !running($0) } ?? false } } }
    /// Used when the app leaves the screen: calls end, but the agents are not marked as stopped.
    func interrupt() { abort { _ in true } }
    func resume(_ agentID: String) { registry.update(agentID) { $0.paused = false } }
}
