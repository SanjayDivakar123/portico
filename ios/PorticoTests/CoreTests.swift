import XCTest
@testable import Portico

@MainActor final class PairingTests: XCTestCase {
    func testCodeWorksOnceAndTokenIsNotStored() throws {
        let w = World(), c = try w.registry.createCode(name: "Claude")
        let r = try w.registry.redeem("\(c.code.prefix(5).lowercased())-\(c.code.suffix(5))", addr: "a")
        XCTAssertThrowsError(try w.registry.redeem(c.code, addr: "a"))
        XCTAssertEqual(w.registry.authenticate(r.token, addr: "a")?.id, r.agent.id)
        let raw = try String(contentsOf: w.disk.url("agents.json"), encoding: .utf8)
        XCTAssertFalse(raw.contains(r.token)); XCTAssertFalse(raw.contains(r.token.dropFirst(4)))
        XCTAssertEqual(AgentRegistry(disk: w.disk).authenticate(r.token, addr: "a")?.name, "Claude")
    }
    func testCodeExpires() throws {
        var t = Date(); let r = AgentRegistry(disk: tempDisk(), now: { t }); let c = try r.createCode(name: "A")
        t += 301; XCTAssertThrowsError(try r.redeem(c.code, addr: "")); XCTAssertNil(r.pendingName)
    }
    func testFiveWrongGuessesDestroyTheCode() throws {
        let r = AgentRegistry(disk: tempDisk()); let c = try r.createCode(name: "A")
        for _ in 0..<5 { XCTAssertThrowsError(try r.checkCode("AAAAAAAAAA")) }
        XCTAssertThrowsError(try r.redeem(c.code, addr: ""))
    }
    func testNewCodeReplacesTheOldOne() throws {
        let r = AgentRegistry(disk: tempDisk()); let a = try r.createCode(name: "A"), b = try r.createCode(name: "B")
        XCTAssertThrowsError(try r.redeem(a.code, addr: "")); XCTAssertEqual(try r.redeem(b.code, addr: "").agent.name, "B")
    }
    func testRemovedAgentIsRefusedAndOthersAreNot() async throws {
        let w = World(), (a, ta) = try w.agent("A"), (_, tb) = try w.agent("B")
        w.registry.revoke(a.id)
        XCTAssertNil(w.registry.authenticate(ta, addr: "")); XCTAssertNotNil(w.registry.authenticate(tb, addr: ""))
        let r = await w.call(a, "list_tabs"); XCTAssertFalse(r.ok); XCTAssertTrue(r.text.hasPrefix("revoked"))
    }
    func testNamesCannotHideText() { XCTAssertEqual("Cla\u{202E}ude\u{200B}\n".cleanName(), "Claude") }
    func testBadTokens() throws { let w = World(); _ = try w.agent(); for t in ["", "ptk_", "ptk_x", String(repeating: "a", count: 500)] { XCTAssertNil(w.registry.authenticate(t, addr: "")) } }
}

@MainActor final class OriginTests: XCTestCase {
    func testOrigins() {
        XCTAssertEqual(WebOrigin.of("https://Example.com:443/a?b"), "https://example.com")
        XCTAssertEqual(WebOrigin.of("http://example.com:8080"), "http://example.com:8080")
        XCTAssertEqual(WebOrigin.of("https://user:pw@evil.com/"), "https://evil.com")
        XCTAssertEqual(WebOrigin.of("https://example.com@evil.com/"), "https://evil.com")
        for bad in ["javascript:alert(1)", "file:///etc", "about:blank", "data:text/html,x", "example.com", "portico://x", ""] { XCTAssertNil(WebOrigin.of(bad), bad) }
        XCTAssertTrue(WebOrigin.isSecure("https://a.com")); XCTAssertFalse(WebOrigin.isSecure("http://a.com")); XCTAssertFalse(WebOrigin.isSecure("null")); XCTAssertFalse(WebOrigin.isSecure(nil))
    }
    func testTypedAddresses() {
        XCTAssertEqual(addressFrom("example.com")?.absoluteString, "https://example.com"); XCTAssertEqual(addressFrom("localhost:3000/x")?.absoluteString, "http://localhost:3000/x")
        XCTAssertEqual(addressFrom("HTTPS://a.com")?.host(), "a.com")
        for s in ["cats", "what is 2.5", "3.14", "a@b.com", "javascript:alert(1)", "hello.", "file:///x"] { XCTAssertNil(addressFrom(s), s) }
    }
}

