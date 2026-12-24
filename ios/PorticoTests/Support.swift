import CryptoKit
import XCTest
@testable import Portico

func tempDisk() -> Disk { Disk(dir: FileManager.default.temporaryDirectory.appending(path: "portico-test-\(UUID().uuidString)")) }
@MainActor final class TestKeys: VaultKeys {
    var key: SymmetricKey?, refuse = false
    func create() async throws -> SymmetricKey { key = SymmetricKey(size: .bits256); return key! }
    func load() async throws -> SymmetricKey { guard !refuse, let key else { throw UserError("Not unlocked.") }; return key }
    func delete() { key = nil }
}
/// A browser stand-in: pages are only an address and what was filled.
@MainActor final class TestPages: PageDriving {
    var list: [TabInfo] = [], pageOrigin: [String: String] = [:], filled: [(String, String, [String: String])] = [], text = "", slow = false
    func add(_ id: String, _ origin: String, owner: String? = nil, isPrivate: Bool = false, pinned: Bool = false) { list.append(TabInfo(id: id, title: id, url: origin + "/", space: "Home", onScreen: false, pinned: pinned, owner: owner, isPrivate: isPrivate)); pageOrigin[id] = origin }
    func tabs() -> [TabInfo] { list }
    func open(_ url: URL, for a: Agent, onTab: (String) -> Void) async throws -> TabInfo { add("new", WebOrigin.of(url)!, owner: a.id); onTab("new"); return list.last! }
    func close(_ id: String) { list.removeAll { $0.id == id } }
    func navigate(_ id: String, url: URL?, action: String?) async throws -> TabInfo { list.first { $0.id == id }! }
    func show(_ id: String) {}
    func read(_ id: String) async throws -> (title: String, url: String, text: String) { if slow { try? await Task.sleep(for: .seconds(30)) }; return ("T", "u", text) }
    func click(_ id: String, ref: String) async throws -> String { "ok" }
    func type(_ id: String, ref: String, text: String, append: Bool, submit: Bool) async throws -> String { "ok" }
    func select(_ id: String, ref: String, option: String) async throws -> String { "ok" }
    func key(_ id: String, _ key: String) async throws -> String { "ok" }
    func scroll(_ id: String, _ direction: String) async throws -> String { "ok" }
    func wait(_ id: String, text: String, seconds: Double) async throws -> String { "ok" }
    func screenshot(_ id: String) async throws -> Data { Data([1]) }
    func origin(_ id: String) async -> String? { pageOrigin[id] }
    func fill(_ id: String, _ kind: ItemKind, origin: String, data: [String: String]) async throws -> [String] {
        guard pageOrigin[id] == origin else { throw AgentError("wrong_site", "changed") } // page.js checks again, as here
        filled.append((id, origin, data)); return ["password"]
    }
}
@MainActor final class World {
    let disk = tempDisk(), keys = TestKeys(), registry: AgentRegistry, tasks: TaskStore, activity: Activity, vault: Vault, broker: Broker, audit: Audit, redactor = Redactor(), tools: AgentTools, pages = TestPages()
    init(_ timing: Broker.Timing = .init(wait: 2, promptTTL: 10, approvalTTL: 5, denyCooldown: 20)) {
        registry = AgentRegistry(disk: disk); tasks = TaskStore(disk: disk); activity = Activity(registry: registry, linger: .milliseconds(50)); audit = Audit(disk: disk)
        vault = Vault(disk: disk, keys: keys); broker = Broker(vault: vault, registry: registry, audit: audit, redactor: redactor, timing: timing)
        tools = AgentTools(registry: registry, tasks: tasks, activity: activity, broker: broker, redactor: redactor); tools.driver = pages
        activity.onStopped.append { [tasks, broker] id in tasks.stop { id == nil || $0.agentID == id }; broker.dropAgent(id) }
    }
    func agent(_ name: String = "Claude") throws -> (Agent, String) { let c = try registry.createCode(name: name), r = try registry.redeem(c.code, addr: "x"); return (r.agent, r.token) }
    func call(_ a: Agent, _ t: String, _ p: [String: Any] = [:]) async -> (ok: Bool, text: String) {
        let r = await tools.call(t, p, agent: a), c = (r["content"] as! [[String: Any]])[0]
        return (r["isError"] == nil, c["text"] as? String ?? "image")
    }
    func grant(_ a: Agent, _ k: ItemKind, _ l: Level) throws { try vault.setGrant(a.tokenHash, k, l); registry.update(a.id) { if k == .login { $0.hint.passwords = l } else { $0.hint.cards = l } } }
    func prompt() async throws -> Broker.Prompt { for _ in 0..<100 { if let p = broker.prompts.first { return p }; try await Task.sleep(for: .milliseconds(20)) }; throw UserError("no prompt") }
}
