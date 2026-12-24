import SwiftUI

/// Asks the person about one request from an agent. Always on top, over sheets too.
struct PromptHost: View {
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var still
    var body: some View {
        let p = app.broker.prompts.first
        ZStack(alignment: .bottom) {
            if let p {
                Color.black.opacity(0.45).ignoresSafeArea().accessibilityHidden(true)
                PromptCard(p: p, more: app.broker.prompts.count - 1).id(p.id).transition(still ? .opacity : .move(edge: .bottom).combined(with: .opacity))
            }
        }.animation(.snappy(duration: 0.25), value: p?.id)
    }
}
struct PromptCard: View {
    let p: Broker.Prompt, more: Int
    @Environment(AppModel.self) private var app; @Environment(\.pal) private var pal
    @State private var armed = false
    @State private var remember = false
    @State private var problem: String?
    @State private var height: CGFloat = 320
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 10) { AgentTag(name: p.agentName); Text("is asking").foregroundStyle(pal.mute) }.accessibilityElement(children: .combine)
                if let t = p.taskText { Text("For the task: \(t)").font(.subheadline).foregroundStyle(pal.mute).lineLimit(2) }
                Text(title).font(.title2.weight(.bold)).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                if p.type == .fill {
                    VStack(alignment: .leading, spacing: 10) {
                        line(p.kind == .login ? "Login" : "Card", [p.item, p.detail].filter { !$0.isEmpty }.joined(separator: "\n"))
                        Divider()
                        line("Website", p.site)
                    }.padding(14).frame(maxWidth: .infinity, alignment: .leading).background(pal.field, in: .rect(cornerRadius: 14, style: .continuous))
                    if p.newSite { Label("This card has not been used on this site before.", systemImage: "exclamationmark.triangle").font(.subheadline).foregroundStyle(Palette.warn) }
                    Text("Portico fills the page. The agent does not see the \(p.kind == .login ? "password" : "card details").").font(.subheadline).foregroundStyle(pal.mute)
                    if p.canRemember { Toggle("Do not ask again for this card here", isOn: $remember).font(.subheadline) }
                } else { Text("Unlock it to continue. Each agent can still only use what you allowed.").foregroundStyle(pal.mute) }
                if let problem { Text(problem).font(.subheadline).foregroundStyle(Palette.stop) }
                HStack(spacing: 10) {
                    Button { app.broker.decide(p.id, false) } label: { Text("Don't Allow").frame(maxWidth: .infinity) }.buttonStyle(MainButton(quiet: true))
                    Button { yes() } label: { Text(p.type == .unlock ? "Unlock" : "Allow Once").frame(maxWidth: .infinity) }.buttonStyle(MainButton()).disabled(!armed)
                }
                if more > 0 { Text("\(more) more waiting").font(.footnote).foregroundStyle(pal.mute).frame(maxWidth: .infinity) }
            }.padding(20).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize).frame(maxHeight: min(height, 640))
        .background(pal.card, in: .rect(cornerRadius: 28, style: .continuous)).frame(maxWidth: 480).padding(10)
        .accessibilityAddTraits(.isModal)
        .task {
            // A tap meant for the page must not land on Allow.
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            UIAccessibility.post(notification: .announcement, argument: "\(p.agentName) is asking. \(title)")
            try? await Task.sleep(for: .milliseconds(700)); armed = true
        }
    }
    private var title: String { p.type == .unlock ? "The vault is locked" : p.kind == .login ? "Use a saved password?" : "Use a saved card?" }
    private func line(_ k: String, _ v: String) -> some View { VStack(alignment: .leading, spacing: 2) { Text(k).font(.footnote).foregroundStyle(pal.mute); Text(v).font(.body.weight(.medium)).textSelection(.disabled) }.accessibilityElement(children: .combine) }
    private func yes() {
        guard armed else { return }
        if p.type == .unlock { Task { do { try await app.vault.unlock() } catch { problem = error.localizedDescription } } } else { app.broker.decide(p.id, true, remember: remember) }
    }
}
