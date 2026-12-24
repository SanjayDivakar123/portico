import SwiftUI

/// The Mac app's palette: one hue per space, in OKLCH so every hue has the same lightness.
func oklch(_ l: Double, _ c: Double, _ h: Double, _ a: Double = 1) -> UIColor {
    let r = h * .pi / 180, A = c * cos(r), B = c * sin(r)
    let x = pow(l + 0.3963377774 * A + 0.2158037573 * B, 3), y = pow(l - 0.1055613458 * A - 0.0638541728 * B, 3), z = pow(l - 0.0894841775 * A - 1.2914855480 * B, 3)
    let g = { (v: Double) -> CGFloat in let u = min(1, max(0, v)); return u <= 0.0031308 ? 12.92 * u : 1.055 * pow(u, 1 / 2.4) - 0.055 }
    return UIColor(red: g(4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z), green: g(-1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z), blue: g(-0.0041960863 * x - 0.7034186147 * y + 1.7076147010 * z), alpha: a)
}
private func pair(_ light: UIColor, _ dark: UIColor) -> Color { Color(UIColor { $0.userInterfaceStyle == .dark ? dark : light }) }

struct Palette {
    let h: Double, c: Double, a: Double
    init(_ s: SpaceColor) {
        (h, c, a) = switch s { case .green: (155, 0.026, 0.1); case .teal: (200, 0.026, 0.085); case .blue: (250, 0.028, 0.14); case .violet: (300, 0.03, 0.15); case .rose: (12, 0.028, 0.15); case .amber: (75, 0.034, 0.105); case .slate: (260, 0.008, 0.035) }
    }
    var frame: Color { pair(oklch(0.915, c, h), oklch(0.235, c * 0.62, h)) }
    var ink: Color { pair(oklch(0.25, 0.025, h), oklch(0.945, 0.008, h)) }
    var mute: Color { pair(oklch(0.45, 0.035, h), oklch(0.74, 0.02, h)) }
    var card: Color { pair(.white, oklch(0.285, 0.016, h)) }
    var page: Color { pair(.white, oklch(0.185, 0.01, h)) }
    var field: Color { pair(oklch(0.25, 0.04, h, 0.075), UIColor(white: 1, alpha: 0.09)) }
    var line: Color { pair(oklch(0.25, 0.04, h, 0.13), UIColor(white: 1, alpha: 0.12)) }
    var accent: Color { pair(oklch(0.44, a, h), oklch(0.78, a, h)) }
    var onAccent: Color { pair(.white, oklch(0.2, 0.03, h)) }
    /// The agent bar keeps white text in both modes.
    var agent: Color { pair(oklch(0.42, 0.1, 155), oklch(0.42, 0.09, 155)) }
    static let stop = pair(oklch(0.52, 0.2, 25), oklch(0.72, 0.16, 25))
    static let good = pair(oklch(0.48, 0.12, 155), oklch(0.78, 0.13, 155))
    static let warn = pair(oklch(0.5, 0.12, 65), oklch(0.82, 0.12, 80))
}
extension EnvironmentValues { @Entry var pal = Palette(.green) }

struct MainButton: ButtonStyle {
    @Environment(\.pal) private var pal; @Environment(\.isEnabled) private var on
    var quiet = false, danger = false
    func makeBody(configuration c: Configuration) -> some View {
        c.label.font(.body.weight(.semibold)).multilineTextAlignment(.center).padding(.horizontal, 18).padding(.vertical, 12).frame(minHeight: 50)
            .foregroundStyle(danger ? Palette.stop : quiet ? pal.ink : pal.onAccent)
            .background(quiet || danger ? pal.field : pal.accent, in: .rect(cornerRadius: 14, style: .continuous))
            .opacity(on ? c.isPressed ? 0.7 : 1 : 0.45).contentShape(.rect)
    }
}
struct PressStyle: ButtonStyle { func makeBody(configuration c: Configuration) -> some View { c.label.opacity(c.isPressed ? 0.45 : 1).contentShape(.rect) } }

/// Site icon, or the first letter of the site when it has none.
struct SiteIcon: View {
    let image: UIImage?, name: String; var size: CGFloat = 24
    @Environment(\.pal) private var pal
    @ScaledMetric(relativeTo: .body) private var k = 1.0
    var body: some View {
        let s = size * min(k, 1.5)
        Group {
            if let image { Image(uiImage: image).resizable().scaledToFit().background(.white) } else {
                ZStack { pal.field; if let c = name.first(where: { $0.isLetter || $0.isNumber }) { Text(String(c).uppercased()).font(.system(size: s * 0.52, weight: .semibold)).foregroundStyle(pal.mute) } else { Image(systemName: "globe").font(.system(size: s * 0.55)).foregroundStyle(pal.mute) } }
            }
        }.frame(width: s, height: s).clipShape(.rect(cornerRadius: s * 0.24, style: .continuous)).accessibilityHidden(true)
    }
}
struct AgentTag: View {
    let name: String; @Environment(\.pal) private var pal
    var body: some View { Text(name).font(.caption.weight(.semibold)).lineLimit(1).padding(.horizontal, 8).padding(.vertical, 3).foregroundStyle(.white).background(pal.agent, in: .capsule).accessibilityLabel("Used by \(name)") }
}
struct Share: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: items, applicationActivities: nil) }
    func updateUIViewController(_ v: UIActivityViewController, context: Context) {}
}
/// One look for every settings-like list.
struct Panel: ViewModifier {
    @Environment(\.pal) private var pal
    func body(content: Content) -> some View { content.scrollContentBackground(.hidden).background(pal.frame.ignoresSafeArea()).foregroundStyle(pal.ink).tint(pal.accent) }
}
extension View { func panel() -> some View { modifier(Panel()) } }