@MainActor final class VaultTests: XCTestCase {
    func testEncryptedOnDiskAndReopens() async throws {
        let w = World(); try await w.vault.create()
        try w.vault.saveLogin(site: "example.com", username: "ann", password: "hunter2hunter2"); try w.vault.saveCard(holder: "Ann", number: "4242 4242 4242 4242", exp: "12/30", cvc: "123")
        let raw = try String(contentsOf: w.disk.url("vault.json"), encoding: .utf8)
        for s in ["hunter2", "example.com", "ann", "4242"] { XCTAssertFalse(raw.contains(s)) }
        w.vault.lock(); XCTAssertTrue(w.vault.logins.isEmpty); XCTAssertThrowsError(try w.vault.saveLogin(site: "a.com", username: "", password: "x"))
        let again = Vault(disk: w.disk, keys: w.keys); try await again.unlock()
        XCTAssertEqual(again.logins.first?.password, "hunter2hunter2"); XCTAssertEqual(again.cards.first?.last4, "4242")
    }
    func testWrongKeyRefusedAndTamperingFound() async throws {
        let w = World(); try await w.vault.create(); w.vault.lock()
        w.keys.refuse = true; await no { try await w.vault.unlock() }; w.keys.refuse = false
        let good = w.keys.key; _ = try await w.keys.create(); await no { try await w.vault.unlock() }; w.keys.key = good
        var s = try String(contentsOf: w.disk.url("vault.json"), encoding: .utf8); let i = s.index(s.startIndex, offsetBy: s.count / 2); s.replaceSubrange(i...i, with: s[i] == "A" ? "B" : "A")
        try s.write(to: w.disk.url("vault.json"), atomically: true, encoding: .utf8); await no { try await w.vault.unlock() }
    }
    func testRules() async throws {
        let w = World(); try await w.vault.create()
        for bad in ["http://example.com", "ftp://x.com", ""] { XCTAssertThrowsError(try w.vault.saveLogin(site: bad, username: "", password: "x"), bad) }
        for (n, e, c) in [("4242424242424241", "12/30", ""), ("4242424242424242", "13/30", ""), ("4242424242424242", "12/30", "12")] { XCTAssertThrowsError(try w.vault.saveCard(holder: "", number: n, exp: e, cvc: c)) }
        XCTAssertEqual(try w.vault.saveCard(holder: "", number: "378282246310005", exp: "012031", cvc: "1234").exp, "01/31")
    }
    func testGrantsStartOffAndLockedMeansOff() async throws {
        let w = World(), (a, _) = try w.agent(); try await w.vault.create()
        XCTAssertEqual(w.vault.grant(a.tokenHash), Grant()); try w.grant(a, .login, .allow); XCTAssertEqual(w.broker.level(a, .login), .allow)
        w.vault.lock(); XCTAssertEqual(w.broker.level(a, .login), .off)
    }
    private func no(_ f: () async throws -> Void) async { do { try await f(); XCTFail("should be refused") } catch {} }
}

@MainActor final class PermissionTests: XCTestCase {
    private func setup(_ l: Level, _ k: ItemKind = .login) async throws -> (World, Agent, String) {
        let w = World(), (a, _) = try w.agent(); try await w.vault.create()
        let id = k == .login ? try w.vault.saveLogin(site: "https://shop.com", username: "ann", password: "correct horse").id : try w.vault.saveCard(holder: "Ann", number: "4242424242424242", exp: "12/30", cvc: "123").id
        if l != .off { try w.grant(a, k, l) }
        w.pages.add("t", "https://shop.com", owner: a.id); return (w, a, id)
    }
    private func args(_ id: String, _ k: String = "login") -> [String: Any] { ["kind": k, "item_id": id, "tab_id": "t"] }

