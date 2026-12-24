import Foundation
import CryptoKit

func newID(_ prefix: String) -> String { prefix + randomBytes(5).map { String(format: "%02x", $0) }.joined() }
func randomBytes(_ n: Int) -> Data {
    var b = [UInt8](repeating: 0, count: n)
    precondition(SecRandomCopyBytes(kSecRandomDefault, n, &b) == errSecSuccess)
    return Data(b)
}
func sha256Hex(_ s: String) -> String { SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined() }
extension Data {
    var base64URL: String { base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
}
extension String {
    /// Names come from people, but are shown in prompts: no control or invisible direction characters.
    func cleanName(_ max: Int = 40) -> String {
        let s = String(String.UnicodeScalarView(unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) && $0.properties.generalCategory != .format }))
        return String(s.trimmingCharacters(in: .whitespacesAndNewlines).prefix(max))
    }
    var oneLine: String { split(whereSeparator: \.isWhitespace).joined(separator: " ") }
}

/// An error whose message is safe to show to an agent.
struct AgentError: Error, Equatable {
    let code: String, message: String
    init(_ code: String, _ message: String) { self.code = code; self.message = message }
    static let stopped = AgentError("stopped", "The user stopped you.")
}
/// An error whose message is shown to the person.
struct UserError: LocalizedError { let text: String; init(_ t: String) { text = t }; var errorDescription: String? { text } }

/// Owner-only JSON files that iOS keeps encrypted while the phone is locked.
struct Disk {
    let dir: URL
    init(dir: URL) { self.dir = dir; try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true) }
    static var app: Disk { Disk(dir: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appending(path: "Portico")) }
    func url(_ name: String) -> URL { dir.appending(path: name) }
    func read<T: Decodable>(_ name: String, _ type: T.Type = T.self) -> T? {
        guard let d = try? Data(contentsOf: url(name)) else { return nil }
        if let v = try? JSONDecoder().decode(T.self, from: d) { return v }
        // Keep a damaged file instead of silently overwriting it.
        try? FileManager.default.moveItem(at: url(name), to: url("\(name).damaged-\(Int(Date().timeIntervalSince1970))"))
        return nil
    }
    func write<T: Encodable>(_ name: String, _ value: T) throws {
        try FileManager.default.createDirectory(at: url(name).deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(value).write(to: url(name), options: [.atomic, .completeFileProtection])
    }
    func remove(_ name: String) { try? FileManager.default.removeItem(at: url(name)) }
}

enum WebOrigin {
    /// scheme://host[:port] in the same form a page reports as `origin`, or nil for anything but http(s).
    static func of(_ url: URL?) -> String? {
        guard let url, let c = URLComponents(url: url, resolvingAgainstBaseURL: true), let scheme = c.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = c.encodedHost?.lowercased(), !host.isEmpty else { return nil }
        let port = c.port.flatMap { $0 == (scheme == "https" ? 443 : 80) ? nil : ":\($0)" } ?? ""
        return "\(scheme)://\(host)\(port)"
    }
    static func of(_ s: String) -> String? { of(URL(string: s.trimmingCharacters(in: .whitespacesAndNewlines))) }
    /// Saved items go to https pages only. Plain http on this device is accepted in development builds, for tests.
    static func isSecure(_ origin: String?) -> Bool {
        guard let origin, let u = URL(string: origin) else { return false }
        if u.scheme == "https" { return true }
        #if DEBUG
        return u.scheme == "http" && ["localhost", "127.0.0.1"].contains(u.host() ?? "")
        #else
        return false
        #endif
    }
    static func host(_ origin: String) -> String { URL(string: origin)?.host() ?? origin }
}
