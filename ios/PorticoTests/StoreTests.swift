import WebKit
import XCTest
@testable import Portico

/// Spaces with separate logins must not share cookies with any other space.
@MainActor final class StoreTests: XCTestCase {
    private func cookie(_ v: String) -> HTTPCookie { HTTPCookie(properties: [.domain: "portico.test", .path: "/", .name: "who", .value: v, .expires: Date().addingTimeInterval(900)])! }
    private func names(_ s: WKWebsiteDataStore) async -> [String] { await s.httpCookieStore.allCookies().filter { $0.domain == "portico.test" }.map(\.value) }
    func testWebKitKeepsStoresApart() async throws {
        let id = UUID(), a = WKWebsiteDataStore(forIdentifier: id), b = WKWebsiteDataStore.default(), c = WKWebsiteDataStore(forIdentifier: UUID())
        await a.httpCookieStore.setCookie(cookie("a"))
        let x = await names(a), y = await names(b), z = await names(c)
        XCTAssertEqual(x, ["a"]); XCTAssertEqual(y, []); XCTAssertEqual(z, [])
    }
    func testTabsUseTheirSpacesStore() throws {
        let b = Browser(disk: tempDisk()), home = b.spaceID
        b.addSpace(name: "Work", color: .blue, separate: true); let work = b.spaceID
        func store(_ space: String) -> WKWebsiteDataStore { let t = b.create(URL(string: "about:blank"), space: space); b.wake(t); return t.web!.configuration.websiteDataStore }
        XCTAssertEqual(store(work).identifier, b.spaces[1].dataID); XCTAssertNil(store(home).identifier); XCTAssertTrue(store(home) === WKWebsiteDataStore.default())
        let p = b.create(URL(string: "about:blank"), isPrivate: true); b.wake(p); XCTAssertFalse(p.web!.configuration.websiteDataStore.isPersistent)
    }
}
