import Foundation
import CryptoKit
import LocalAuthentication
import Observation

struct Login: Codable, Identifiable, Equatable { var id: String, title: String, origin: String, username: String, password: String, updated: Date }
struct Card: Codable, Identifiable, Equatable {
    var id: String, label: String, holder: String, number: String, exp: String, cvc: String, origins: [String], updated: Date
    var last4: String { String(number.suffix(4)) }
    var brand: String { Card.brand(number) }
    static func brand(_ n: String) -> String {
        if n.hasPrefix("4") { return "Visa" }
        let two = Int(n.prefix(2)) ?? 0
        if (51...55).contains(two) || (22...27).contains(two) { return "Mastercard" }
        if two == 34 || two == 37 { return "Amex" }
        if n.hasPrefix("6011") || two == 65 || (644...649).contains(Int(n.prefix(3)) ?? 0) { return "Discover" }
        return "Card"
    }
    static func luhn(_ n: String) -> Bool {
        n.reversed().enumerated().reduce(0) { s, p in
            var d = p.element.wholeNumberValue ?? 0
            if p.offset % 2 == 1 { d *= 2; if d > 9 { d -= 9 } }
            return s + d
        } % 10 == 0
    }
}
struct Grant: Codable, Equatable { var passwords = Level.off, cards = Level.off; subscript(k: ItemKind) -> Level { get { k == .login ? passwords : cards } set { if k == .login { passwords = newValue } else { cards = newValue } } } }

/// Holds the key that opens the vault. The real one is the iOS keychain behind Face ID.
@MainActor protocol VaultKeys {
    func create() async throws -> SymmetricKey
    func load() async throws -> SymmetricKey
    func delete()
}

/// Passwords, cards and each agent's permission to use them.
/// A random key encrypts the file (AES-256-GCM). The key is in this device's keychain and iOS only hands it over
/// after Face ID, Touch ID or the device passcode. Permissions live inside the encrypted file, keyed by the hash of the agent's token.
@MainActor @Observable final class Vault {
    private struct Contents: Codable { var logins: [Login] = [], cards: [Card] = [], grants: [String: Grant] = [:], never: [String]? = nil }
    private struct Box: Codable { var v = 1; var body: Data }
    private static let aad = Data("portico-ios-vault-v1".utf8), file = "vault.json"

    private var data: Contents?
    private(set) var exists: Bool
    @ObservationIgnored private var key: SymmetricKey?
    private let disk: Disk
    private let keys: VaultKeys
    @ObservationIgnored var onUnlock: [() -> Void] = []
    var unlocked: Bool { data != nil }

    init(disk: Disk, keys: VaultKeys) { self.disk = disk; self.keys = keys; exists = FileManager.default.fileExists(atPath: disk.url(Self.file).path) }

    func create() async throws {
        guard !exists else { throw UserError("A vault already exists.") }
        key = try await keys.create(); data = Contents()
        do { try save() } catch { lock(); keys.delete(); throw error }
        exists = true; onUnlock.forEach { $0() }
    }
    func unlock() async throws {
        guard !unlocked else { return }
        guard exists else { throw UserError("There is no vault yet.") }
        let k = try await keys.load()
        guard let raw = try? Data(contentsOf: disk.url(Self.file)), let box = try? JSONDecoder().decode(Box.self, from: raw), box.v == 1,
              let sealed = try? AES.GCM.SealedBox(combined: box.body), let plain = try? AES.GCM.open(sealed, using: k, authenticating: Self.aad),
              let c = try? JSONDecoder().decode(Contents.self, from: plain) else { throw UserError("The vault could not be opened on this device.") }
        key = k; data = c
        onUnlock.forEach { $0() }
    }
    func lock() { key = nil; data = nil }
    func erase() { lock(); disk.remove(Self.file); keys.delete(); exists = false }
    private func save() throws {
        guard let key, let data else { throw UserError("The vault is locked.") }
        let sealed = try AES.GCM.seal(JSONEncoder().encode(data), using: key, authenticating: Self.aad)
        try disk.write(Self.file, Box(body: sealed.combined!))
    }
    private func edit(_ f: (inout Contents) -> Void) throws {
        guard var d = data else { throw UserError("The vault is locked.") }
        let old = data; f(&d); data = d
        do { try save() } catch { data = old; throw error }
    }

    // Permissions. Locked means off.
    func grant(_ tokenHash: String) -> Grant { data?.grants[tokenHash] ?? Grant() }
    func setGrant(_ tokenHash: String, _ kind: ItemKind, _ level: Level) throws { try edit { $0.grants[tokenHash, default: Grant()][kind] = level } }
    func dropGrants(keep: Set<String>) { if let g = data?.grants, g.keys.contains(where: { !keep.contains($0) }) { try? edit { $0.grants = $0.grants.filter { keep.contains($0.key) } } } }

