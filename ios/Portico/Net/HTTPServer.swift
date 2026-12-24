import Foundation
import Network

struct HTTPHead { let method: String, path: String, headers: [String: String]; let remote: String; subscript(h: String) -> String? { headers[h] } }
struct HTTPReply {
    var status: Int, body = Data(), type = "application/json", extra: [String: String] = [:]
    static func json(_ status: Int, _ o: Any, _ extra: [String: String] = [:]) -> HTTPReply { HTTPReply(status: status, body: (try? JSONSerialization.data(withJSONObject: o, options: [.withoutEscapingSlashes])) ?? Data(), extra: extra) }
}
/// Tells a running request that its client went away.
@MainActor final class ClientGone {
    private var gone = false, handlers: [() -> Void] = []
    func whenGone(_ f: @escaping () -> Void) { if gone { f() } else { handlers.append(f) } }
    func fire() { guard !gone else { return }; gone = true; handlers.forEach { $0() }; handlers = [] }
}
enum Admission { case refuse(HTTPReply); case accept(maxBody: Int, agentID: String?) }
@MainActor protocol HTTPHandler: AnyObject {
    /// Decides from the headers alone, before any body is read.
    func admit(_ head: HTTPHead) -> Admission
    func respond(_ head: HTTPHead, body: Data, agentID: String?, gone: ClientGone) async -> HTTPReply
}

/// A small HTTP/1.1 server over TLS, bound to one address. One request per connection.
final class HTTPServer: @unchecked Sendable {
    private let listener: NWListener, queue = DispatchQueue(label: "portico.server"), allowedHosts: Set<String>
    private weak var handler: HTTPHandler?
    private var conns: [ObjectIdentifier: HTTPConnection] = [:]

    init(address: String, port: UInt16, identity: SecIdentity, handler: HTTPHandler) throws {
        let tls = NWProtocolTLS.Options()
        sec_protocol_options_set_local_identity(tls.securityProtocolOptions, sec_identity_create(identity)!)
        sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv12)
        let tcp = NWProtocolTCP.Options(); tcp.enableKeepalive = true; tcp.keepaliveIdle = 20; tcp.noDelay = true
        let p = NWParameters(tls: tls, tcp: tcp)
        p.requiredLocalEndpoint = .hostPort(host: NWEndpoint.Host(address), port: NWEndpoint.Port(rawValue: port)!) // this address only, never all of them
        p.allowLocalEndpointReuse = true
        listener = try NWListener(using: p)
        self.handler = handler
        let h = address.contains(":") ? "[\(address)]" : address
        allowedHosts = ["\(h):\(port)".lowercased()]
    }
    func start(_ onState: @escaping @MainActor (Error?) -> Void) {
        listener.stateUpdateHandler = { s in
            switch s {
            case .ready: Task { @MainActor in onState(nil) }
            case .failed(let e), .waiting(let e): Task { @MainActor in onState(e) }
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] c in self?.take(c) }
        listener.start(queue: queue)
    }
    func stop() { listener.cancel(); queue.async { self.conns.values.forEach { $0.close() }; self.conns = [:] } }
    func drop(agentID: String) { queue.async { self.conns.values.filter { $0.agentID == agentID }.forEach { $0.close() } } }
    private func take(_ c: NWConnection) {
        guard conns.count < 64, let handler else { c.cancel(); return }
        let h = HTTPConnection(c, queue: queue, hosts: allowedHosts, handler: handler)
        conns[ObjectIdentifier(h)] = h
        h.onClose = { [weak self, weak h] in if let h { self?.conns[ObjectIdentifier(h)] = nil } }
        h.start()
    }
}

/// For tests.
func HTTPServerParse(_ s: String) -> HTTPHead? { HTTPConnection.parse(Data(s.utf8), remote: "") }

/// Everything here runs on the server's queue, except the handler calls.
private final class HTTPConnection: @unchecked Sendable {
    private let c: NWConnection, queue: DispatchQueue, hosts: Set<String>
    private weak var handler: HTTPHandler?
    private var buf = Data(), head: HTTPHead?, need = 0, busy = false, responding = false, closed = false, deadline: DispatchWorkItem?, gone: ClientGone?
    var agentID: String?, onClose: () -> Void = {}

