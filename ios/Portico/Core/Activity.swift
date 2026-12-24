import Foundation
import Observation

/// Who is doing what right now, and the Stop button.
@MainActor @Observable final class Activity {
    final class Op {
        let agentID: String, agentName: String, visible: Bool, work: Bool
        fileprivate(set) var label: String, tabID: String?
        fileprivate(set) var aborted = false
        fileprivate var onAbort: [() -> Void] = []
        fileprivate init(_ a: Agent, _ label: String, _ tab: String?, _ visible: Bool, _ work: Bool) { agentID = a.id; agentName = a.name; self.label = label; tabID = tab; self.visible = visible; self.work = work }
        @MainActor func whenAborted(_ f: @escaping () -> Void) { if aborted { f() } else { onAbort.append(f) } }
        @MainActor func abort() { guard !aborted else { return }; aborted = true; onAbort.forEach { $0() }; onAbort = [] }
    }
    struct Now: Identifiable, Equatable { let agentID: String, name: String, label: String, tabID: String?; var id: String { "\(agentID)|\(tabID ?? "")" } }

    /// One entry per agent and tab, so an agent working in several tabs shows all of them.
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
        let op = Op(live, label, tab, visible, work)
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
    func pending(_ agentID: String) -> Bool { ops.values.contains { $0.work && $0.agentID == agentID } }
    func lastCall(_ agentID: String) -> Date? { last[agentID] }

    private func show(_ op: Op) {
        guard op.visible else { return }
        let n = Now(agentID: op.agentID, name: op.agentName, label: op.label, tabID: op.tabID)
        fades.removeValue(forKey: n.id)?.cancel()
        if op.tabID != nil { current.removeAll { $0.agentID == n.agentID && $0.tabID == nil } }
        if let i = current.firstIndex(where: { $0.id == n.id }) { current[i] = n } else { current.append(n) }
    }
    private func fade(_ op: Op) {
        guard op.visible else { return }
        let key = "\(op.agentID)|\(op.tabID ?? "")"
        fades[key]?.cancel()
        fades[key] = Task { [weak self, linger] in // keeps the indicator up between quick steps
            try? await Task.sleep(for: linger)
            guard let self, !Task.isCancelled, !self.ops.values.contains(where: { $0.visible && "\($0.agentID)|\($0.tabID ?? "")" == key }) else { return }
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
    /// Used when the app leaves the screen: calls end, but the agents are not marked as stopped.
    func interrupt() { abort { _ in true } }
    func resume(_ agentID: String) { registry.update(agentID) { $0.paused = false } }
}
