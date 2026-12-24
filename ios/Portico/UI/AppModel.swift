import SwiftUI
import Observation

enum Sheet: String, Identifiable { case tabs, tasks, agents, vault, history, downloads, settings, share; var id: String { rawValue } }

@MainActor @Observable final class AppModel {
    let registry: AgentRegistry, tasks: TaskStore, activity: Activity, vault: Vault, broker: Broker, audit: Audit, browser: Browser, server: AgentServer
    let redactor = Redactor(), tools: AgentTools, driver: PageDriver, leases: Leases
    var sheet: Sheet?
    var editing = false
    var picking: ItemKind?
    var message: String?
    @ObservationIgnored private var shown = true
    @ObservationIgnored private var back = Date()
    @ObservationIgnored private var tick: Timer?

    init(disk: Disk = .app, keys: VaultKeys? = nil) {
        registry = AgentRegistry(disk: disk); tasks = TaskStore(disk: disk); audit = Audit(disk: disk)
        activity = Activity(registry: registry); vault = Vault(disk: disk, keys: keys ?? KeychainVaultKeys())
        broker = Broker(vault: vault, registry: registry, audit: audit, redactor: redactor)
        browser = Browser(disk: disk)
        tools = AgentTools(registry: registry, tasks: tasks, activity: activity, broker: broker, redactor: redactor)
        driver = PageDriver(browser, redactor); tools.driver = driver
        leases = Leases(tabs: { [browser] in browser.tabs }, tasks: tasks, activity: activity, broker: broker, registry: registry)
        server = AgentServer(registry: registry, tools: tools, disk: disk)
        browser.onCreate = { [leases] in leases.stamp($0) }
        browser.agentBusy = { [activity] in activity.pending($0) }
        leases.onRelease = { [browser] _ in browser.save() }
        activity.onStopped.append { [tasks, broker] id in tasks.stop { id == nil || $0.agentID == id }; broker.dropAgent(id) }
        registry.onRevoked.append { [tasks, vault] a in
            tasks.stop { $0.agentID == a.id }
            if vault.unlocked { vault.dropGrants(keep: Set(self.registry.agents.map(\.tokenHash))) }
        }
        vault.onUnlock.append { [weak self] in guard let self else { return }; vault.dropGrants(keep: Set(registry.agents.map(\.tokenHash))) }
        tasks.onChange.append { [tasks, activity] in activity.prune { tasks.get($0)?.status == .running } }
        leases.sweep()
        tick = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in Task { @MainActor in self?.pulse() } }
    }
    private func pulse() {
        guard shown else { return }
        tasks.endLost(since: back) { activity.lastCall($0) }
        // The phone would lock itself in the middle of a task, which ends the agent's access.
        UIApplication.shared.isIdleTimerDisabled = server.enabled && (!activity.current.isEmpty || tasks.list.contains { $0.status.open && registry.get($0.agentID) != nil })
        if let o = browser.loginOffer, browser.tab(o.tabID) == nil { browser.loginOffer = nil }
    }
    /// iOS stops the app shortly after it leaves the screen. Everything is closed in order first, and opened again on return.
    func phase(_ p: ScenePhase) {
        switch p {
        case .active: if !shown { back = Date() }; shown = true; server.setForeground(true)
        case .background:
            shown = false
            broker.dropAgent(nil); activity.interrupt(); server.setForeground(false)
            vault.lock(); browser.loginOffer = nil; browser.saveNow()
            UIApplication.shared.isIdleTimerDisabled = false
        default: break
        }
    }

    // MARK: agents
    func stopTask(_ id: String) { tasks.stop { $0.id == id }; activity.stopTask(id); broker.dropTask(id) }
    var working: [Activity.Now] { activity.current }
    func send(_ text: String, to a: Agent, tab: Tab?) throws {
        if registry.get(a.id)?.paused == true { activity.resume(a.id) }
        try tasks.create(agent: a, text: text, tab: tab.flatMap { t in t.isPrivate || t.url == nil ? nil : .init(id: t.id, title: t.name, url: t.url!.absoluteString) })
    }
    func permission(_ a: Agent, _ kind: ItemKind) -> Level { vault.unlocked ? vault.grant(a.tokenHash)[kind] : kind == .login ? a.hint.passwords : a.hint.cards }
    func setPermission(_ a: Agent, _ kind: ItemKind, _ level: Level) async {
        await attempt {
            if !vault.exists { throw UserError("Set up the vault first.") }
            try await vault.unlock()
            try vault.setGrant(a.tokenHash, kind, level)
            registry.update(a.id) { if kind == .login { $0.hint.passwords = level } else { $0.hint.cards = level } }
        }
    }
    func attempt(_ f: () async throws -> Void) async { do { try await f() } catch { message = error.localizedDescription } }

    // MARK: filling for the person
    func fill(_ kind: ItemKind, _ id: String) async {
        picking = nil
        guard let t = browser.current else { return }
        await attempt {
            try await vault.unlock()
            let origin = await driver.origin(t.id)
            guard let origin, WebOrigin.isSecure(origin) else { throw UserError("Saved items are only filled into secure pages.") }
            var data: [String: String] = [:]
            if kind == .login, let l = vault.login(id) {
                guard l.origin == origin else { throw UserError("That login belongs to \(l.origin).") }
                data = ["username": l.username, "password": l.password]; redactor.add(l.password)
            } else if let c = vault.card(id) {
                data = ["number": c.number, "exp": c.exp, "cvc": c.cvc, "holder": c.holder]; redactor.add(c.number)
                if !c.origins.contains(origin) { try vault.setCardSites(id, c.origins + [origin]) }
            }
            do { if try await driver.fill(t.id, kind, origin: origin, data: data).isEmpty { throw UserError(kind == .login ? "No sign-in fields were found on this page." : "No card fields were found. Many shops use a payment provider's own frame, which Portico does not fill.") } }
            catch let e as AgentError { throw UserError(e.message) }
        }
    }
    func pick(_ kind: ItemKind) async {
        guard vault.exists else { sheet = .vault; return }
        await attempt { try await vault.unlock(); picking = kind }
    }
    func saveOffer(_ o: LoginOffer) async {
        await attempt {
            if !vault.exists { try await vault.create() } else { try await vault.unlock() }
            let old = vault.logins.first { $0.origin == o.origin && $0.username == o.username }
            try vault.saveLogin(id: old?.id, title: old?.title ?? "", site: o.origin, username: o.username, password: o.password)
            if browser.loginOffer?.id == o.id { browser.loginOffer = nil }
        }
    }
    func neverOffer(_ o: LoginOffer) async { browser.loginOffer = nil; guard vault.exists else { return }; await attempt { try await vault.unlock(); try vault.neverOffer(o.origin) } }
    /// Nothing to offer when the vault already has exactly this, or the person said never.
    var offer: LoginOffer? {
        guard let o = browser.loginOffer else { return nil }
        if vault.unlocked, vault.isNever(o.origin) || vault.logins.contains(where: { $0.origin == o.origin && $0.username == o.username && $0.password == o.password }) { return nil }
        return o
    }
}

@main struct PorticoApp: App {
    @State private var app = AppModel()
    @Environment(\.scenePhase) private var phase
    var body: some Scene {
        WindowGroup {
            RootView().environment(app).environment(app.browser)
                .onChange(of: phase, initial: true) { app.phase(phase) }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in app.browser.lowMemory() }
                .onOpenURL { u in if WebOrigin.of(u) != nil { app.browser.open(u) } }
        }
    }
}