    init(_ c: NWConnection, queue: DispatchQueue, hosts: Set<String>, handler: HTTPHandler) { self.c = c; self.queue = queue; self.hosts = hosts; self.handler = handler }
    func start() {
        c.stateUpdateHandler = { [weak self] s in switch s { case .failed, .cancelled, .waiting: self?.close(); default: break } }
        limit(20); c.start(queue: queue); read()
    }
    private func limit(_ s: Double) {
        deadline?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.close() }
        deadline = w; queue.asyncAfter(deadline: .now() + s, execute: w)
    }
    func close() {
        guard !closed else { return }
        closed = true; deadline?.cancel(); c.cancel(); onClose()
        if let g = gone { Task { @MainActor in g.fire() } }
    }
    private func read() {
        c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [self] d, _, end, err in
            if closed { return }
            if let d, !responding { buf.append(d); if buf.count > 2 << 20 { return close() }; if !busy { step() } }
            if end || err != nil { return close() }
            read() // also notices when the client hangs up during a long call
        }
    }
    private func step() {
        if head == nil {
            guard let r = buf.range(of: Data("\r\n\r\n".utf8)) else { if buf.count > 16_384 { send(.json(431, ["error": "too_large"])) }; return }
            guard r.lowerBound <= 16_384, let h = Self.parse(buf[..<r.lowerBound], remote: remote) else { return send(.json(400, ["error": "bad_request"])) }
            buf = Data(buf[r.upperBound...])
            // A web page (including one using DNS rebinding) always sends one of these; agents never do.
            guard hosts.contains(h["host"]?.lowercased() ?? "") else { return send(.json(421, ["error": "wrong_host"])) }
            if h["origin"] != nil || h["sec-fetch-site"] != nil || h["referer"] != nil { return send(.json(403, ["error": "browser_requests_refused"])) }
            if h["transfer-encoding"] != nil { return send(.json(411, ["error": "length_required"])) }
            guard let len = h["content-length"] == nil ? 0 : UInt(h["content-length"]!).map(Int.init(clamping:)) else { return send(.json(400, ["error": "bad_request"])) }
            head = h; busy = true
            Task { @MainActor [weak handler] in
                let a = handler?.admit(h) ?? .refuse(.json(503, ["error": "closed"]))
                self.queue.async {
                    self.busy = false
                    switch a {
                    case .refuse(let r): self.send(r)
                    case .accept(let max, let id):
                        self.agentID = id; self.need = len
                        if len > max { self.send(.json(413, ["error": "bad_request"])) } else { self.step() }
                    }
                }
            }
            return
        }
        guard !busy, buf.count >= need, let head else { return }
        busy = true; responding = true; limit(120)
        let body = Data(buf.prefix(need)), id = agentID; buf = Data()
        Task { @MainActor [weak handler] in
            let g = ClientGone(); self.queue.async { if self.closed { Task { @MainActor in g.fire() } } else { self.gone = g } }
            let r = await handler?.respond(head, body: body, agentID: id, gone: g) ?? .json(503, ["error": "closed"])
            self.queue.async { self.send(r) }
        }
    }
    private var remote: String { if case .hostPort(let h, _) = c.endpoint { return "\(h)".components(separatedBy: "%")[0] }; return "" }
    static func parse(_ d: Data, remote: String) -> HTTPHead? {
        guard let s = String(data: d, encoding: .utf8) else { return nil }
        var lines = s.components(separatedBy: "\r\n")
        let first = lines.removeFirst().split(separator: " ", omittingEmptySubsequences: false)
        guard first.count == 3, first[2].hasPrefix("HTTP/1."), lines.count <= 50 else { return nil }
        var h: [String: String] = [:]
        for l in lines {
            guard let i = l.firstIndex(of: ":"), i != l.startIndex else { return nil }
            let k = l[..<i].lowercased()
            guard !k.contains(where: \.isWhitespace), h[k] == nil else { return nil } // no smuggling through repeats
            h[k] = l[l.index(after: i)...].trimmingCharacters(in: .whitespaces)
        }
        return HTTPHead(method: String(first[0]), path: String(first[1].split(separator: "?", omittingEmptySubsequences: false)[0]), headers: h, remote: remote)
    }
    private func send(_ r: HTTPReply) {
        guard !closed else { return }
        gone = nil; busy = true; responding = true; limit(20)
        var s = "HTTP/1.1 \(r.status) \(HTTPURLResponse.localizedString(forStatusCode: r.status))\r\nContent-Type: \(r.type)\r\nContent-Length: \(r.body.count)\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n"
        for (k, v) in r.extra { s += "\(k): \(v)\r\n" }
        c.send(content: Data((s + "\r\n").utf8) + r.body, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { [weak self] _ in
            self?.queue.asyncAfter(deadline: .now() + 0.5) { self?.close() }
        })
    }
}
