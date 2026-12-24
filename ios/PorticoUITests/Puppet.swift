import XCTest

/// Carries out real taps for the end-to-end script (e2e/run.mjs), which runs on the Mac next to the real connector.
/// The app itself has no test hooks: everything goes through the screen, as a person would.
final class Puppet: XCTestCase {
    private let base = ProcessInfo.processInfo.environment["PUPPET"] ?? ""
    @MainActor func testPuppet() throws {
        try XCTSkipIf(base.isEmpty, "Only runs from e2e/run.mjs")
        continueAfterFailure = true
        let app = XCUIApplication(); var reply: [String: Any] = ["ready": true]
        while let c = next(reply) {
            let op = c["op"] as? String ?? "", id = c["id"] as? String ?? "", type = c["type"] as? String ?? "any", wait = c["wait"] as? Double ?? 10
            let kind: XCUIElement.ElementType = ["button": .button, "text": .staticText, "field": .textField, "secure": .secureTextField, "switch": .switch, "nav": .navigationBar, "web": .webView, "link": .link, "area": .textView][type] ?? .any
            var root: XCUIElementQuery = (c["springboard"] as? Bool == true ? XCUIApplication(bundleIdentifier: "com.apple.springboard") : app).descendants(matching: kind)
            root = c["contains"] as? Bool == true ? root.matching(NSPredicate(format: "label CONTAINS[c] %@ OR identifier CONTAINS[c] %@ OR value CONTAINS[c] %@", id, id, id)) : root.matching(NSPredicate(format: "label == %@ OR identifier == %@ OR placeholderValue == %@", id, id, id))
            let e = c["last"] as? Bool == true ? root.allElementsBoundByIndex.last ?? root.firstMatch : root.element(boundBy: c["index"] as? Int ?? 0)
            reply = ["ok": true]
            switch op {
            case "launch": app.launchArguments = c["args"] as? [String] ?? []; app.launch()
            case "activate": app.activate()
            case "terminate": app.terminate()
            case "home": XCUIDevice.shared.press(.home)
            case "tap": if e.waitForExistence(timeout: wait) {
                for _ in 0..<5 where !e.isHittable && e.frame.midY > app.frame.height * 0.75 { app.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.6)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.35))) }
                for _ in 0..<5 where !e.isHittable && e.frame.midY < 40 { app.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.35)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.6))) }
                if e.isHittable { e.tap() } else { e.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.5)).tap() } } else { reply = ["ok": false, "error": "not found: \(id)"] }
            case "flip": // the switch itself, not its label. Reports the value before and after.
                if e.waitForExistence(timeout: wait) { let was = "\(e.value ?? "")"; e.coordinate(withNormalizedOffset: .init(dx: 0.93, dy: 0.5)).tap(); reply = ["ok": "\(e.value ?? "")" != was, "error": "did not flip"] } else { reply = ["ok": false, "error": "not found: \(id)"] }
            case "hold": if e.waitForExistence(timeout: wait) { e.press(forDuration: 1) } else { reply = ["ok": false, "error": "not found: \(id)"] }
            case "at": app.coordinate(withNormalizedOffset: .init(dx: c["x"] as! Double, dy: c["y"] as! Double)).tap()
            case "swipe": let f = c["from"] as! [Double], t = c["to"] as! [Double]; app.coordinate(withNormalizedOffset: .init(dx: f[0], dy: f[1])).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: .init(dx: t[0], dy: t[1])))
            case "type": app.typeText(c["text"] as? String ?? "")
            case "exists": reply = ["ok": e.waitForExistence(timeout: wait), "enabled": e.exists && e.isEnabled]
            case "gone": reply = ["ok": e.waitForNonExistence(timeout: wait)]
            case "label": reply = e.waitForExistence(timeout: wait) ? ["ok": true, "label": e.label, "value": "\(e.value ?? "")"] : ["ok": false, "error": "not found: \(id)"]
            case "tree": reply = ["ok": true, "tree": app.debugDescription]
            case "audit": var out: [String] = []; try? app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion, .dynamicType, .textClipped, .contrast]) { i in out.append("\(i.compactDescription) | \(i.element?.label ?? "")"); return true }; reply = ["ok": true, "issues": out]
            case "quit": return
            default: reply = ["ok": false, "error": "unknown \(op)"]
            }
        }
    }
    private func next(_ reply: [String: Any]) -> [String: Any]? {
        var r = URLRequest(url: URL(string: base)!, timeoutInterval: 900); r.httpMethod = "POST"; r.httpBody = try? JSONSerialization.data(withJSONObject: reply)
        let s = DispatchSemaphore(value: 0); var out: [String: Any]?
        URLSession.shared.dataTask(with: r) { d, _, _ in out = d.flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] }; s.signal() }.resume()
        while s.wait(timeout: .now()) == .timedOut { RunLoop.current.run(until: Date().addingTimeInterval(0.02)) }
        return out
    }
}
