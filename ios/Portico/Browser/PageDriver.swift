import Foundation
import UIKit
import WebKit

/// Carries out agents' page actions with WebKit.
@MainActor final class PageDriver: PageDriving {
    private let b: Browser, redactor: Redactor
    init(_ b: Browser, _ r: Redactor) { self.b = b; redactor = r }

    private func info(_ t: Tab) -> TabInfo {
        TabInfo(id: t.id, title: t.name, url: t.url?.absoluteString ?? "", space: t.isPrivate ? "" : b.spaces.first { $0.id == t.space }?.name ?? "", onScreen: t === b.current, pinned: t.pinned, owner: t.owner, isPrivate: t.isPrivate, task: t.task)
    }
    func tabs() -> [TabInfo] { b.tabs.map(info) }
    private func live(_ id: String) throws -> Tab {
        try stopped()
        guard let t = b.tab(id) else { throw AgentError("no_tab", "That tab was closed.") }
        b.keepLive(t); return t
    }
    private func stopped() throws { if Task.isCancelled { throw AgentError.stopped } }
    private func pause(_ ms: Int) async throws { do { try await Task.sleep(for: .milliseconds(ms)) } catch { throw AgentError.stopped } }
    /// One action at a time in each tab, so two calls cannot type over each other or uncover a masked field.
    private func alone<T>(_ t: Tab, _ f: () async throws -> T) async throws -> T {
        while t.busy { try await pause(30) }
        t.busy = true; defer { t.busy = false }
        return try await f()
    }
    private func op(_ t: Tab, _ name: String, _ args: [String: Any] = [:]) async throws -> Any? {
        for n in 0... {
            try stopped()
            do { return try await b.run(t, name, args) }
            catch let e as Browser.PageError {
                switch e.text {
                case "needs_user": throw AgentError("needs_user", "Choosing files needs the user. Ask them to do it.")
                case "wrong_site": throw AgentError("wrong_site", "The page changed to another site. Nothing was filled.")
                case "insecure_form": throw AgentError("insecure_form", "This form would send the details without encryption. Nothing was filled.")
                default: throw AgentError("page_error", e.text)
                }
            } catch let e as AgentError { throw e } catch {
                // The page went away in the middle. Reading again is safe; repeating a click is not.
                if ["read", "origin", "hasText", "mask"].contains(name), n < 3 { try await pause(250); continue }
                if name == "click" || name == "key" { return "" } // the action itself left the page
                throw AgentError("page_busy", "The page is changing. Read it again, then retry.")
            }
        }
        return nil
    }
    private func settle(_ t: Tab, _ max: Double = 20) async throws {
        try await pause(250)
        let end = Date().addingTimeInterval(max)
        while Date() < end, t.failure == nil, t.web?.isLoading == true { try await pause(100) }
        guard b.tab(t.id) != nil else { throw AgentError("no_tab", "That tab was closed.") }
        if let f = t.failure { throw AgentError("load_failed", "The page did not load: \(f)") }
    }
    private func ready(_ t: Tab) async throws { if t.web?.isLoading == true { try await settle(t, 10) } }

