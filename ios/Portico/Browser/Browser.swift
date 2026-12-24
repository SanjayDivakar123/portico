import Foundation
import Observation
import UIKit
import WebKit

/// Spaces, tabs and the WebKit views behind them.
@MainActor @Observable final class Browser {
    private struct Session: Codable { var spaces: [Space], current: String, active: [String: String], tabs: [SavedTab], search: SearchEngine }
    static let world = WKContentWorld.world(name: "portico")
    nonisolated private static let maxLive = 6

    private(set) var spaces: [Space]
    private(set) var spaceID: String
    private(set) var tabs: [Tab] = []
    private var active: [String: String] = [:]
    private(set) var privateMode = false
    private var privateActive: String?
    var search = SearchEngine.google { didSet { save() } }
    private(set) var history: [Visit]
    private(set) var closed: [SavedTab] = []
    var dialog: PageDialog?
    var loginOffer: LoginOffer?
    var barsHidden = false

    let stage = Stage()
    let disk: Disk
    let downloads: Downloads
    @ObservationIgnored private lazy var delegate = WebDelegate(self)
    @ObservationIgnored private var privateStore: WKWebsiteDataStore?
    @ObservationIgnored private var icons: [String: UIImage] = [:]
    @ObservationIgnored private var saver: Task<Void, Never>?
    @ObservationIgnored private var ready = false
    @ObservationIgnored var onCreate: (Tab) -> Void = { _ in }
    @ObservationIgnored var agentBusy: (String) -> Bool = { _ in false }
    @ObservationIgnored var typedUser: (origin: String, name: String, t: Date)?

    init(disk: Disk) {
        self.disk = disk; downloads = Downloads()
        history = disk.read("history.json", [Visit].self) ?? []
        let s = disk.read("session.json", Session.self)
        let all = s?.spaces.isEmpty == false ? s!.spaces : [Space(name: "Home", color: .green)]
        spaces = all; spaceID = all[0].id
        if let s {
            if spaces.contains(where: { $0.id == s.current }) { spaceID = s.current }
            search = s.search; active = s.active
            for t in s.tabs where spaces.contains(where: { $0.id == t.space }) { tabs.append(restore(t)) }
        }
        ready = true
        if current == nil { activate(visible.last ?? create(nil)) } else { wake(current!) }
    }
    private func restore(_ s: SavedTab) -> Tab {
        let t = Tab(id: s.id, space: s.space, url: s.url.flatMap(URL.init(string:)), owner: s.owner)
        t.title = s.title; t.pinned = s.pinned; t.forTasks = s.forTasks; t.task = s.task; t.last = s.last
        if s.hasState { t.state = try? Data(contentsOf: disk.url("tabs/\(s.id)")) }
        t.icon = t.url?.host().flatMap(cachedIcon)
        return t
    }

    // MARK: looking things up
    var space: Space { spaces.first { $0.id == spaceID } ?? spaces[0] }
    var current: Tab? { let id = privateMode ? privateActive : active[spaceID]; return tabs.first { $0.id == id && $0.isPrivate == privateMode } }
    var visible: [Tab] { privateMode ? tabs.filter(\.isPrivate) : tabs.filter { !$0.isPrivate && $0.space == spaceID } }
    var pinned: [Tab] { visible.filter(\.pinned) }
    var loose: [Tab] { visible.filter { !$0.pinned } }
    var privateCount: Int { tabs.count(where: \.isPrivate) }
    func tab(_ id: String?) -> Tab? { tabs.first { $0.id == id } }
    func tab(for w: WKWebView) -> Tab? { tabs.first { $0.web === w } }

    // MARK: spaces
    func addSpace(name: String, color: SpaceColor, separate: Bool) {
        let s = Space(name: name.cleanName(24).isEmpty ? "Space" : name.cleanName(24), color: color, dataID: separate ? UUID() : nil)
        spaces.append(s); go(to: s.id)
    }
    func editSpace(_ id: String, name: String, color: SpaceColor) { if let i = spaces.firstIndex(where: { $0.id == id }) { let n = name.cleanName(24); if !n.isEmpty { spaces[i].name = n }; spaces[i].color = color; save() } }
    func removeSpace(_ id: String) {
        guard spaces.count > 1, let s = spaces.first(where: { $0.id == id }) else { return }
        for t in tabs where t.space == id && !t.isPrivate { drop(t) }
        spaces.removeAll { $0.id == id }; active[id] = nil
        if spaceID == id { go(to: spaces[0].id) }
        if let d = s.dataID { Task { try? await Task.sleep(for: .seconds(2)); try? await WKWebsiteDataStore.remove(forIdentifier: d) } }
        save()
    }
    func go(to id: String) { privateMode = false; spaceID = id; settle() }
    func setPrivate(_ on: Bool) { privateMode = on; settle() }
    private func settle() { if let c = current { activate(c) } else { activate(visible.max { $0.last < $1.last } ?? create(nil)) } }
    func step(_ by: Int) {
        guard let c = current, let i = visible.firstIndex(where: { $0.id == c.id }), visible.indices.contains(i + by) else { return }
        activate(visible[i + by])
    }

