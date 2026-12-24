import Foundation
import Network
import Observation
import UIKit

/// The agent connection: one encrypted port on one address the person picked. Off until they turn it on, and only while the app is on screen.
@MainActor @Observable final class AgentServer: HTTPHandler {
    static let port: UInt16 = 7831
    enum State: Equatable { case off, starting, on(String), unavailable(String), failed(String) }
    private struct Saved: Codable { var enabled = false, address: String? }

    private(set) var state = State.off
    private(set) var enabled: Bool
    private(set) var address: String?
    private(set) var pin: Data?
    private(set) var addresses: [NetAddress] = []
    @ObservationIgnored private var server: HTTPServer?
    @ObservationIgnored private var foreground = false
    @ObservationIgnored private var pairHits: [Date] = []
    private let monitor = NWPathMonitor()
    let registry: AgentRegistry, tools: AgentTools, disk: Disk

    init(registry: AgentRegistry, tools: AgentTools, disk: Disk) {
        self.registry = registry; self.tools = tools; self.disk = disk
        let s = disk.read("connection.json", Saved.self) ?? Saved()
        enabled = s.enabled; address = s.address
        registry.onRevoked.append { [weak self] a in self?.server?.drop(agentID: a.id) }
        monitor.pathUpdateHandler = { [weak self] _ in Task { @MainActor in self?.networkChanged() } }
        monitor.start(queue: .main)
    }
    func setEnabled(_ on: Bool, address a: String? = nil) {
        enabled = on
        if let a { address = a }
        if on, address == nil || !NetAddress.current().contains(where: { $0.ip == address }) { address = NetAddress.current().first?.ip ?? address }
        try? disk.write("connection.json", Saved(enabled: enabled, address: address))
        restart()
    }
    func setForeground(_ on: Bool) { guard on != foreground else { return }; foreground = on; if on { restart() } else { close(); state = .off } }
    private func networkChanged() {
        addresses = NetAddress.current()
        guard enabled, foreground else { return }
        let here = addresses.contains { $0.ip == address }
        if case .on = state, here { return }
        restart()
    }
    private func close() { server?.stop(); server = nil }
    func restart() {
        close(); addresses = NetAddress.current()
        guard enabled, foreground else { state = .off; return }
        // Only the address the person chose. On another network the port stays shut until they choose again.
        guard let address, addresses.contains(where: { $0.ip == address }) else { state = .unavailable(address ?? ""); return }
        state = .starting
        do {
            let id = try ServerIdentity.load(); pin = id.pin
            let s = try HTTPServer(address: address, port: Self.port, identity: id.identity, handler: self)
            server = s
            s.start { [weak self, weak s] err in
                guard let self, let s, self.server === s else { return }
                if let err { self.close(); self.state = .failed("The port could not be opened. \(err.localizedDescription)") } else { self.state = .on(address) }
            }
        } catch { state = .failed(error.localizedDescription) }
    }

    struct Pairing: Equatable { let command: String, link: String, expires: Date }
    func pairing(name: String) throws -> Pairing {
        guard case .on(let host) = state, let pin else { throw UserError("Turn on the agent connection first.") }
        let c = try registry.createCode(name: name)
        let link = "portico://\(host):\(Self.port)?code=\(c.code)&pin=\(pin.base64URL)"
        let cmd = "curl -fsSk --pinnedpubkey \"sha256//\(pin.base64EncodedString())\" -H \"X-Pair-Code: \(c.code)\" https://\(host):\(Self.port)/connector -o portico-agent.mjs && node portico-agent.mjs pair \"\(link)\""
        return Pairing(command: cmd, link: link, expires: c.expires)
    }