    func open(_ url: URL, for agent: Agent, onTab: (String) -> Void) async throws -> TabInfo {
        // Never next to private tabs: the agent's tab goes into the person's current space.
        let t = b.create(url, isPrivate: false, owner: agent.id, task: agent.taskID)
        onTab(t.id); b.keepLive(t)
        try await settle(t); return info(t)
    }
    func close(_ id: String) { if let t = b.tab(id) { b.close(t) } }
    func show(_ id: String) { if let t = b.tab(id) { b.activate(t) } }
    func navigate(_ id: String, url: URL?, action: String?) async throws -> TabInfo {
        let t = try live(id)
        return try await alone(t) {
            switch action {
            case "back": t.web?.goBack()
            case "forward": t.web?.goForward()
            case "reload": b.reload(t)
            default: if let url { b.load(t, url) }
            }
            try await settle(t); return info(t)
        }
    }
    func read(_ id: String) async throws -> (title: String, url: String, text: String) {
        let t = try live(id)
        return try await alone(t) {
            try await ready(t)
            let o = try await op(t, "read") as? [String: Any] ?? [:]
            var text = o["text"] as? String ?? ""
            if let n = t.notice { text = "(The page showed a message: \(n.oneLine))\n" + text; t.notice = nil }
            return (o["title"] as? String ?? "", o["url"] as? String ?? "", text)
        }
    }
    private func after(_ t: Tab, _ said: String) async throws -> String {
        try await settle(t, 10)
        let n = t.opened.flatMap(b.tab); t.opened = nil
        let m = t.notice.map { " The page showed a message: \"\($0.oneLine)\"." } ?? ""; t.notice = nil
        return "\(said) The page is now \"\(t.name.oneLine)\" at \(t.url?.absoluteString ?? "").\(n.map { " It opened a new tab: \($0.id)." } ?? "")\(m)"
    }
    func click(_ id: String, ref: String) async throws -> String {
        let t = try live(id)
        return try await alone(t) { t.opened = nil; t.notice = nil; let l = try await op(t, "click", ["ref": ref]) as? String ?? ""; return try await after(t, "Clicked \"\(l)\".") }
    }
    func type(_ id: String, ref: String, text: String, append: Bool, submit: Bool) async throws -> String {
        let t = try live(id)
        return try await alone(t) {
            _ = try await op(t, "type", ["ref": ref, "text": text, "append": append])
            guard submit else { return "Typed." }
            _ = try await op(t, "key", ["key": "Enter"]); return try await after(t, "Typed and pressed Enter.")
        }
    }
    func select(_ id: String, ref: String, option: String) async throws -> String {
        let t = try live(id); return try await alone(t) { "Chose \"\(try await op(t, "select", ["ref": ref, "option": option]) as? String ?? "")\"." }
    }
    func key(_ id: String, _ key: String) async throws -> String {
        let t = try live(id); return try await alone(t) { _ = try await op(t, "key", ["key": key]); return try await after(t, "Pressed \(key).") }
    }
    func scroll(_ id: String, _ direction: String) async throws -> String {
        let t = try live(id)
        return try await alone(t) { let o = try await op(t, "scroll", ["direction": direction]) as? [String: Any]; return "Scrolled to \(o?["at"] ?? 0) of \(o?["of"] ?? 0)." }
    }
    func wait(_ id: String, text: String, seconds: Double) async throws -> String {
        let t = try live(id), end = Date().addingTimeInterval(seconds)
        while true {
            if let ok = try? await op(t, "hasText", ["text": text]) as? Bool, ok { return "It is on the page." }
            if Date() > end { throw AgentError("not_found", "It did not appear in time.") }
            try await pause(250); b.keepLive(t)
        }
    }
    func origin(_ id: String) async -> String? {
        guard let t = b.tab(id) else { return nil }
        b.keepLive(t)
        return try? await op(t, "origin") as? String // asked of the page's own document, not taken from the address bar
    }
    func fill(_ id: String, _ kind: ItemKind, origin: String, data: [String: String]) async throws -> [String] {
        let t = try live(id)
        return try await alone(t) { t.filled = true; b.disk.remove("tabs/\(t.id)"); return try await op(t, "fill", ["kind": kind.rawValue, "origin": origin, "data": data]) as? [String] ?? [] }
    }

    func screenshot(_ id: String) async throws -> Data {
        let t = try live(id)
        return try await alone(t) {
            try await ready(t)
            let commits = t.commits
            do {
                var text = try await op(t, "mask", ["on": true]) as? String ?? ""
                for f in t.frames where !f.isMainFrame { // payment forms and other embedded pages have fields to hide too
                    if let s = try? await b.run(t, "mask", ["on": true], frame: f) as? String { text += "\n" + s }
                }
                if redactor.found(text) { throw AgentError("secret_on_page", "The page is showing a saved secret, so no picture was taken. Use read_page.") }
                guard let w = t.web, w.window != nil else { throw AgentError("page_busy", "The page has not been drawn yet. Try again.") }
                let c = WKSnapshotConfiguration(); c.afterScreenUpdates = true; c.snapshotWidth = NSNumber(value: min(w.bounds.width, 900))
                let img = try await w.takeSnapshot(configuration: c)
                // A new page would not have had its fields hidden.
                guard t.commits == commits, let d = img.jpegData(compressionQuality: 0.75) else { throw AgentError("page_busy", "The page changed while the picture was taken. Try again.") }
                await unmask(t); return d
            } catch { await unmask(t); throw error }
        }
    }
    private func unmask(_ t: Tab) async {
        _ = try? await b.run(t, "mask", ["on": false])
        for f in t.frames where !f.isMainFrame { _ = try? await b.run(t, "mask", ["on": false], frame: f) }
    }
}
