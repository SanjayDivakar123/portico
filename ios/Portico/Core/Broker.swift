import Foundation
import Observation

/// Where a saved item is about to go. `origin` asks the page itself each time.
struct FillTarget {
    let tabID: String
    let origin: @MainActor () async -> String?
    let fill: @MainActor (_ origin: String, _ data: [String: String]) async throws -> [String]
}

/// The only path from an agent to a saved item. Prompts are answered through decide(), which only the app's own views call.
/// There is deliberately no way to return a value to an agent.
@MainActor @Observable final class Broker {
    @Observable final class Prompt: Identifiable {
        enum Kind { case unlock, fill }
        enum State { case open, approved, denied, used }
        let id = newID("ask_")
        let key: String, type: Kind, agentID: String, agentName: String, taskID: String?, taskText: String?, kind: ItemKind
        let item: String, detail: String, site: String, newSite: Bool, canRemember: Bool, created = Date()
        fileprivate(set) var state = State.open
        fileprivate var remember = false
        fileprivate var closes = Date()
        init(key: String, type: Kind, agent: Agent, kind: ItemKind, item: String = "", detail: String = "", site: String = "", newSite: Bool = false, canRemember: Bool = false) {
            self.key = key; self.type = type; agentID = agent.id; agentName = agent.name; taskID = agent.taskID; taskText = agent.taskText; self.kind = kind; self.item = item; self.detail = detail; self.site = site; self.newSite = newSite; self.canRemember = canRemember
        }
    }
    struct Timing { var wait = 45.0, promptTTL = 180.0, approvalTTL = 120.0, denyCooldown = 20.0 }

    private var all: [String: Prompt] = [:]
    var prompts: [Prompt] { all.values.filter { $0.state == .open }.sorted { $0.created < $1.created } }
    @ObservationIgnored private var denied: [String: Date] = [:]
    let vault: Vault, registry: AgentRegistry, audit: Audit, redactor: Redactor, timing: Timing
    @ObservationIgnored var onSettled: [() -> Void] = []

    init(vault: Vault, registry: AgentRegistry, audit: Audit, redactor: Redactor, timing: Timing = .init()) {
        self.vault = vault; self.registry = registry; self.audit = audit; self.redactor = redactor; self.timing = timing
        registry.onRevoked.append { [weak self] a in self?.dropAgent(a.id) }
        vault.onUnlock.append { [weak self] in self?.prompts.filter { $0.type == .unlock }.forEach { self?.decide($0.id, true) } }
    }

    func dropAgent(_ id: String?) { for p in all.values where id == nil || p.agentID == id { close(p, .denied) } }
    func dropTask(_ id: String) { for p in all.values where p.taskID == id { close(p, .denied) } }
    private func who(_ a: Agent) -> String { a.taskID.map { "\(a.id)#\($0)" } ?? a.id }
    private func close(_ p: Prompt, _ s: Prompt.State) { p.state = s; if all[p.key] === p { all[p.key] = nil }; onSettled.forEach { $0() } }
    /// Called from the app's own views only.
    func decide(_ id: String, _ yes: Bool, remember: Bool = false) {
        guard let p = all.values.first(where: { $0.id == id && $0.state == .open }) else { return }
        if yes { p.state = .approved; p.remember = remember && p.canRemember; p.closes = Date().addingTimeInterval(timing.approvalTTL) } else { denied[p.key] = Date(); close(p, .denied) }
    }

    private func ask(_ make: Prompt) async throws -> Bool {
        if let d = denied[make.key], Date().timeIntervalSince(d) < timing.denyCooldown { throw AgentError("denied", "The user said no to this. Do not ask again unless they tell you to.") }
        for p in all.values where Date() > (p.state == .open ? p.created.addingTimeInterval(timing.promptTTL) : p.closes) { close(p, .denied) }
        if all[make.key] == nil {
            if all.values.contains(where: { $0.agentID == make.agentID && $0.taskID == make.taskID && $0.state == .open }) { throw AgentError("busy", "Another request from you is already waiting for the user.") }
            all[make.key] = make
        }
        let p = all[make.key]!, end = Date().addingTimeInterval(timing.wait)
        while p.state == .open, Date() < end {
            do { try await Task.sleep(for: .milliseconds(60)) } catch { if p.state == .open { close(p, .denied) }; throw AgentError.stopped }
            if Date() > p.created.addingTimeInterval(timing.promptTTL) { close(p, .denied) }
        }
        switch p.state {
        case .approved: close(p, .used); return p.remember // each approval works once
        case .denied, .used: throw AgentError("denied", "The user said no.")
        case .open: throw AgentError("waiting_for_user", "The browser is asking the user. Make the same call again to keep waiting for the answer.")
        }
    }

