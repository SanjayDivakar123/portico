import Foundation
import Observation

struct AgentTask: Codable, Identifiable, Equatable {
    enum Status: String, Codable { case queued, running, done, failed, stopped; var open: Bool { self == .queued || self == .running } }
    struct Attached: Codable, Equatable { var id: String, title: String, url: String }
    struct Step: Codable, Equatable { var t: Date, text: String }
    var id: String, agentID: String, agentName: String, text: String, tab: Attached?
    var status = Status.queued, progress: [Step] = [], result: String?, created = Date(), started: Date?, ended: Date?
    /// The connector run that took this task, when it can work on several separately.
    var listener: String?
}

/// Tasks the person gives to one agent. An agent can only see its own.
@MainActor @Observable final class TaskStore {
    private(set) var list: [AgentTask]
    private let disk: Disk
    @ObservationIgnored var onChange: [() -> Void] = []
    /// When each task was last asked about, and when each agent last asked for new work.
    @ObservationIgnored private var seen: [String: Date] = [:]
    @ObservationIgnored private var asked: [String: Date] = [:]

    init(disk: Disk) { self.disk = disk; list = disk.read("tasks.json", [AgentTask].self) ?? [] }
    private func changed() {
        if list.count > 200 { list.removeFirst(list.count - 200) }
        try? disk.write("tasks.json", list)
        onChange.forEach { $0() }
    }
    func get(_ id: String?) -> AgentTask? { list.first { $0.id == id } }

    @discardableResult func create(agent: Agent, text: String, tab: AgentTask.Attached? = nil) throws -> AgentTask {
        let clean = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(20_000))
        guard !clean.isEmpty else { throw UserError("Write what the agent should do.") }
        let t = AgentTask(id: newID("task_"), agentID: agent.id, agentName: agent.name, text: clean, tab: tab)
        list.append(t); changed()
        return t
    }
    private func index(_ agentID: String, _ id: String) throws -> Int {
        guard let i = list.firstIndex(where: { $0.id == id && $0.agentID == agentID }) else { throw AgentError("not_found", "You have no task with that id.") }
        seen[id] = Date(); return i
    }
    func mine(_ agentID: String, _ id: String) throws -> AgentTask { list[try index(agentID, id)] }

    /// Hands out the oldest waiting task. A connector that keeps tasks apart gives its `listener` id and gets up to `limit` at once.
    /// Older connectors ask again only when they are free.
    func next(_ agentID: String, wait: TimeInterval, listener: String? = nil, limit: () -> Int = { .max }) async throws -> AgentTask? {
        let end = Date().addingTimeInterval(wait)
        asked[agentID] = Date()
        while true {
            try Task.checkCancellation()
            if let i = list.firstIndex(where: { $0.agentID == agentID && $0.status == .queued }), listener == nil || running(agentID).count < limit() {
                list[i].status = .running; list[i].listener = listener; list[i].started = Date(); seen[list[i].id] = Date()
                let t = list[i]; changed(); return t
            }
            if Date() >= end { return nil }
            try await Task.sleep(for: .milliseconds(150))
        }
    }
    @discardableResult func progress(_ agentID: String, _ id: String, _ text: String) throws -> AgentTask {
        let i = try index(agentID, id)
        guard list[i].status.open else { return list[i] }
        list[i].progress = (list[i].progress + [.init(t: Date(), text: String(text.prefix(500)))]).suffix(50)
        changed(); return list[i]
    }
    @discardableResult func finish(_ agentID: String, _ id: String, ok: Bool, result: String) throws -> AgentTask {
        let i = try index(agentID, id)
        guard list[i].status.open else { return list[i] } // already finished, or stopped by the person
        list[i].status = ok ? .done : .failed; list[i].result = String(result.prefix(50_000)); list[i].ended = Date()
        changed(); return list[i]
    }
    func stop(_ match: (AgentTask) -> Bool) {
        var n = 0
        for i in list.indices where list[i].status.open && match(list[i]) { list[i].status = .stopped; list[i].ended = Date(); n += 1 }
        if n > 0 { changed() }
    }
    /// iOS pauses the app when it leaves the screen, so an agent can finish without being able to say so. The connector asks
    /// about a running task every two seconds. If the agent is back and asking for new work, but has not mentioned a task, it is over.
    func endLost(since back: Date, quiet: TimeInterval = 30, lastCall: (String) -> Date?) {
        let now = Date()
        guard now.timeIntervalSince(back) > quiet else { return }
        var n = 0
        for i in list.indices where list[i].status == .running {
            let t = list[i], a = t.agentID
            guard let q = asked[a], q > back, now.timeIntervalSince(seen[t.id] ?? back) > quiet, t.listener != nil || now.timeIntervalSince(lastCall(a) ?? .distantPast) > quiet else { continue }
            list[i].status = .failed; list[i].ended = now; n += 1
            list[i].result = "The agent stopped reporting on this task. It may have finished while Portico was closed. Check the pages it opened, or send the task again."
        }
        if n > 0 { changed() }
    }
    func remove(_ id: String) { list.removeAll { $0.id == id && !$0.status.open }; changed() }
    func clearFinished() { list.removeAll { !$0.status.open }; changed() }
    /// Was this tab shared in a running task? With a task id only that task counts.
    func opensTab(_ agentID: String, _ tabID: String, task: String? = nil) -> Bool { list.contains { $0.agentID == agentID && $0.tab?.id == tabID && $0.status == .running && (task == nil ? $0.listener == nil : $0.id == task) } }
    func running(_ agentID: String) -> [AgentTask] { list.filter { $0.agentID == agentID && $0.status == .running } }
}