    // Items
    var logins: [Login] { (data?.logins ?? []).sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending } }
    var cards: [Card] { data?.cards ?? [] }
    func login(_ id: String) -> Login? { data?.logins.first { $0.id == id } }
    func card(_ id: String) -> Card? { data?.cards.first { $0.id == id } }

    @discardableResult func saveLogin(id: String? = nil, title: String = "", site: String, username: String, password: String) throws -> Login {
        let raw = site.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let origin = WebOrigin.of(raw.contains("://") ? raw : "https://\(raw)"), WebOrigin.isSecure(origin)
        else { throw UserError("Enter the website address, for example https://example.com.") }
        let old = id.flatMap(login)
        let pw = password.isEmpty ? old?.password ?? "" : password
        guard !pw.isEmpty else { throw UserError("Enter a password.") }
        let host = WebOrigin.host(origin)
        let name = title.cleanName(120)
        let item = Login(id: old?.id ?? newID("login_"), title: name.isEmpty ? (host.hasPrefix("www.") ? String(host.dropFirst(4)) : host) : name, origin: origin,
                         username: String(username.trimmingCharacters(in: .whitespaces).prefix(300)), password: String(pw.prefix(2000)), updated: Date())
        try edit { d in if let i = d.logins.firstIndex(where: { $0.id == item.id }) { d.logins[i] = item } else { d.logins.append(item) } }
        return item
    }
    @discardableResult func saveCard(id: String? = nil, label: String = "", holder: String, number: String, exp: String, cvc: String) throws -> Card {
        let old = id.flatMap(card)
        let n = number.isEmpty ? old?.number ?? "" : number.filter { !" -".contains($0) }
        guard (12...19).contains(n.count), n.allSatisfy({ $0.isASCII && $0.isNumber }), Card.luhn(n) else { throw UserError("That card number is not valid.") }
        let digits = exp.filter(\.isNumber)
        guard digits.count == 4 || digits.count == 6, let m = Int(digits.prefix(2)), (1...12).contains(m) else { throw UserError("Enter the expiry as MM/YY.") }
        let code = cvc.isEmpty ? old?.cvc ?? "" : cvc
        guard code.isEmpty || ((3...4).contains(code.count) && code.allSatisfy(\.isNumber)) else { throw UserError("The security code is 3 or 4 digits.") }
        let name = label.cleanName(120)
        let item = Card(id: old?.id ?? newID("card_"), label: name.isEmpty ? "\(Card.brand(n)) \(n.suffix(4))" : name, holder: String(holder.prefix(200)), number: n,
                        exp: "\(digits.prefix(2))/\(digits.suffix(2))", cvc: code, origins: old?.origins ?? [], updated: Date())
        try edit { d in if let i = d.cards.firstIndex(where: { $0.id == item.id }) { d.cards[i] = item } else { d.cards.append(item) } }
        return item
    }
    func setCardSites(_ id: String, _ origins: [String]) throws { try edit { d in if let i = d.cards.firstIndex(where: { $0.id == id }) { d.cards[i].origins = Array(Set(origins.filter { WebOrigin.isSecure($0) })).sorted() } } }
    func remove(_ kind: ItemKind, _ id: String) throws { try edit { d in if kind == .login { d.logins.removeAll { $0.id == id } } else { d.cards.removeAll { $0.id == id } } } }
    func neverOffer(_ origin: String) throws { try edit { $0.never = Array(Set(($0.never ?? []) + [origin])) } }
    func isNever(_ origin: String) -> Bool { data?.never?.contains(origin) ?? false }
}

/// The vault key in the iOS keychain: this device only, readable only after Face ID, Touch ID or the passcode.
@MainActor final class KeychainVaultKeys: VaultKeys {
    private let base: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "portico.vault", kSecAttrAccount: "key", kSecUseDataProtectionKeychain: true]

    private func confirm(_ reason: String) async throws -> LAContext {
        let ctx = LAContext(); var err: NSError?
        ctx.touchIDAuthenticationAllowableReuseDuration = 0
        guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) else { throw UserError("Set a passcode on this device first, in the Settings app. The vault depends on it.") }
        do { guard try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) else { throw UserError("Not unlocked.") } } catch is LAError { throw UserError("Not unlocked.") }
        return ctx
    }
    func create() async throws -> SymmetricKey {
        let ctx = try await confirm("Set up your vault")
        delete()
        let key = SymmetricKey(size: .bits256)
        var q = base
        q[kSecValueData] = key.withUnsafeBytes { Data($0) }
        #if targetEnvironment(simulator)
        q[kSecAttrAccessible] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly // the simulator has no passcode to bind to
        #else
        guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .userPresence, nil) else { throw UserError("The keychain is not available.") }
        q[kSecAttrAccessControl] = ac; q[kSecUseAuthenticationContext] = ctx
        #endif
        let s = SecItemAdd(q as CFDictionary, nil)
        guard s == errSecSuccess else { throw UserError("The vault key could not be saved (\(s)).") }
        _ = ctx
        return key
    }
    func load() async throws -> SymmetricKey {
        let ctx = try await confirm("Unlock your vault")
        var q = base; q[kSecReturnData] = true; q[kSecUseAuthenticationContext] = ctx
        var out: CFTypeRef?
        let s = SecItemCopyMatching(q as CFDictionary, &out)
        if s == errSecItemNotFound { throw UserError("The vault's key is no longer on this device. This happens when the device passcode is turned off or the app moves to a new device. Erase the vault to start again.") }
        guard s == errSecSuccess, let d = out as? Data, d.count == 32 else { throw UserError("Not unlocked.") }
        return SymmetricKey(data: d)
    }
    func delete() { SecItemDelete(base as CFDictionary) }
}
