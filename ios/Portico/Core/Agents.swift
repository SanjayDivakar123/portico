import Foundation
import CryptoKit
import Observation

enum TabScope: String, Codable, CaseIterable { case own, all }
enum Level: String, Codable, CaseIterable, Comparable {
    case off, ask, allow
    static func < (a: Level, b: Level) -> Bool { allCases.firstIndex(of: a)! < allCases.firstIndex(of: b)! }
}
enum ItemKind: String, Codable { case login, card; var noun: String { self == .login ? "passwords" : "cards" } }

struct Agent: Codable, Identifiable, Equatable {
    struct Hint: Codable, Equatable { var passwords = Level.off, cards = Level.off }
    var id: String, name: String, tokenHash: String, created: Date, lastSeen: Date, lastAddr: String
    var tabs = TabScope.own, paused = false
    /// Only avoids unlock prompts for agents without access. It never grants anything; see Vault.grants.
    var hint = Hint()
    /// How many tasks it may work on at once (nil means 3), and which connector version it last used.
    var parallel: Int?, connector: Int?
    var limit: Int { min(10, max(1, parallel ?? 3)) }
    /// Set only on the copy passed along with one call: the task it belongs to. Never saved.
    var taskID: String?, taskText: String?
    private enum CodingKeys: String, CodingKey { case id, name, tokenHash, created, lastSeen, lastAddr, tabs, paused, hint, parallel, connector }
}

/// Paired agents and one-time pairing codes. Only a hash of each token is stored.
@MainActor @Observable final class AgentRegistry {
    private static let alphabet = Array("ABCDEFGHJKMNPQRSTVWXYZ23456789") // no look-alikes
    private struct Code { let code: String, name: String, expires: Date; var tries = 0 }

    private(set) var agents: [Agent]
    private var code: Code?
    private let disk: Disk
    private let now: () -> Date
    private let ttl: TimeInterval
    @ObservationIgnored var onRevoked: [(Agent) -> Void] = []
    @ObservationIgnored var onPaired: [(Agent) -> Void] = []

    init(disk: Disk, ttl: TimeInterval = 300, now: @escaping () -> Date = Date.init) {
        self.disk = disk; self.ttl = ttl; self.now = now
        agents = (disk.read("agents.json", [Agent].self) ?? []).filter { $0.tokenHash.count == 64 }
    }
    private func save() { try? disk.write("agents.json", agents) }
    func get(_ id: String?) -> Agent? { agents.first { $0.id == id } }

    // 10 characters, about 49 bits. One use, five minutes, five guesses.
    func createCode(name: String) throws -> (code: String, expires: Date) {
        let clean = name.cleanName()
        guard !clean.isEmpty else { throw UserError("Give the agent a name.") }
        var rng = SystemRandomNumberGenerator()
        let c = String((0..<10).map { _ in Self.alphabet.randomElement(using: &rng)! })
        code = Code(code: c, name: clean, expires: now().addingTimeInterval(ttl))
        return (c, code!.expires)
    }
    func cancelCode() { code = nil }
    var pendingName: String? { live?.name }
    private var live: Code? { code.flatMap { now() < $0.expires ? $0 : nil } }

    private static func same(_ a: String, _ b: String) -> Bool { SHA256.hash(data: Data(a.utf8)) == SHA256.hash(data: Data(b.utf8)) }
    /// Throws unless the code is right. Five wrong guesses destroy it.
    @discardableResult func checkCode(_ input: String) throws -> String {
        if live == nil { code = nil }
        let clean = String(input.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }.prefix(64))
        if let c = code {
            if Self.same(clean, c.code) { return c.name }
            code!.tries += 1
            if code!.tries >= 5 { code = nil }
        }
        throw AgentError("bad_code", "That pairing code is wrong, used or expired. Create a new one in the browser.")
    }
    func redeem(_ input: String, addr: String) throws -> (token: String, agent: Agent) {
        let name = try checkCode(input)
        code = nil
        let token = "ptk_" + randomBytes(32).base64URL
        let a = Agent(id: newID("agent_"), name: name, tokenHash: sha256Hex(token), created: now(), lastSeen: now(), lastAddr: addr)
        agents.append(a); save()
        onPaired.forEach { $0(a) }
        return (token, a)
    }
    func authenticate(_ token: String, addr: String) -> Agent? {
        guard token.hasPrefix("ptk_"), token.count < 100 else { return nil }
        let h = sha256Hex(token)
        guard let i = agents.firstIndex(where: { Self.same($0.tokenHash, h) }) else { return nil }
        if now().timeIntervalSince(agents[i].lastSeen) > 5 || agents[i].lastAddr != addr {
            let stale = now().timeIntervalSince(agents[i].lastSeen) > 60 || agents[i].lastAddr != addr
            agents[i].lastSeen = now(); agents[i].lastAddr = addr
            if stale { save() }
        }
        return agents[i]
    }
    func update(_ id: String, _ change: (inout Agent) -> Void) {
        guard let i = agents.firstIndex(where: { $0.id == id }) else { return }
        var a = agents[i]; change(&a)
        a.id = agents[i].id; a.tokenHash = agents[i].tokenHash // identity cannot be edited
        guard a != agents[i] else { return }
        agents[i] = a; save()
    }
    func revoke(_ id: String) {
        guard let a = get(id) else { return }
        agents.removeAll { $0.id == id }; save()
        onRevoked.forEach { $0(a) }
    }
}