    func testOff() async throws {
        let (w, a, id) = try await setup(.off)
        let f = await w.call(a, "fill_saved_item", args(id)), l = await w.call(a, "list_saved_items", ["kind": "login"])
        XCTAssertTrue(f.text.hasPrefix("not_allowed")); XCTAssertTrue(l.text.hasPrefix("not_allowed")); XCTAssertTrue(w.pages.filled.isEmpty); XCTAssertTrue(w.broker.prompts.isEmpty)
    }
    func testAllowFillsWithoutReturningTheValue() async throws {
        let (w, a, id) = try await setup(.allow); let r = await w.call(a, "fill_saved_item", args(id))
        XCTAssertTrue(r.ok, r.text); XCTAssertEqual(w.pages.filled.first?.2["password"], "correct horse"); XCTAssertFalse(r.text.contains("correct"))
        w.pages.text = "echo correct horse and correct%20horse and Y29ycmVjdCBob3JzZQ"; let p = await w.call(a, "read_page", ["tab_id": "t"])
        XCTAssertFalse(p.text.contains("horse")); XCTAssertFalse(p.text.contains("Y29ycm")); XCTAssertTrue(p.text.contains("[hidden secret]"))
    }
    func testNoToolReturnsValues() throws { let w = World(); XCTAssertFalse(w.tools.has("reveal_saved_item")); XCTAssertFalse(w.tools.listing.contains { ($0["name"] as! String).contains("reveal") }) }
    func testAskYesWorksOnce() async throws {
        let (w, a, id) = try await setup(.ask); async let r = w.call(a, "fill_saved_item", args(id))
        let p = try await w.prompt(); XCTAssertEqual(p.site, "https://shop.com"); w.broker.decide(p.id, true); let x = await r; XCTAssertTrue(x.ok, x.text)
        async let again = w.call(a, "fill_saved_item", args(id)); let q = try await w.prompt(); XCTAssertNotEqual(p.id, q.id); w.broker.decide(q.id, false); _ = await again; XCTAssertEqual(w.pages.filled.count, 1)
    }
    func testAskNoThenCooldown() async throws {
        let (w, a, id) = try await setup(.ask); async let r = w.call(a, "fill_saved_item", args(id))
        w.broker.decide(try await w.prompt().id, false); let x = await r; XCTAssertTrue(x.text.hasPrefix("denied")); XCTAssertTrue(w.pages.filled.isEmpty)
        let y = await w.call(a, "fill_saved_item", args(id)); XCTAssertTrue(y.text.hasPrefix("denied")); XCTAssertTrue(w.broker.prompts.isEmpty)
    }
    func testExactOriginOnly() async throws {
        let (w, a, id) = try await setup(.allow)
        for o in ["https://www.shop.com", "https://shop.com.evil.com", "https://shop.com:8443", "http://shop.com", "https://sh0p.com", "null"] {
            w.pages.pageOrigin["t"] = o; let r = await w.call(a, "fill_saved_item", args(id)); XCTAssertFalse(r.ok, o); XCTAssertTrue(w.pages.filled.isEmpty, o)
        }
    }
    func testPageChangesWhileAsking() async throws {
        let (w, a, id) = try await setup(.ask); async let r = w.call(a, "fill_saved_item", args(id)); let p = try await w.prompt()
        w.pages.pageOrigin["t"] = "https://evil.com"; w.broker.decide(p.id, true); let x = await r; XCTAssertTrue(x.text.hasPrefix("wrong_site")); XCTAssertTrue(w.pages.filled.isEmpty)
    }
    func testPermissionTakenAwayWhileAsking() async throws {
        let (w, a, id) = try await setup(.ask); async let r = w.call(a, "fill_saved_item", args(id)); let p = try await w.prompt()
        try w.grant(a, .login, .off); w.broker.decide(p.id, true); let x = await r; XCTAssertTrue(x.text.hasPrefix("not_allowed")); XCTAssertTrue(w.pages.filled.isEmpty)
    }
    func testRemovedWhileAsking() async throws {
        let (w, a, id) = try await setup(.ask); async let r = w.call(a, "fill_saved_item", args(id)); let p = try await w.prompt()
        w.registry.revoke(a.id); w.broker.decide(p.id, true); let x = await r; XCTAssertFalse(x.ok); XCTAssertTrue(w.pages.filled.isEmpty)
    }
    func testNewSiteAlwaysAsksForCards() async throws {
        let (w, a, id) = try await setup(.allow, .card); async let r = w.call(a, "fill_saved_item", args(id, "card")); let p = try await w.prompt()
        XCTAssertTrue(p.newSite); w.broker.decide(p.id, true, remember: true); let x = await r; XCTAssertTrue(x.ok, x.text)
        let y = await w.call(a, "fill_saved_item", args(id, "card")); XCTAssertTrue(y.ok); XCTAssertTrue(w.broker.prompts.isEmpty)
    }
    func testAskListsOnlyThisSite() async throws {
        let (w, a, _) = try await setup(.ask); try w.vault.saveLogin(site: "https://bank.com", username: "ann", password: "x")
        let all = await w.call(a, "list_saved_items", ["kind": "login"]); XCTAssertFalse(all.text.contains("bank.com"))
        let here = await w.call(a, "list_saved_items", ["kind": "login", "tab_id": "t"]); XCTAssertTrue(here.text.contains("shop.com")); XCTAssertFalse(here.text.contains("bank.com")); XCTAssertFalse(here.text.contains("correct horse"))
    }
    func testLockedVaultAsksOnlyForAgentsWithAccess() async throws {
        let (w, a, id) = try await setup(.allow), (other, _) = try w.agent("Other"); w.vault.lock()
        w.pages.add("o", "https://shop.com", owner: other.id); let n = await w.call(other, "fill_saved_item", ["kind": "login", "item_id": id, "tab_id": "o"]); XCTAssertTrue(n.text.hasPrefix("not_allowed")); XCTAssertTrue(w.broker.prompts.isEmpty)
        async let r = w.call(a, "fill_saved_item", args(id)); let p = try await w.prompt(); XCTAssertEqual(p.type, .unlock); try await w.vault.unlock(); let x = await r; XCTAssertTrue(x.ok, x.text)
    }
    func testForgedHintGivesNothing() async throws {
        let (w, a, id) = try await setup(.off); w.registry.update(a.id) { $0.hint.passwords = .allow; $0.tokenHash = "x"; $0.id = "y" }
        XCTAssertEqual(w.registry.get(a.id)?.tokenHash, a.tokenHash); let r = await w.call(a, "fill_saved_item", args(id)); XCTAssertTrue(r.text.hasPrefix("not_allowed"))
    }
    func testAuditHasNoValues() async throws {
        let (w, a, id) = try await setup(.allow); _ = await w.call(a, "fill_saved_item", args(id)); XCTAssertFalse(w.audit.rows.isEmpty)
        XCTAssertFalse(try String(contentsOf: w.disk.url("vault-activity.json"), encoding: .utf8).contains("correct horse"))
    }
}

