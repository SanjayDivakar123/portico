import CryptoKit
import XCTest
@testable import Portico

final class Pin: NSObject, URLSessionDelegate, @unchecked Sendable {
    var seen: Data?
    func urlSession(_ s: URLSession, didReceive c: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        guard let t = c.protectionSpace.serverTrust, let cert = (SecTrustCopyCertificateChain(t) as? [SecCertificate])?.first, let k = SecCertificateCopyKey(cert), let p = SecKeyCopyExternalRepresentation(k, nil) as Data? else { return (.cancelAuthenticationChallenge, nil) }
        seen = Data(SHA256.hash(data: DER.spki(p))); return (.useCredential, URLCredential(trust: t))
    }
}

/// The real TLS server, spoken to with URLSession over loopback.
@MainActor final class ServerTests: XCTestCase {
    private let pin = Pin()
    private var w: World!, server: HTTPServer!, handler: AgentServer!, port: UInt16 = 0
    override func setUp() async throws {
        w = World(); handler = AgentServer(registry: w.registry, tools: w.tools, disk: w.disk); port = UInt16.random(in: 21000...29000)
        server = try HTTPServer(address: "127.0.0.1", port: port, identity: ServerIdentity.load().identity, handler: handler)
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            var once = true
            server.start { (e: Error?) in
                guard once else { return }
                once = false
                if let e { c.resume(throwing: e) } else { c.resume() }
            }
        }
    }
    override func tearDown() async throws { server.stop() }
    private func send(_ path: String, _ body: Any? = nil, _ h: [String: String] = [:], method: String = "POST", host: String = "127.0.0.1") async throws -> (Int, [String: Any]) {
        var r = URLRequest(url: URL(string: "https://\(host):\(port)\(path)")!, timeoutInterval: 10); r.httpMethod = method; for (k, v) in h { r.setValue(v, forHTTPHeaderField: k) }
        if let body { r.httpBody = try JSONSerialization.data(withJSONObject: body) }
        let (d, x) = try await URLSession(configuration: .ephemeral, delegate: pin, delegateQueue: nil).data(for: r)
        return ((x as! HTTPURLResponse).statusCode, (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] ?? [:])
    }
    private func rpc(_ token: String, _ m: String, _ p: [String: Any] = [:]) async throws -> (Int, [String: Any]) { try await send("/mcp", ["jsonrpc": "2.0", "id": 1, "method": m, "params": p], ["Authorization": "Bearer \(token)"]) }

    func testPairThenUseThenRemove() async throws {
        let c = try w.registry.createCode(name: "Claude"), (s, r) = try await send("/pair", ["code": c.code]); XCTAssertEqual(s, 200); XCTAssertEqual(pin.seen, try ServerIdentity.load().pin)
        let token = r["token"] as! String; let (i, init_) = try await rpc(token, "initialize", ["protocolVersion": "2025-03-26"]); XCTAssertEqual(i, 200); XCTAssertEqual((init_["result"] as! [String: Any])["protocolVersion"] as? String, "2025-03-26")
        let (_, l) = try await rpc(token, "tools/list"); XCTAssertGreaterThan(((l["result"] as! [String: Any])["tools"] as! [Any]).count, 15)
        let (_, t) = try await rpc(token, "tools/call", ["name": "list_tabs"]); XCTAssertNil((t["result"] as! [String: Any])["isError"])
        let (n, _) = try await send("/mcp", ["jsonrpc": "2.0", "method": "notifications/initialized"], ["Authorization": "Bearer \(token)"]); XCTAssertEqual(n, 202)
        w.registry.revoke(r["id"] as! String); let (gone, _) = try await rpc(token, "tools/list"); XCTAssertEqual(gone, 401)
    }
    func testRefusals() async throws {
        let (_, token) = try w.agent(), a = ["Authorization": "Bearer \(token)"]
        for (path, h, want, method, host) in [("/mcp", [:], 401, "POST", "127.0.0.1"), ("/mcp", ["Authorization": "Bearer ptk_no"], 401, "POST", "127.0.0.1"), ("/mcp", a.merging(["Origin": "https://evil.com"]) { $1 }, 403, "POST", "127.0.0.1"), ("/mcp", a.merging(["Referer": "https://evil.com"]) { $1 }, 403, "POST", "127.0.0.1"), ("/mcp", a.merging(["Sec-Fetch-Site": "same-origin"]) { $1 }, 403, "POST", "127.0.0.1"),
            ("/mcp", a, 421, "POST", "localhost"), ("/x", a, 404, "POST", "127.0.0.1"), ("/mcp", a, 405, "DELETE", "127.0.0.1"), ("/connector", [:], 401, "GET", "127.0.0.1"), ("/connector", ["X-Pair-Code": "WRONG"], 403, "GET", "127.0.0.1"), ("/pair", [:], 403, "POST", "127.0.0.1")] as [(String, [String: String], Int, String, String)] {
            let (s, _) = try await send(path, method == "POST" ? ["jsonrpc": "2.0", "id": 1, "method": "ping"] : nil, h, method: method, host: host); XCTAssertEqual(s, want, "\(method) \(path) \(h.keys) \(host)")
        }
    }
    func testPairGuessLimit() async throws { var last = 0; for _ in 0..<32 { last = try await send("/pair", ["code": "NOPE"]).0 }; XCTAssertEqual(last, 429) }
    func testOversizedBody() async throws { let (_, token) = try w.agent(); let r = try? await send("/mcp", ["x": String(repeating: "a", count: 1_200_000)], ["Authorization": "Bearer \(token)"]); XCTAssertTrue(r == nil || r!.0 == 413) }
    func testOffUntilTurnedOnAndClosedInTheBackground() async throws {
        let d = tempDisk(), s = AgentServer(registry: w.registry, tools: w.tools, disk: d); s.setForeground(true); XCTAssertEqual(s.state, .off); XCTAssertThrowsError(try s.pairing(name: "x"))
        s.setEnabled(true, address: "203.0.113.9"); XCTAssertNotEqual(s.address, "203.0.113.9", "an address this device does not have is not used"); s.setForeground(false); XCTAssertEqual(s.state, .off)
    }
    func testHTTPParsing() {
        XCTAssertNil(HTTPServerParse("POST /mcp HTTP/1.1\r\nHost: a\r\nHost: b")); XCTAssertNil(HTTPServerParse("nonsense")); XCTAssertNil(HTTPServerParse("GET / HTTP/1.1\r\nbad header: x"))
        XCTAssertEqual(HTTPServerParse("GET /mcp?x=1 HTTP/1.1\r\nHost: a:1")?.path, "/mcp")
    }
    func testAddressKinds() { XCTAssertEqual(NetAddress.kind(ip: "100.101.1.2", interface: "utun3"), .tailscale); XCTAssertEqual(NetAddress.kind(ip: "192.168.1.4", interface: "en0"), .wifi); for (i, n) in [("10.9.8.7", "utun2"), ("8.8.8.8", "en0"), ("10.1.1.1", "pdp_ip0"), ("0.0.0.0", "en0")] { XCTAssertNil(NetAddress.kind(ip: i, interface: n)) } }
}
