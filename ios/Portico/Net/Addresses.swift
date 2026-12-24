import Foundation

struct NetAddress: Identifiable, Hashable {
    enum Kind: String { case tailscale = "Tailscale", wifi = "Wi-Fi", test = "This Mac only (simulator)" }
    let ip: String, kind: Kind
    var id: String { ip }

    /// Addresses another computer could reach this device on. Cellular is left out on purpose.
    static func current() -> [NetAddress] {
        var out: [NetAddress] = [], list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0 else { return [] }
        defer { freeifaddrs(list) }
        for p in sequence(first: list, next: { $0?.pointee.ifa_next }).compactMap({ $0 }) {
            guard let sa = p.pointee.ifa_addr, sa.pointee.sa_family == UInt8(AF_INET), p.pointee.ifa_flags & UInt32(IFF_UP) != 0 else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            guard getnameinfo(sa, socklen_t(sa.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
            let ip = String(cString: host), name = String(cString: p.pointee.ifa_name)
            if let k = kind(ip: ip, interface: name), !out.contains(where: { $0.ip == ip }) { out.append(NetAddress(ip: ip, kind: k)) }
        }
        return out.sorted { $0.kind == .tailscale && $1.kind != .tailscale }
    }
    static func kind(ip: String, interface: String) -> Kind? {
        let p = ip.split(separator: ".").compactMap { Int($0) }
        guard p.count == 4 else { return nil }
        #if targetEnvironment(simulator)
        if ip == "127.0.0.1" { return .test }
        #endif
        if interface.hasPrefix("utun"), p[0] == 100, (64...127).contains(p[1]) { return .tailscale }
        if interface.hasPrefix("en"), p[0] == 10 || (p[0] == 172 && (16...31).contains(p[1])) || (p[0] == 192 && p[1] == 168) { return .wifi }
        return nil
    }
}