    // MARK: tabs
    @discardableResult func create(_ url: URL?, space: String? = nil, isPrivate: Bool? = nil, owner: String? = nil, task: String? = nil, config: WKWebViewConfiguration? = nil, after: Tab? = nil) -> Tab {
        let t = Tab(space: space ?? spaceID, url: url, isPrivate: isPrivate ?? privateMode, owner: owner, task: task)
        if let after, let i = tabs.firstIndex(where: { $0.id == after.id }) { tabs.insert(t, at: i + 1) } else { tabs.append(t) }
        onCreate(t)
        if let config { attach(t, config) }
        save(); return t
    }
    func open(_ url: URL?) { let t = create(url); activate(t) }
    /// Loads in the tab on screen, or a new one when that tab belongs to an agent.
    func go(_ url: URL) {
        guard let c = current, c.owner == nil else { return open(url) }
        load(c, url)
    }
    func submit(_ typed: String) { go(addressFrom(typed) ?? search.url(typed.trimmingCharacters(in: .whitespacesAndNewlines))) }
    func load(_ t: Tab, _ url: URL) {
        t.failure = nil; t.url = url
        if t.web == nil { t.state = nil }
        wake(t, loading: false); t.web?.load(URLRequest(url: url)); place()
    }
    func reload(_ t: Tab) {
        if t.failure != nil, let u = t.url { return load(t, u) }
        wake(t); if t.web?.url == nil, let u = t.url { t.web?.load(URLRequest(url: u)) } else { t.web?.reload() }
    }
    func activate(_ t: Tab) {
        if t.isPrivate { privateMode = true; privateActive = t.id } else { privateMode = false; spaceID = t.space; active[t.space] = t.id }
        t.last = Date(); barsHidden = false
        wake(t); place(); trim(); save()
    }
    func close(_ t: Tab) {
        let list = visible, i = list.firstIndex { $0.id == t.id }, wasCurrent = current?.id == t.id
        if !t.isPrivate, t.url != nil { closed = (closed + [saved(t)]).suffix(20) }
        drop(t)
        if t.isPrivate, privateCount == 0 { privateStore = nil; privateActive = nil; if privateMode { privateMode = false; settle() } } // the last private tab takes its cookies with it
        else if wasCurrent { let rest = visible; activate(i.flatMap { rest.indices.contains($0) ? rest[$0] : rest.last } ?? create(nil)) }
        save()
    }
    func closeLoose() { for t in loose where t.owner == nil && t.id != current?.id { close(t) } }
    func reopen() { guard let s = closed.popLast() else { return }; let t = restore(s); if !spaces.contains(where: { $0.id == t.space }) { t.space = spaceID }; t.owner = nil; tabs.append(t); activate(t) }
    private func drop(_ t: Tab) { unload(t); tabs.removeAll { $0 === t }; disk.remove("tabs/\(t.id)") }
    func pin(_ t: Tab, _ on: Bool) { t.pinned = on; save() }
    func move(_ t: Tab, to space: String) {
        guard !t.isPrivate, t.space != space else { return }
        let was = current?.id == t.id
        // Another space may have separate logins, so the page is loaded again there.
        unload(t); t.state = nil; t.space = space
        if was { settle() }
        save()
    }
    func moveLoose(_ from: IndexSet, _ to: Int) {
        var l = loose; l.move(fromOffsets: from, toOffset: to)
        let ids = Set(l.map(\.id)); tabs = tabs.filter { !ids.contains($0.id) } + l; save()
    }

