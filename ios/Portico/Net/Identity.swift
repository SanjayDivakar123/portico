import Foundation
import CryptoKit
import Security

/// The browser's TLS key and self-signed certificate. The key stays in this device's keychain; agents pin its public half.
struct ServerIdentity {
    let identity: SecIdentity, pin: Data
    private static let tag = Data("portico.server.key".utf8), label = "Portico browser"

    static func load() throws -> ServerIdentity {
        if let old = try? find() { return old }
        clear()
        try make()
        return try find()
    }
    private static func clear() {
        SecItemDelete([kSecClass: kSecClassKey, kSecAttrApplicationTag: tag] as CFDictionary)
        SecItemDelete([kSecClass: kSecClassCertificate, kSecAttrLabel: label] as CFDictionary)
    }
    private static func fail(_ what: String, _ s: OSStatus = 0) -> UserError { UserError("The encrypted connection could not be set up (\(what) \(s)).") }

    private static func find() throws -> ServerIdentity {
        var out: CFTypeRef?
        let s = SecItemCopyMatching([kSecClass: kSecClassIdentity, kSecAttrApplicationTag: tag, kSecReturnRef: true, kSecMatchLimit: kSecMatchLimitOne] as CFDictionary, &out)
        guard s == errSecSuccess, let out, CFGetTypeID(out) == SecIdentityGetTypeID() else { throw fail("identity", s) }
        let id = out as! SecIdentity
        var cert: SecCertificate?
        SecIdentityCopyCertificate(id, &cert)
        guard let cert, let k = SecCertificateCopyKey(cert), let pub = SecKeyCopyExternalRepresentation(k, nil) as Data? else { throw fail("certificate") }
        return ServerIdentity(identity: id, pin: Data(SHA256.hash(data: DER.spki(pub))))
    }
    private static func make() throws {
        var err: Unmanaged<CFError>?
        let attrs: [CFString: Any] = [kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits: 256,
            kSecPrivateKeyAttrs: [kSecAttrIsPermanent: true, kSecAttrApplicationTag: tag, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly] as [CFString: Any]]
        guard let key = SecKeyCreateRandomKey(attrs as CFDictionary, &err), let pub = SecKeyCopyPublicKey(key).flatMap({ SecKeyCopyExternalRepresentation($0, nil) as Data? }) else { throw fail("key") }
        let der = try DER.certificate(name: "portico-browser", publicKey: pub) { tbs in
            guard let sig = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, tbs as CFData, &err) as Data? else { throw fail("signature") }
            return sig
        }
        guard let cert = SecCertificateCreateWithData(nil, der as CFData) else { throw fail("certificate") }
        let s = SecItemAdd([kSecClass: kSecClassCertificate, kSecValueRef: cert, kSecAttrLabel: label, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly] as CFDictionary, nil)
        guard s == errSecSuccess || s == errSecDuplicateItem else { throw fail("save", s) }
    }
}

/// Just enough DER to write one self-signed P-256 certificate.
enum DER {
    static func tlv(_ tag: UInt8, _ body: Data) -> Data {
        var len = Data()
        if body.count < 128 { len.append(UInt8(body.count)) } else {
            let b = withUnsafeBytes(of: UInt32(body.count).bigEndian) { Data($0.drop { $0 == 0 }) }
            len.append(0x80 | UInt8(b.count)); len.append(b)
        }
        return Data([tag]) + len + body
    }
    static func seq(_ parts: Data...) -> Data { tlv(0x30, parts.reduce(Data(), +)) }
    static func oid(_ hex: [UInt8]) -> Data { tlv(0x06, Data(hex)) }
    static func spki(_ point: Data) -> Data {
        seq(seq(oid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]), oid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07])), tlv(0x03, Data([0]) + point))
    }
    static func certificate(name: String, publicKey: Data, now: Date = Date(), sign: (Data) throws -> Data) throws -> Data {
        let alg = seq(oid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])) // ecdsa-with-SHA256
        let dn = seq(tlv(0x31, seq(oid([0x55, 0x04, 0x03]), tlv(0x0c, Data(name.utf8)))))
        let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = .gmt; f.dateFormat = "yyyyMMddHHmmss'Z'"
        let time = { (d: Date) in tlv(0x18, Data(f.string(from: d).utf8)) }
        var serial = randomBytes(16); serial[serial.startIndex] = serial[serial.startIndex] & 0x7f | 0x40
        // GeneralizedTime is only strictly allowed from 2050 on, so dates before that use UTCTime.
        let utc = { (d: Date) in tlv(0x17, Data(f.string(from: d).dropFirst(2).utf8)) }
        let end = now.addingTimeInterval(10 * 365 * 86400)
        let tbs = seq(tlv(0xa0, tlv(0x02, Data([2]))), tlv(0x02, serial), alg, dn, seq(utc(now.addingTimeInterval(-86400)), Calendar(identifier: .gregorian).component(.year, from: end) < 2050 ? utc(end) : time(end)), dn, spki(publicKey))
        return seq(tbs, alg, tlv(0x03, Data([0]) + (try sign(tbs))))
    }
}
