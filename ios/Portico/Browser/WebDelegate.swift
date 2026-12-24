import Foundation
import QuickLook
import Observation
import UIKit
import WebKit

struct PageDialog: Identifiable {
    enum Kind { case alert, confirm, prompt(String), open(URL) }
    let id = UUID()
    let site: String, message: String, kind: Kind, answer: (String?) -> Void
}
struct LoginOffer: Identifiable, Equatable { let id = UUID(); let origin: String, username: String, password: String, tabID: String; static func == (a: Self, b: Self) -> Bool { a.id == b.id } }

@MainActor final class WebDelegate: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, UIScrollViewDelegate {
    /// The page's message handler list keeps a strong reference, so it gets a go-between.
    final class Weak: NSObject, WKScriptMessageHandler {
        weak var to: WebDelegate?
        func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { to?.userContentController(c, didReceive: m) }
    }
    let weak = Weak()
    private unowned let b: Browser
    init(_ b: Browser) { self.b = b; super.init(); weak.to = self }

    // MARK: messages from page.js. Pages cannot send these: the handler exists only in Portico's own script world.
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let w = m.webView, let t = b.tab(for: w), let o = m.body as? [String: Any], let k = o["k"] as? String else { return }
        if k == "frame" { if t.frames.count < 200 { t.frames.append(m.frameInfo) }; return }
        // The site comes from WebKit, not from the page. Embedded frames are refused.
        guard m.frameInfo.isMainFrame, t.owner == nil, !t.isPrivate, let origin = Self.origin(m.frameInfo.securityOrigin), WebOrigin.isSecure(origin), let user = o["username"] as? String, user.count <= 300 else { return }
        if k == "user" { b.typedUser = (origin, user, Date()) }
        if k == "login", let pw = o["password"] as? String, !pw.isEmpty, pw.count <= 2000 {
            let earlier = b.typedUser.flatMap { $0.origin == origin && Date().timeIntervalSince($0.t) < 300 ? $0.name : nil }
            b.loginOffer = LoginOffer(origin: origin, username: user.isEmpty ? earlier ?? "" : user, password: pw, tabID: t.id)
        }
    }
    static func origin(_ s: WKSecurityOrigin) -> String? {
        guard !s.host.isEmpty else { return nil }
        let host = s.host.contains(":") && !s.host.hasPrefix("[") ? "[\(s.host)]" : s.host
        return WebOrigin.of("\(s.protocol)://\(host)\(s.port == 0 ? "" : ":\(s.port)")")
    }

    // MARK: navigation
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, preferences p: WKWebpagePreferences, decisionHandler done: @escaping @MainActor (WKNavigationActionPolicy, WKWebpagePreferences) -> Void) {
        let t = b.tab(for: w)
        if t?.desktop == true { p.preferredContentMode = .desktop }
        guard let u = a.request.url, let scheme = u.scheme?.lowercased() else { return done(.cancel, p) }
        if a.shouldPerformDownload { return done(.download, p) }
        if ["http", "https", "about", "blob"].contains(scheme) || (scheme == "data" && a.targetFrame?.isMainFrame != true) || scheme == "javascript" { return done(.allow, p) }
        done(.cancel, p)
        // Links to other apps: only for the person, only in the tab they are looking at, and only after they agree.
        if let t, t.owner == nil, t === b.current, a.navigationType == .linkActivated || a.sourceFrame.isMainFrame, scheme != "file", b.dialog == nil {
            b.dialog = PageDialog(site: t.host, message: "This page wants to open another app (\(scheme)).", kind: .open(u)) { if $0 != nil { UIApplication.shared.open(u) } }
        }
    }
    func webView(_ w: WKWebView, decidePolicyFor r: WKNavigationResponse, decisionHandler done: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        let attached = (r.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().hasPrefix("attachment") ?? false
        done(attached || !r.canShowMIMEType ? .download : .allow)
    }
    func webView(_ w: WKWebView, navigationAction: WKNavigationAction, didBecome d: WKDownload) { b.downloads.take(d) }
    func webView(_ w: WKWebView, navigationResponse: WKNavigationResponse, didBecome d: WKDownload) { b.downloads.take(d); if w.url == nil, let t = b.tab(for: w), t !== b.current { b.close(t) } }
    func webView(_ w: WKWebView, didStartProvisionalNavigation n: WKNavigation!) { b.tab(for: w)?.failure = nil }
    func webView(_ w: WKWebView, didCommit n: WKNavigation!) {
        guard let t = b.tab(for: w) else { return }
        t.commits += 1; t.frames.removeAll { $0.webView !== w || !$0.isMainFrame }; t.failure = nil
        if let u = w.url { t.url = u }
        t.icon = t.url?.host().flatMap(b.cachedIcon)
        b.place()
    }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
        guard let t = b.tab(for: w) else { return }
        t.title = w.title ?? ""
        b.visited(t); b.save()
        Task { await b.fetchIcon(t) }
    }
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { failed(w, e) }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { failed(w, e) }
    private func failed(_ w: WKWebView, _ e: Error) {
        let e = e as NSError
        // Cancelled by a newer load, or handed over to a download. Neither is a failure.
        guard let t = b.tab(for: w), !(e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled), !(e.domain == "WebKitErrorDomain" && e.code == 102) else { return }
        if let u = e.userInfo[NSURLErrorFailingURLErrorKey] as? URL { t.url = u }
        t.failure = e.localizedDescription; t.title = ""
        b.place()
    }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { if let t = b.tab(for: w) { if t === b.current { w.reload() } else { t.failure = nil; w.reload() } } }

    // MARK: windows, dialogs, devices
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let from = b.tab(for: w), let u = a.request.url, WebOrigin.of(u) != nil || u.absoluteString == "about:blank" || u.absoluteString.isEmpty || u.scheme == "blob" else { return nil }
        let t = b.create(u, space: from.space, isPrivate: from.isPrivate, owner: from.owner, task: from.task, config: c, after: from)
        from.opened = t.id
        if from.owner != nil { b.keepLive(t) }
        if from === b.current { b.activate(t) }
        return t.web
    }
    func webViewDidClose(_ w: WKWebView) { if let t = b.tab(for: w), !t.pinned { b.close(t) } }
    /// A page in the background, or one an agent is using, may not put a question in front of the person.
    private func ask(_ w: WKWebView, _ f: WKFrameInfo, _ text: String, _ kind: PageDialog.Kind, _ quiet: String?, _ done: @escaping (String?) -> Void) {
        guard let t = b.tab(for: w) else { return done(nil) }
        t.notice = String(text.prefix(300))
        guard t === b.current, t.owner == nil, b.dialog == nil else { return done(quiet) }
        b.dialog = PageDialog(site: Self.origin(f.securityOrigin).map(WebOrigin.host) ?? t.host, message: String(text.prefix(1500)), kind: kind, answer: done)
    }
    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler done: @escaping @MainActor () -> Void) { ask(w, f, m, .alert, "") { _ in done() } }
    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler done: @escaping @MainActor (Bool) -> Void) { ask(w, f, m, .confirm, nil) { done($0 != nil) } }
    func webView(_ w: WKWebView, runJavaScriptTextInputPanelWithPrompt m: String, defaultText d: String?, initiatedByFrame f: WKFrameInfo, completionHandler done: @escaping @MainActor (String?) -> Void) { ask(w, f, m, .prompt(d ?? ""), nil) { done($0) } }
    func webView(_ w: WKWebView, requestMediaCapturePermissionFor o: WKSecurityOrigin, initiatedByFrame f: WKFrameInfo, type: WKMediaCaptureType, decisionHandler done: @escaping @MainActor (WKPermissionDecision) -> Void) {
        let t = b.tab(for: w); done(t?.owner == nil && t === b.current ? .prompt : .deny)
    }

    // MARK: scrolling hides the buttons, so the page gets the room
    private var start: CGFloat = 0
    func scrollViewWillBeginDragging(_ s: UIScrollView) { start = s.contentOffset.y }
    func scrollViewDidScroll(_ s: UIScrollView) {
        guard s.isDragging, s === b.current?.web?.scrollView, s.contentSize.height > s.bounds.height + 200 else { return }
        let d = s.contentOffset.y - start
        if d > 60, !b.barsHidden, s.contentOffset.y > 40 { b.barsHidden = true; start = s.contentOffset.y } else if d < -30 || s.contentOffset.y <= 0, b.barsHidden { b.barsHidden = false; start = s.contentOffset.y }
    }
    func scrollViewShouldScrollToTop(_ s: UIScrollView) -> Bool { b.barsHidden = false; return true }
}