    // MARK: web views
    private func store(_ t: Tab) -> WKWebsiteDataStore {
        if t.isPrivate { if privateStore == nil { privateStore = .nonPersistent() }; return privateStore! }
        if let d = spaces.first(where: { $0.id == t.space })?.dataID { return WKWebsiteDataStore(forIdentifier: d) }
        return .default()
    }
    private static let script = WKUserScript(source: (try? String(contentsOf: Bundle.main.url(forResource: "page", withExtension: "js")!, encoding: .utf8)) ?? "", injectionTime: .atDocumentStart, forMainFrameOnly: false, in: world)
    private func config(_ t: Tab) -> WKWebViewConfiguration {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = store(t)
        c.allowsInlineMediaPlayback = true
        c.applicationNameForUserAgent = "Version/\(UIDevice.current.systemVersion) Mobile/15E148 Safari/604.1"
        c.preferences.isFraudulentWebsiteWarningEnabled = true
        c.userContentController.addUserScript(Self.script)
        c.userContentController.add(delegate.weak, contentWorld: Self.world, name: "portico")
        return c
    }
    private func attach(_ t: Tab, _ c: WKWebViewConfiguration) {
        let w = WKWebView(frame: stage.bounds.isEmpty ? CGRect(x: 0, y: 0, width: 390, height: 700) : stage.bounds, configuration: c)
        w.navigationDelegate = delegate; w.uiDelegate = delegate
        w.allowsBackForwardNavigationGestures = true
        w.isFindInteractionEnabled = true
        w.scrollView.keyboardDismissMode = .interactive
        w.scrollView.delegate = delegate
        let r = UIRefreshControl(); r.addAction(UIAction { [weak self, weak t, weak r] _ in r?.endRefreshing(); if let t { self?.reload(t) } }, for: .valueChanged)
        w.scrollView.refreshControl = r
        #if DEBUG
        w.isInspectable = true
        #endif
        t.web = w
        t.watching = [
            w.observe(\.title) { [weak self, weak t] w, _ in MainActor.assumeIsolated { if let t, let s = w.title, !s.isEmpty { t.title = s; self?.retitle(t) } } },
            w.observe(\.isLoading) { [weak t] w, _ in MainActor.assumeIsolated { t?.loading = w.isLoading } },
            w.observe(\.estimatedProgress) { [weak t] w, _ in MainActor.assumeIsolated { t?.progress = w.estimatedProgress } },
            w.observe(\.canGoBack) { [weak t] w, _ in MainActor.assumeIsolated { t?.canBack = w.canGoBack } },
            w.observe(\.canGoForward) { [weak t] w, _ in MainActor.assumeIsolated { t?.canForward = w.canGoForward } },
            w.observe(\.hasOnlySecureContent) { [weak t] w, _ in MainActor.assumeIsolated { t?.secure = w.hasOnlySecureContent && w.url?.scheme == "https" } },
            // A page can change its own address without loading (history.pushState), which no delegate call reports.
            w.observe(\.url) { [weak self, weak t] w, _ in MainActor.assumeIsolated { if let t, let u = w.url, !w.isLoading, t.failure == nil, WebOrigin.of(u) != nil { t.url = u; self?.save() } } },
        ]
    }
    /// Gives a tab its web view back, with its history, and starts loading if there is something to load.
    func wake(_ t: Tab, loading: Bool = true) {
        guard t.web == nil, t.url != nil else { return }
        attach(t, config(t))
        guard loading else { return }
        if let s = t.state { t.web!.interactionState = s; if t.web!.url != nil || t.web!.isLoading { return } }
        t.web!.load(URLRequest(url: t.url!))
    }
    private func unload(_ t: Tab) {
        guard let w = t.web else { return }
        t.state = w.interactionState as? Data
        t.watching = []; w.navigationDelegate = nil; w.uiDelegate = nil; w.scrollView.delegate = nil
        w.stopLoading(); w.removeFromSuperview(); t.web = nil; t.frames = []; t.loading = false
    }
    /// Keeps an agent's page drawing behind the one on screen, so it can be used and captured.
    func keepLive(_ t: Tab) { t.liveUntil = Date().addingTimeInterval(60); wake(t); place() }
    func place() {
        let now = Date(), front = current
        stage.arrange(front: front?.failure == nil ? front?.web : nil, behind: tabs.filter { $0 !== front && $0.web != nil && $0.liveUntil > now }.compactMap(\.web))
    }
    private func trim(_ max: Int = maxLive) {
        let idle = tabs.filter { $0.web != nil && $0 !== current && $0.liveUntil < Date() && !($0.owner.map(agentBusy) ?? false) }.sorted { $0.last < $1.last }
        for t in idle.prefix(Swift.max(0, tabs.count { $0.web != nil } - max)) { unload(t) }
    }
    func lowMemory() { trim(1) }