@MainActor final class ToolTests: XCTestCase {
    func testTabIsolation() async throws {
        let w = World(), (a, _) = try w.agent("A"), (b, _) = try w.agent("B")
        w.pages.add("mine", "https://a.com"); w.pages.add("theirs", "https://a.com", owner: b.id); w.pages.add("secret", "https://a.com", isPrivate: true); w.pages.add("own", "https://a.com", owner: a.id)
        let l = await w.call(a, "list_tabs"); XCTAssertTrue(l.text.contains("own")); for t in ["mine", "theirs", "secret"] { XCTAssertFalse(l.text.contains("\"\(t)\"")); let r = await w.call(a, "read_page", ["tab_id": t]); XCTAssertTrue(r.text.hasPrefix("no_tab")) }
        w.registry.update(a.id) { $0.tabs = .all }
        let m = await w.call(a, "read_page", ["tab_id": "mine"]); XCTAssertTrue(m.ok); let p = await w.call(a, "read_page", ["tab_id": "secret"]); XCTAssertTrue(p.text.hasPrefix("no_tab"), "private tabs stay private")
    }
    func testSharedTabOnlyDuringTheTask() async throws {
        let w = World(), (a, _) = try w.agent(); w.pages.add("t", "https://a.com"); let t = try w.tasks.create(agent: a, text: "look", tab: .init(id: "t", title: "", url: ""))
        var r = await w.call(a, "read_page", ["tab_id": "t"]); XCTAssertFalse(r.ok)
        _ = await w.call(a, "wait_for_task", ["seconds": 0]); r = await w.call(a, "read_page", ["tab_id": "t"]); XCTAssertTrue(r.ok)
        _ = await w.call(a, "finish_task", ["task_id": t.id, "result": "ok"]); r = await w.call(a, "read_page", ["tab_id": "t"]); XCTAssertFalse(r.ok)
    }
    func testOnlyWebAddresses() async throws {
        let w = World(), (a, _) = try w.agent()
        for u in ["file:///etc/passwd", "javascript:alert(1)", "portico://x", "tel:1", "about:blank", "data:text/html,x"] { let r = await w.call(a, "open_tab", ["url": u]); XCTAssertTrue(r.text.hasPrefix("bad_url"), u) }
    }
    func testBadInput() async throws {
        let w = World(), (a, _) = try w.agent()
        for (t, p) in [("click", ["tab_id": "x"]), ("scroll", ["tab_id": "x", "direction": "sideways"]), ("wait_for_task", ["seconds": 900]), ("open_tab", ["url": 5]), ("finish_task", ["task_id": "x", "result": "y", "success": 1])] as [(String, [String: Any])] { let r = await w.call(a, t, p); XCTAssertTrue(r.text.hasPrefix("bad_input"), "\(t) \(r.text)") }
    }
    func testStopEndsARunningCallAtOnce() async throws {
        let w = World(), (a, _) = try w.agent(); w.pages.add("t", "https://a.com", owner: a.id); w.pages.slow = true; let t = try w.tasks.create(agent: a, text: "x"); _ = await w.call(a, "wait_for_task", ["seconds": 0])
        async let r = w.call(a, "read_page", ["tab_id": "t"]); try await Task.sleep(for: .milliseconds(100)); let start = Date(); w.activity.stop(a.id); let x = await r
        XCTAssertTrue(x.text.hasPrefix("stopped")); XCTAssertLessThan(Date().timeIntervalSince(start), 1); XCTAssertEqual(w.tasks.get(t.id)?.status, .stopped)
        let y = await w.call(a, "list_tabs"); XCTAssertTrue(y.text.hasPrefix("stopped")); w.activity.resume(a.id); let z = await w.call(a, "list_tabs"); XCTAssertTrue(z.ok)
    }
    func testClientHangsUp() async throws {
        let w = World(), (a, _) = try w.agent(); w.pages.add("t", "https://a.com", owner: a.id); w.pages.slow = true; let g = ClientGone()
        async let r = w.tools.call("read_page", ["tab_id": "t"], agent: a, gone: g); try await Task.sleep(for: .milliseconds(100)); g.fire(); let x = await r; XCTAssertNotNil(x["isError"]); XCTAssertFalse(w.activity.pending(a.id))
    }
}

