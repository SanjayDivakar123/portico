import SwiftUI

struct AgentsView: View {
    @Environment(AppModel.self) private var app; @Environment(\.pal) private var pal
    @State private var pairing = false
    var body: some View {
        let s = app.server
        List {
            Section {
                Toggle("Let paired agents connect", isOn: .init(get: { s.enabled }, set: { s.setEnabled($0) })).accessibilityIdentifier("connect")
                if s.enabled {
                    if s.addresses.isEmpty { Label("Connect to Wi-Fi or Tailscale first.", systemImage: "wifi.slash").foregroundStyle(Palette.warn) }
                    else {
                        Picker("Address", selection: .init(get: { s.address ?? "" }, set: { s.setEnabled(true, address: $0) })) {
                            if let a = s.address, !s.addresses.contains(where: { $0.ip == a }) { Text("\(a) (not here)").tag(a) }
                            ForEach(s.addresses) { Text("\($0.kind.rawValue) \($0.ip)").tag($0.ip) }
                        }.accessibilityIdentifier("address-picker")
                    }
                    status
                }
            } header: { Text("Connection") } footer: {
                Text("Agents work only while Portico is open on the screen. iOS pauses it when you switch apps or lock the \(UIDevice.current.model), and agents reconnect when you come back. The connection is encrypted and works over Tailscale or your own Wi-Fi.")
            }.listRowBackground(pal.card)
            Section {
                ForEach(app.registry.agents) { a in
                    NavigationLink { AgentDetail(id: a.id) } label: {
                        VStack(alignment: .leading, spacing: 3) { Text(a.name).font(.body.weight(.medium)); Group { if a.paused { Text("Stopped").foregroundStyle(Palette.warn) } else { Text("Last seen \(a.lastSeen, format: .relative(presentation: .named))").foregroundStyle(pal.mute) } }.font(.footnote) }.padding(.vertical, 3)
                    }.accessibilityIdentifier("agent-\(a.name)")
                }
                Button("Pair an Agent", systemImage: "plus") { pairing = true }.disabled(!s.ready).accessibilityIdentifier("pair")
            } header: { Text("Agents") } footer: { if !s.ready { Text("Turn on the connection to pair an agent.") } }.listRowBackground(pal.card)
            if !app.working.isEmpty || app.tasks.list.contains(where: { $0.status.open }) { Section { Button("Stop All Agents", role: .destructive) { app.activity.stop(nil) } }.listRowBackground(pal.card) }
            Section { NavigationLink("Vault Activity") { AuditView() } }.listRowBackground(pal.card)
        }
        .panel().navigationTitle("Agents").navigationBarTitleDisplayMode(.inline)
        .navigationDestination(isPresented: $pairing) { PairView() }
    }
    @ViewBuilder private var status: some View {
        switch app.server.state {
        case .on: Label("Ready", systemImage: "checkmark.circle.fill").foregroundStyle(Palette.good)
        case .starting, .off: Label("Starting", systemImage: "clock").foregroundStyle(pal.mute)
        case .unavailable(let a): Text(a.isEmpty ? "No address to use." : "This device does not have the address \(a) right now. Agents paired there reconnect when it does. Choose another address to pair here.").font(.subheadline).foregroundStyle(Palette.warn)
        case .failed(let e): VStack(alignment: .leading, spacing: 8) { Text(e).font(.subheadline).foregroundStyle(Palette.stop); Button("Try Again") { app.server.restart() } }
        }
    }
}

struct PairView: View {
    @Environment(AppModel.self) private var app; @Environment(\.pal) private var pal; @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var pairing: AgentServer.Pairing?
    @State private var copied = false
    @State private var before: Set<String> = []
    @State private var failure: String?
    private var paired: Agent? { app.registry.agents.first { !before.contains($0.id) } }
    var body: some View {
        List {
            if let a = paired, pairing != nil {
                Section { Label("\(a.name) is paired", systemImage: "checkmark.circle.fill").font(.headline).foregroundStyle(Palette.good); Text("It can use tabs it opens itself. Passwords and cards are off until you turn them on.").foregroundStyle(pal.mute) }.listRowBackground(pal.card)
                Section { NavigationLink("Set What It Can Use") { AgentDetail(id: a.id) }; Button("Done") { dismiss() } }.listRowBackground(pal.card)
            } else if let p = pairing {
                Section {
                    Text(p.command).font(.footnote.monospaced()).lineLimit(5).textSelection(.enabled).accessibilityIdentifier("pair-command")
                    Button(copied ? "Copied" : "Copy Command", systemImage: copied ? "checkmark" : "doc.on.doc") {
                        UIPasteboard.general.setItems([["public.utf8-plain-text": p.command]], options: [.expirationDate: p.expires]); copied = true
                    }
                    ShareLink("Send to Your Computer", item: p.command)
                } header: { Text("Run this on the agent's computer") } footer: { Text("It works once, until \(p.expires, format: .dateTime.hour().minute()). Anyone who has it before then could pair, so send it only to yourself. The computer needs Node 18 or newer and must be on the same Tailscale or Wi-Fi.") }.listRowBackground(pal.card)
                Section { HStack(spacing: 12) { ProgressView(); Text("Waiting for the computer. Keep this screen open.") }.foregroundStyle(pal.mute) }.listRowBackground(pal.card)
            } else {
                Section { TextField("Name, for example Claude", text: $name).onSubmit(create).accessibilityIdentifier("agent-name") } footer: { Text(failure ?? "The name shows on its tabs and in every question it asks.").foregroundStyle(failure == nil ? pal.mute : Palette.stop) }.listRowBackground(pal.card)
                Section { Button("Create Pairing Code", action: create).disabled(name.cleanName().isEmpty) }.listRowBackground(pal.card)
            }
        }
        .panel().navigationTitle("Pair an Agent").navigationBarTitleDisplayMode(.inline)
        .onDisappear { if paired == nil { app.registry.cancelCode() } }
    }
    private func create() { before = Set(app.registry.agents.map(\.id)); do { pairing = try app.server.pairing(name: name) } catch { failure = error.localizedDescription } }
}