    // MARK: requests
    private func pairAllowed() -> Bool {
        pairHits = pairHits.filter { Date().timeIntervalSince($0) < 60 }
        guard pairHits.count < 30 else { return false }
        pairHits.append(Date()); return true
    }
    private static let unauthorized = HTTPReply.json(401, ["error": "unauthorized"], ["WWW-Authenticate": "Bearer"])
    func admit(_ h: HTTPHead) -> Admission {
        switch (h.path, h.method) {
        case ("/pair", "POST"), ("/connector", "GET") where h.path == "/pair" || h["x-pair-code"] != nil:
            return pairAllowed() ? .accept(maxBody: 4096, agentID: nil) : .refuse(.json(429, ["error": "slow_down"]))
        default:
            guard let auth = h["authorization"], auth.hasPrefix("Bearer "), let a = registry.authenticate(String(auth.dropFirst(7)), addr: h.remote) else { return .refuse(Self.unauthorized) }
            if h.path == "/connector", h.method == "GET" { return .accept(maxBody: 0, agentID: a.id) } // lets a connector update itself
            if h.path != "/mcp" { return .refuse(.json(404, ["error": "not_found"])) }
            if h.method != "POST" { return .refuse(.json(405, ["error": "method_not_allowed"], ["Allow": "POST"])) }
            return .accept(maxBody: 1 << 20, agentID: a.id)
        }
    }
    func respond(_ h: HTTPHead, body: Data, agentID: String?, gone: ClientGone) async -> HTTPReply {
        if h.path == "/pair" {
            let code = ((try? JSONSerialization.jsonObject(with: body)) as? [String: Any])?["code"] as? String ?? ""
            do { let r = try registry.redeem(code, addr: h.remote); return .json(200, ["token": r.token, "id": r.agent.id, "name": r.agent.name]) }
            catch { let e = error as? AgentError; return .json(403, ["error": e?.code ?? "bad_code", "message": e?.message ?? ""]) }
        }
        if h.path == "/connector" {
            guard registry.get(agentID) != nil || (try? registry.checkCode(h["x-pair-code"] ?? "")) != nil else { return .json(403, ["error": "bad_code"]) }
            guard let u = Bundle.main.url(forResource: "portico-agent", withExtension: "mjs"), let d = try? Data(contentsOf: u) else { return .json(500, ["error": "internal"]) }
            return HTTPReply(status: 200, body: d, type: "text/javascript")
        }
        guard let agent = registry.get(agentID) else { return Self.unauthorized } // removed while uploading
        guard let m = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any], m["jsonrpc"] as? String == "2.0", let method = m["method"] as? String else {
            return .json(400, ["jsonrpc": "2.0", "id": NSNull(), "error": ["code": -32600, "message": "Send one JSON-RPC request."]])
        }
        guard let id = m["id"], id is String || id is NSNumber else { return HTTPReply(status: 202) } // a notification
        let params = m["params"] as? [String: Any] ?? [:]
        func ok(_ r: Any) -> HTTPReply { .json(200, ["jsonrpc": "2.0", "id": id, "result": r]) }
        func bad(_ c: Int, _ t: String) -> HTTPReply { .json(200, ["jsonrpc": "2.0", "id": id, "error": ["code": c, "message": t]]) }
        switch method {
        case "initialize":
            let known = ["2025-06-18", "2025-03-26", "2024-11-05"], want = params["protocolVersion"] as? String ?? ""
            return ok(["protocolVersion": known.contains(want) ? want : known[0], "capabilities": ["tools": [String: Any]()], "serverInfo": ["name": "portico-browser-ios", "version": "0.1.0"], "instructions": AgentTools.instructions])
        case "ping": return ok([String: Any]())
        case "tools/list": return ok(["tools": tools.listing])
        case "tools/call":
            guard let name = params["name"] as? String, tools.has(name) else { return bad(-32602, "Unknown tool.") }
            let told = { (k: String, re: String) in h[k].flatMap { $0.range(of: "^\(re)$", options: .regularExpression) != nil ? $0 : nil } }
            let via = Via(taskID: h["x-portico-task"] == nil ? nil : told("x-portico-task", "task_[0-9a-f]{4,40}") ?? "none", listener: told("x-portico-listener", "[A-Za-z0-9_-]{8,60}"), version: told("x-portico-connector", "[0-9]{1,4}").flatMap(Int.init) ?? 1)
            return ok(await tools.call(name, params["arguments"] as? [String: Any] ?? [:], agent: agent, via: via, gone: gone))
        default: return bad(-32601, "Method not found.")
        }
    }
}
