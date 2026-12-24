import Foundation
import Observation
import UIKit
import WebKit

enum SpaceColor: String, Codable, CaseIterable, Identifiable {
    case green, teal, blue, violet, rose, amber, slate
    var id: String { rawValue }
}
struct Space: Codable, Identifiable, Equatable {
    var id = newID("space_")
    var name: String, color: SpaceColor
    /// When set, this space keeps its own cookies and logins.
    var dataID: UUID?
}
struct SavedTab: Codable { var id: String, space: String, url: String?, title: String, pinned: Bool, owner: String?, forTasks: [String], task: String?, last: Date, hasState: Bool }
struct Visit: Codable, Identifiable, Equatable { var url: String, title: String, t: Date; var id: String { url } }

@MainActor @Observable final class Tab: Identifiable, Leasable {
    let id: String, isPrivate: Bool
    var space: String
    var url: URL?
    var title = ""
    var pinned = false
    var owner: String?
    var loading = false
    var progress = 0.0
    var canBack = false
    var canForward = false
    var secure = false
    var icon: UIImage?
    var failure: String?
    var desktop = false
    @ObservationIgnored var last = Date()
    @ObservationIgnored var forTasks: [String] = []
    /// The one task that may use this tab, when its agent works on several.
    @ObservationIgnored var task: String?
    @ObservationIgnored var web: WKWebView?
    @ObservationIgnored var watching: [NSKeyValueObservation] = []
    /// Back and forward list, as WebKit saves it. Not written to disk once a card or password was filled in this tab.
    @ObservationIgnored var state: Data?
    @ObservationIgnored var filled = false
    @ObservationIgnored var frames: [WKFrameInfo] = []
    @ObservationIgnored var liveUntil = Date.distantPast
    @ObservationIgnored var busy = false
    @ObservationIgnored var opened: String?
    @ObservationIgnored var notice: String?
    @ObservationIgnored var commits = 0

    init(id: String = newID("tab_"), space: String, url: URL? = nil, isPrivate: Bool = false, owner: String? = nil, task: String? = nil) { self.id = id; self.space = space; self.url = url; self.isPrivate = isPrivate; self.owner = owner; self.task = task }
    var name: String { !title.isEmpty ? title : url.map { $0.host() ?? $0.absoluteString } ?? "New Tab" }
    var host: String { url?.host().map { $0.hasPrefix("www.") ? String($0.dropFirst(4)) : $0 } ?? "" }
}

enum SearchEngine: String, Codable, CaseIterable, Identifiable {
    case google = "Google", duckduckgo = "DuckDuckGo", bing = "Bing", brave = "Brave Search"
    var id: String { rawValue }
    func url(_ q: String) -> URL {
        let base = switch self { case .google: "https://www.google.com/search"; case .duckduckgo: "https://duckduckgo.com/"; case .bing: "https://www.bing.com/search"; case .brave: "https://search.brave.com/search" }
        return URL(string: base)!.appending(queryItems: [URLQueryItem(name: "q", value: q)])
    }
}

/// Turns what was typed into an address, or nil when it is a search.
func addressFrom(_ typed: String) -> URL? {
    let s = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !s.isEmpty, !s.contains(where: \.isWhitespace) else { return nil }
    if let u = URL(string: s), let scheme = u.scheme?.lowercased(), scheme == "http" || scheme == "https" { return u.host()?.isEmpty == false ? u : nil }
    let host = s.split(whereSeparator: { "/?#".contains($0) }).first.map(String.init) ?? ""
    let name = host.split(separator: ":", omittingEmptySubsequences: false)
    guard name.count <= 2, let h = name.first, !h.isEmpty, name.count == 1 || UInt16(name[1]) != nil, !host.contains("@") else { return nil }
    let parts = h.split(separator: ".", omittingEmptySubsequences: false)
    let ip = parts.count == 4 && parts.allSatisfy { UInt8($0) != nil }
    let domain = parts.count >= 2 && !parts.contains("") && parts.last!.count >= 2 && parts.last!.allSatisfy(\.isLetter)
    guard ip || domain || h == "localhost" else { return nil }
    let local = h == "localhost" || (ip && (h.hasPrefix("127.") || h.hasPrefix("10.") || h.hasPrefix("192.168.") || h.hasPrefix("100.")))
    return URL(string: "\(local ? "http" : "https")://\(s)")
}
