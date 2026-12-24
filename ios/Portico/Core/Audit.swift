import Foundation
import Observation

/// What agents did with saved items. Only these fields are ever written, so a value cannot slip in by accident.
struct AuditRow: Codable, Identifiable, Equatable { var id = UUID(); var t = Date(); var agent: String, action: String, kind: String, item: String?, site: String?, outcome: String }

@MainActor @Observable final class Audit {
    private(set) var rows: [AuditRow]
    private let disk: Disk
    init(disk: Disk) { self.disk = disk; rows = disk.read("vault-activity.json", [AuditRow].self) ?? [] }
    func add(_ agent: Agent, _ action: String, _ kind: ItemKind, item: String? = nil, site: String? = nil, _ outcome: String) {
        rows.append(AuditRow(agent: agent.name, action: action, kind: kind.rawValue, item: item.map { String($0.prefix(120)) }, site: site.map { String($0.prefix(300)) }, outcome: outcome))
        if rows.count > 500 { rows.removeFirst(rows.count - 500) }
        try? disk.write("vault-activity.json", rows)
    }
}

/// Remembers values filled from the vault and removes them from everything agents get back. Memory only.
/// Values under 6 characters (a card's security code) are too short to search for; hiding the field protects those.
@MainActor final class Redactor {
    private var secrets: [String: NSRegularExpression] = [:]
    func add(_ v: String?) {
        guard let v, v.count >= 6, secrets[v] == nil else { return }
        var unreserved = CharacterSet.alphanumerics; unreserved.insert(charactersIn: "-_.!~*'()")
        let enc = v.addingPercentEncoding(withAllowedCharacters: unreserved.intersection(CharacterSet(charactersIn: Unicode.Scalar(0)...Unicode.Scalar(127)))) ?? v
        let json = (try? JSONSerialization.data(withJSONObject: [v], options: [.withoutEscapingSlashes])).flatMap { String(data: $0, encoding: .utf8) }.map { String($0.dropFirst(2).dropLast(2)) } ?? v
        let b64 = Data(v.utf8).base64EncodedString().replacingOccurrences(of: "=", with: "")
        let forms = Set([v, enc, enc.replacingOccurrences(of: "%20", with: "+"), json, v.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;"), b64])
        var parts = forms.sorted { $0.count > $1.count }.map(NSRegularExpression.escapedPattern(for:))
        if v.allSatisfy(\.isNumber), (12...19).contains(v.count) { parts.append(v.map(String.init).joined(separator: "[\\s.\\-\\u00a0]*")) }
        secrets[v] = try? NSRegularExpression(pattern: parts.joined(separator: "|"), options: .caseInsensitive)
    }
    func clean(_ text: String) -> String {
        secrets.values.reduce(text) { s, re in re.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "[hidden secret]") }
    }
    func found(_ text: String) -> Bool { secrets.values.contains { $0.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil } }
}