/// Files go to the app's Downloads folder, which also shows in the Files app.
@MainActor @Observable final class Downloads: NSObject, WKDownloadDelegate {
    @Observable final class Item: Identifiable {
        let id = UUID(); let name: String, url: URL; var state: State; let progress: Progress?
        enum State: Equatable { case running, done, failed(String) }
        init(_ url: URL, _ s: State, _ p: Progress? = nil) { self.url = url; name = url.lastPathComponent; state = s; progress = p }
    }
    private(set) var items: [Item] = []
    @ObservationIgnored private var live: [ObjectIdentifier: (WKDownload, Item?)] = [:]
    static let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appending(path: "Downloads")
    var running: Int { items.count { $0.state == .running } }
    override init() {
        super.init()
        try? FileManager.default.createDirectory(at: Self.dir, withIntermediateDirectories: true)
        let f = (try? FileManager.default.contentsOfDirectory(at: Self.dir, includingPropertiesForKeys: [.contentModificationDateKey], options: .skipsHiddenFiles)) ?? []
        let date = { (u: URL) in (try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
        items = f.sorted { date($0) > date($1) }.map { Item($0, .done) }
    }
    func take(_ d: WKDownload) { d.delegate = self; live[ObjectIdentifier(d)] = (d, nil) }
    func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename s: String, completionHandler done: @escaping @MainActor (URL?) -> Void) {
        let u = Self.free(s), i = Item(u, .running, d.progress)
        live[ObjectIdentifier(d)] = (d, i); items.insert(i, at: 0); done(u)
    }
    static func free(_ suggested: String) -> URL {
        var clean = String(suggested.replacingOccurrences(of: "/", with: "_").cleanName(150).drop { $0 == "." }); if clean.isEmpty { clean = "download" }
        let base = (clean as NSString).deletingPathExtension, ext = (clean as NSString).pathExtension
        for n in 0... { let u = dir.appending(path: n == 0 ? clean : "\(base) \(n + 1)\(ext.isEmpty ? "" : ".\(ext)")"); if !FileManager.default.fileExists(atPath: u.path) { return u } }
        fatalError()
    }
    func downloadDidFinish(_ d: WKDownload) { live.removeValue(forKey: ObjectIdentifier(d))?.1?.state = .done }
    func download(_ d: WKDownload, didFailWithError e: Error, resumeData: Data?) {
        let i = live.removeValue(forKey: ObjectIdentifier(d))?.1
        i?.state = .failed(e.localizedDescription); if let u = i?.url { try? FileManager.default.removeItem(at: u) }
    }
    func cancel(_ i: Item) { if let d = live.values.first(where: { $0.1 === i })?.0 { d.cancel { _ in } }; i.state = .failed("Cancelled"); try? FileManager.default.removeItem(at: i.url) }
    func remove(_ i: Item) { if i.state == .running { cancel(i) }; try? FileManager.default.removeItem(at: i.url); items.removeAll { $0 === i } }
}