@MainActor final class TaskTests: XCTestCase {
    final class T: Leasable { var owner: String?, forTasks: [String] = [], task: String?; init(_ o: String?) { owner = o } }
    func testAgentsSeeOnlyTheirTasks() async throws {
        let w = World(), (a, _) = try w.agent("A"), (b, _) = try w.agent("B"); let t = try w.tasks.create(agent: a, text: "x")
        let n = await w.call(b, "wait_for_task", ["seconds": 0]); XCTAssertTrue(n.text.contains("none")); let r = await w.call(b, "finish_task", ["task_id": t.id, "result": "hijack"]); XCTAssertTrue(r.text.hasPrefix("not_found"))
    }
    func testSeveralAtOnce() async throws {
        let w = World(), (a, _) = try w.agent(); for i in 0..<3 { try w.tasks.create(agent: a, text: "t\(i)") }
        for _ in 0..<3 { _ = try await w.tasks.next(a.id, wait: 0) }; XCTAssertEqual(w.tasks.running(a.id).count, 3)
        let mid = w.tasks.list[1].id; w.tasks.stop { $0.id == mid }; XCTAssertEqual(w.tasks.running(a.id).count, 2)
        try w.tasks.finish(a.id, mid, ok: true, result: "late"); XCTAssertEqual(w.tasks.get(mid)?.status, .stopped); XCTAssertNil(w.tasks.get(mid)?.result)
    }
    func testTagClearsWhenTheTaskEnds() async throws {
        let w = World(), (a, _) = try w.agent(); var tabs: [T] = []; let l = Leases(tabs: { tabs }, tasks: w.tasks, activity: w.activity, broker: w.broker, registry: w.registry)
        let t1 = try w.tasks.create(agent: a, text: "1"); _ = try await w.tasks.next(a.id, wait: 0); let x = T(a.id); tabs.append(x); l.stamp(x)
        let t2 = try w.tasks.create(agent: a, text: "2"); _ = try await w.tasks.next(a.id, wait: 0); let y = T(a.id); tabs.append(y); l.stamp(y); y.forTasks = [t2.id]
        try w.tasks.finish(a.id, t1.id, ok: true, result: ""); XCTAssertNil(x.owner); XCTAssertEqual(y.owner, a.id); w.tasks.stop { $0.id == t2.id }; XCTAssertNil(y.owner)
    }
    func testTagClearsAfterFiveIdleMinutes() async throws {
        let w = World(), (a, _) = try w.agent(); let x = T(a.id); var now = Date(); let l = Leases(tabs: { [x] }, tasks: w.tasks, activity: w.activity, broker: w.broker, registry: w.registry, now: { now })
        now += 200; l.sweep(); XCTAssertNotNil(x.owner); let op = try w.activity.begin(a, "x", tab: nil); now += 400; l.sweep(); XCTAssertNotNil(x.owner, "a call is running"); w.activity.end(op); now += 301; l.sweep(); XCTAssertNil(x.owner)
    }
    func testRemovedAgentLosesTabs() throws { let w = World(), (a, _) = try w.agent(); let x = T(a.id); let l = Leases(tabs: { [x] }, tasks: w.tasks, activity: w.activity, broker: w.broker, registry: w.registry); w.registry.revoke(a.id); XCTAssertNil(x.owner); _ = l }
    func testTaskLostWhileTheAppWasClosed() async throws {
        let w = World(), (a, _) = try w.agent(); let back = Date(); let t = try w.tasks.create(agent: a, text: "x"); _ = try await w.tasks.next(a.id, wait: 0)
        w.tasks.endLost(since: back, quiet: 0.2) { _ in nil }; XCTAssertEqual(w.tasks.get(t.id)?.status, .running)
        try await Task.sleep(for: .milliseconds(300)); _ = try await w.tasks.next(a.id, wait: 0); w.tasks.endLost(since: back, quiet: 0.2) { _ in nil }; XCTAssertEqual(w.tasks.get(t.id)?.status, .failed)
    }
    private func via(_ t: String) -> Via { Via(taskID: t, version: 2) }
    private func call(_ w: World, _ a: Agent, _ n: String, _ p: [String: Any] = [:], _ v: Via) async -> String { let r = await w.tools.call(n, p, agent: a, via: v); return ((r["content"] as! [[String: Any]])[0]["text"] as? String) ?? "" }
    func testLimitThenQueueDrains() async throws {
        let w = World(), (a, _) = try w.agent(); w.registry.update(a.id) { $0.parallel = 2 }; for i in 0..<3 { try w.tasks.create(agent: a, text: "t\(i)") }
        let l = Via(taskID: nil, listener: "listener-1", version: 2); let one = await call(w, a, "wait_for_task", ["seconds": 0], l); XCTAssertTrue(one.contains("separate")); _ = await call(w, a, "wait_for_task", ["seconds": 0], l)
        let full = await call(w, a, "wait_for_task", ["seconds": 0], l); XCTAssertTrue(full.contains("none")); w.tasks.stop { $0.text == "t0" }; let next = await call(w, a, "wait_for_task", ["seconds": 0], l); XCTAssertTrue(next.contains("t2")); XCTAssertEqual(w.tasks.running(a.id).map(\.text), ["t1", "t2"])
    }
    func testTasksOfOneAgentAreKeptApart() async throws {
        let w = World(), (a, _) = try w.agent(), (b, _) = try w.agent("B"); w.registry.update(a.id) { $0.tabs = .all }
        let x = try w.tasks.create(agent: a, text: "x"), y = try w.tasks.create(agent: a, text: "y"), z = try w.tasks.create(agent: b, text: "z"); for _ in 0..<2 { _ = try await w.tasks.next(a.id, wait: 0, listener: "listener-1", limit: { 3 }) }; _ = try await w.tasks.next(b.id, wait: 0)
        w.pages.list = [TabInfo(id: "tx", title: "", url: "https://a.com", space: "", onScreen: false, pinned: false, owner: a.id, isPrivate: false, task: x.id), TabInfo(id: "free", title: "", url: "https://a.com", space: "", onScreen: false, pinned: false, owner: nil, isPrivate: false)]
        let own = await call(w, a, "read_page", ["tab_id": "tx"], via(x.id)); XCTAssertTrue(own.hasPrefix("Title")); let other = await call(w, a, "read_page", ["tab_id": "tx"], via(y.id)); XCTAssertTrue(other.hasPrefix("no_tab")); let none = await call(w, a, "close_tab", ["tab_id": "tx"], Via()); XCTAssertTrue(none.hasPrefix("no_tab"))
        let first = await call(w, a, "click", ["tab_id": "free", "ref": "e1"], via(x.id)); XCTAssertEqual(first, "ok"); let second = await call(w, a, "click", ["tab_id": "free", "ref": "e1"], via(y.id)); XCTAssertTrue(second.hasPrefix("tab_busy"))
        for bad in [z.id, "none"] { let r = await call(w, a, "list_tabs", [:], via(bad)); XCTAssertTrue(r.hasPrefix("stopped"), "a task of another agent gives nothing") }; let fin = await call(w, a, "finish_task", ["task_id": y.id, "result": "r"], via(x.id)); XCTAssertTrue(fin.hasPrefix("not_found"))
        w.tasks.stop { $0.id == x.id }; let late = await call(w, a, "click", ["tab_id": "free", "ref": "e1"], via(x.id)); XCTAssertTrue(late.hasPrefix("stopped")); let now = await call(w, a, "click", ["tab_id": "free", "ref": "e1"], via(y.id)); XCTAssertEqual(now, "ok")
    }
    func testStoppingOneTaskLeavesTheOtherRunning() async throws {
        let w = World(), (a, _) = try w.agent(); let x = try w.tasks.create(agent: a, text: "x"), y = try w.tasks.create(agent: a, text: "y"); for _ in 0..<2 { _ = try await w.tasks.next(a.id, wait: 0, listener: "listener-1", limit: { 3 }) }
        let tx = T(a.id), ty = T(a.id); tx.task = x.id; ty.task = y.id; let l = Leases(tabs: { [tx, ty] }, tasks: w.tasks, activity: w.activity, broker: w.broker, registry: w.registry); l.stamp(tx); l.stamp(ty)
        w.pages.slow = true; w.pages.list = [TabInfo(id: "tx", title: "", url: "https://a.com", space: "", onScreen: false, pinned: false, owner: a.id, isPrivate: false, task: x.id)]
        async let r = call(w, a, "read_page", ["tab_id": "tx"], via(x.id)); try await Task.sleep(for: .milliseconds(100)); w.tasks.stop { $0.id == x.id }; w.activity.stopTask(x.id); let s = await r
        XCTAssertTrue(s.hasPrefix("stopped")); XCTAssertNil(tx.owner); XCTAssertEqual(ty.owner, a.id); XCTAssertEqual(w.tasks.get(y.id)?.status, .running); XCTAssertEqual(w.registry.get(a.id)?.paused, false)
    }
}