    func run(_ t: Tab, _ op: String, _ args: [String: Any] = [:], frame: WKFrameInfo? = nil) async throws -> Any? {
        guard let w = t.web else { throw AgentError("no_tab", "That tab was closed.") }
        let r = try await w.callAsyncJavaScript("return await globalThis.portico.run(op, args)", arguments: ["op": op, "args": args], in: frame, contentWorld: Self.world)
        guard let s = r as? String, let o = (try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? [String: Any] else { throw AgentError("page_busy", "The page is not ready. Try again.") }
        if let e = o["error"] as? String { throw PageError(text: e) }
        return o["value"]
    }
    struct PageError: Error { let text: String }

    // MARK: history and icons
    func visited(_ t: Tab) {
        guard !t.isPrivate, t.owner == nil, let u = t.url, WebOrigin.of(u) != nil else { return }
        history.removeAll { $0.url == u.absoluteString }
        history.insert(Visit(url: u.absoluteString, title: t.name, t: Date()), at: 0)
        if history.count > 1000 { history.removeLast(history.count - 1000) }
        save()
    }
    /// The title often arrives after the page has loaded.
    private func retitle(_ t: Tab) { if !t.isPrivate, t.owner == nil, !t.loading, let u = t.url?.absoluteString, history.first?.url == u { history[0].title = t.title; save() } }
    func forget(_ v: Visit) { history.removeAll { $0.url == v.url }; save() }
    func clearHistory() { history = []; closed = []; save() }
    func clearSiteData() async {
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        await WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast)
        for d in spaces.compactMap(\.dataID) { await WKWebsiteDataStore(forIdentifier: d).removeData(ofTypes: types, modifiedSince: .distantPast) }
        URLCache.shared.removeAllCachedResponses()
    }
    func cachedIcon(_ host: String) -> UIImage? {
        if let i = icons[host] { return i }
        guard let d = try? Data(contentsOf: disk.url("icons/\(sha256Hex(host).prefix(24))")), let i = UIImage(data: d) else { return nil }
        icons[host] = i; return i
    }
    func fetchIcon(_ t: Tab) async {
        guard let host = t.url?.host() else { return }
        if let i = cachedIcon(host) { t.icon = i; return }
        t.icon = nil
        guard !t.isPrivate, let s = try? await run(t, "icon") as? String, let u = URL(string: s), u.scheme == "https" else { return }
        var q = URLRequest(url: u, timeoutInterval: 10); q.httpShouldHandleCookies = false
        guard let (d, r) = try? await URLSession(configuration: .ephemeral).data(for: q), (r as? HTTPURLResponse)?.statusCode == 200, d.count < 2_000_000,
              let i = await UIImage(data: d)?.byPreparingThumbnail(ofSize: CGSize(width: 96, height: 96)), let png = i.pngData() else { return }
        icons[host] = i
        try? FileManager.default.createDirectory(at: disk.url("icons"), withIntermediateDirectories: true)
        try? png.write(to: disk.url("icons/\(sha256Hex(host).prefix(24))"), options: .completeFileProtection)
        if t.url?.host() == host { t.icon = i }
    }

    // MARK: saving
    private func saved(_ t: Tab) -> SavedTab { SavedTab(id: t.id, space: t.space, url: t.url?.absoluteString, title: t.title, pinned: t.pinned, owner: t.owner, forTasks: t.forTasks, task: t.task, last: t.last, hasState: t.state != nil && !t.filled) }
    func save() {
        guard ready else { return }
        saver?.cancel()
        saver = Task { [weak self] in try? await Task.sleep(for: .milliseconds(400)); if !Task.isCancelled { self?.saveNow() } }
    }
    func saveNow() {
        saver?.cancel()
        try? FileManager.default.createDirectory(at: disk.url("tabs"), withIntermediateDirectories: true)
        for t in tabs where !t.isPrivate {
            if let w = t.web { t.state = w.interactionState as? Data }
            if t.filled { disk.remove("tabs/\(t.id)") } else if let s = t.state { try? s.write(to: disk.url("tabs/\(t.id)"), options: [.atomic, .completeFileProtection]) }
        }
        try? disk.write("session.json", Session(spaces: spaces, current: spaceID, active: active, tabs: tabs.filter { !$0.isPrivate }.map(saved), search: search))
        try? disk.write("history.json", history)
    }
}

/// Holds the web views. The one on screen is on top; pages an agent is using sit behind it.
final class Stage: UIView {
    func arrange(front: WKWebView?, behind: [WKWebView]) {
        let keep = Set(behind + (front.map { [$0] } ?? []))
        for v in subviews where !keep.contains(where: { $0 === v }) { v.removeFromSuperview() }
        for w in behind { if w.superview !== self { insertSubview(w, at: 0) }; w.isUserInteractionEnabled = false; w.accessibilityElementsHidden = true; w.isHidden = false }
        if let front { front.isUserInteractionEnabled = true; front.accessibilityElementsHidden = false; if front.superview !== self { addSubview(front) } else { bringSubviewToFront(front) } }
        accessibilityElements = front.map { [$0] } ?? [] // pages behind it are not read out
        setNeedsLayout()
    }
    override func layoutSubviews() { super.layoutSubviews(); for v in subviews { v.frame = bounds } }
}