struct AgentDetail: View {
    let id: String
    @Environment(AppModel.self) private var app; @Environment(\.pal) private var pal; @Environment(\.dismiss) private var dismiss
    @State private var remove = false
    var body: some View {
        List {
            if let a = app.registry.get(id) {
                Section {
                    Picker("Tabs", selection: .init(get: { a.tabs }, set: { v in app.registry.update(id) { $0.tabs = v } })) { Text("Its Own").tag(TabScope.own); Text("All Tabs").tag(TabScope.all) }.pickerStyle(.segmented)
                } header: { Text("Tabs") } footer: { Text(a.tabs == .own ? "Tabs it opens, and a tab you share in a task. They become yours again when the task ends, or after 5 minutes without use." : "Every open tab except private ones, with whatever you are signed in to there.") }.listRowBackground(pal.card)
                level(a, .login, "Passwords", ["It cannot use saved passwords.", "You approve each one. Portico fills it only on the site it was saved for.", "It can fill any saved password on the site it was saved for, without asking."])
                level(a, .card, "Cards", ["It cannot use saved cards.", "You approve each one.", "It can fill saved cards without asking on sites where you used them before. A new site always asks."])
                Section { Stepper("Tasks at once: \(a.limit)", value: .init(get: { a.limit }, set: { v in app.registry.update(id) { $0.parallel = v } }), in: 1...10) } footer: {
                    Text(a.connector == 1 ? "This agent's connector is an older one that works on one task at a time. Pair it again to get the current one." : "Each task gets its own tabs and its own Stop. More tasks wait their turn.")
                }.listRowBackground(pal.card)
                if !app.vault.exists { Section { Button("Set Up the Vault") { Task { await app.attempt { try await app.vault.create() } } } } footer: { Text("Passwords and cards need a vault first.") }.listRowBackground(pal.card) }
                Section {
                    if a.paused { Button("Resume") { app.activity.resume(id) } } else { Button("Stop") { app.activity.stop(id) } }
                    Button("Remove Agent", role: .destructive) { remove = true }
                } footer: { Text("Stop cuts it off until you resume it or send it a task. Remove cancels its access for good. Paired \(a.created, format: .dateTime.day().month().year()), last from \(a.lastAddr).") }.listRowBackground(pal.card)
            }
        }
        .panel().navigationTitle(app.registry.get(id)?.name ?? "").navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Remove this agent? It has to be paired again to come back.", isPresented: $remove, titleVisibility: .visible) { Button("Remove Agent", role: .destructive) { app.registry.revoke(id); dismiss() } }
        .modifier(SheetMessage())
    }
    private func level(_ a: Agent, _ k: ItemKind, _ title: String, _ say: [String]) -> some View {
        let now = app.permission(a, k)
        return Section {
            Picker(title, selection: .init(get: { now }, set: { v in Task { await app.setPermission(a, k, v) } })) { Text("Off").tag(Level.off); Text("Ask Every Time").tag(Level.ask); Text("Allow").tag(Level.allow) }.pickerStyle(.segmented).disabled(!app.vault.exists).accessibilityIdentifier("level-\(k.rawValue)")
        } header: { Text(title) } footer: { Text(say[Level.allCases.firstIndex(of: now)!]) }.listRowBackground(pal.card)
    }
}
/// Errors raised while a sheet is open show on the sheet.
struct SheetMessage: ViewModifier {
    @Environment(AppModel.self) private var app
    func body(content: Content) -> some View { content.alert(app.message ?? "", isPresented: .init(get: { app.message != nil }, set: { if !$0 { app.message = nil } })) { Button("OK") {} } }
}
struct AuditView: View {
    @Environment(AppModel.self) private var app; @Environment(\.pal) private var pal
    var body: some View {
        List {
            if app.audit.rows.isEmpty { Text("When an agent uses or tries to use a saved item, it is listed here. Values are never recorded.").foregroundStyle(pal.mute).listRowBackground(Color.clear) }
            ForEach(app.audit.rows.reversed()) { r in
                VStack(alignment: .leading, spacing: 3) {
                    Text("\(r.agent): \(r.outcome)").font(.body.weight(.medium))
                    Text([r.item, r.site.map(WebOrigin.host), r.kind == "login" ? "Password" : "Card"].compactMap { $0 }.joined(separator: " · ")).font(.subheadline).foregroundStyle(pal.mute)
                    Text(r.t, format: .dateTime.day().month().hour().minute()).font(.footnote).foregroundStyle(pal.mute)
                }.padding(.vertical, 2).listRowBackground(pal.card)
            }
        }.panel().navigationTitle("Vault Activity").navigationBarTitleDisplayMode(.inline)
    }
}