    private func off(_ a: Agent, _ kind: ItemKind, _ action: String, site: String? = nil) -> AgentError {
        audit.add(a, action, kind, site: site, "blocked: turned off")
        return AgentError("not_allowed", "The user has not given you access to saved \(kind.noun). Only they can change this, in Portico on the phone: Agents, your name, \(kind == .login ? "Passwords" : "Cards").")
    }
    func level(_ a: Agent, _ kind: ItemKind) -> Level { registry.get(a.id) == nil ? .off : vault.grant(a.tokenHash)[kind] }
    private func ready(_ a: Agent, _ kind: ItemKind, _ action: String) async throws -> Level {
        guard let live = registry.get(a.id) else { throw AgentError("revoked", "This agent was removed.") }
        guard vault.exists else { throw off(a, kind, action) }
        if !vault.unlocked {
            if (kind == .login ? live.hint.passwords : live.hint.cards) == .off { throw off(a, kind, action) }
            _ = try await ask(Prompt(key: "\(who(a))|unlock", type: .unlock, agent: a, kind: kind))
            guard vault.unlocked else { throw AgentError("locked", "The vault is locked.") }
        }
        let l = level(a, kind)
        if l == .off { throw off(a, kind, action) }
        return l
    }

    /// Names only, never values. With "Ask every time", logins are limited to the current page's site.
    func list(_ a: Agent, _ kind: ItemKind, origin: String?) async throws -> [[String: String]] {
        let l = try await ready(a, kind, "list")
        let items: [[String: String]] = kind == .card ? vault.cards.map { ["id": $0.id, "label": $0.label, "brand": $0.brand, "last4": $0.last4] }
            : vault.logins.filter { origin == nil ? l == .allow : $0.origin == origin }.map { ["id": $0.id, "title": $0.title, "site": $0.origin, "username": $0.username] }
        audit.add(a, "list", kind, site: origin, "\(items.count) shown")
        return items
    }

    /// Fills a login or card into a page. The agent only learns which fields were filled.
    func fill(_ a: Agent, _ kind: ItemKind, _ id: String, into target: FillTarget) async throws -> [String] {
        let level = try await ready(a, kind, "fill")
        func find() throws -> (title: String, detail: String, origins: [String], data: [String: String]) {
            if kind == .login, let l = vault.login(id) { return (l.title, l.username, [l.origin], ["username": l.username, "password": l.password]) }
            if kind == .card, let c = vault.card(id) { return (c.label, "ending in \(c.last4)", c.origins, ["number": c.number, "exp": c.exp, "cvc": c.cvc, "holder": c.holder]) }
            throw AgentError("not_found", "No saved item has that id.")
        }
        var item = try find()
        let origin = await target.origin()
        func log(_ s: String) { audit.add(a, "fill", kind, item: item.title, site: origin, s) }
        guard let origin, WebOrigin.isSecure(origin) else { log("blocked: page is not secure"); throw AgentError("insecure_page", "Saved items are only filled into secure (https) pages.") }
        if kind == .login, item.origins != [origin] { log("blocked: wrong site"); throw AgentError("wrong_site", "That login belongs to \(item.origins[0]). This page is \(origin). It was not filled.") }
        let newSite = kind == .card && !item.origins.contains(origin)
        if level == .ask || newSite {
            let remember: Bool
            do {
                remember = try await ask(Prompt(key: "\(who(a))|fill|\(id)|\(target.tabID)|\(origin)", type: .fill, agent: a, kind: kind, item: item.title, detail: item.detail, site: origin, newSite: newSite, canRemember: newSite && level == .allow))
            } catch let e as AgentError { if e.code == "denied" { log("denied by you") }; throw e }
            // Everything may have changed while the question was open.
            guard vault.unlocked else { throw AgentError("locked", "The vault was locked.") }
            if self.level(a, kind) == .off { throw off(a, kind, "fill", site: origin) }
            guard await target.origin() == origin else { log("blocked: page changed"); throw AgentError("wrong_site", "The page changed to another site. Nothing was filled.") }
            item = try find()
            if kind == .login, item.origins != [origin] { log("blocked: wrong site"); throw AgentError("wrong_site", "That login no longer belongs to this site. Nothing was filled.") }
            if remember, newSite { try? vault.setCardSites(id, item.origins + [origin]) }
        }
        if Task.isCancelled { throw AgentError.stopped }
        redactor.add(item.data[kind == .login ? "password" : "number"])
        let filled: [String]
        do { filled = try await target.fill(origin, item.data) } catch { log("failed"); throw error }
        log(filled.isEmpty ? "no matching fields" : "filled \(filled.joined(separator: ", "))")
        if filled.isEmpty { throw AgentError("no_fields", "No matching fields are visible on this page. Fields inside a payment provider's own frame cannot be filled.") }
        return filled
    }
}
