import SwiftUI
import WebKit

struct StageView: UIViewRepresentable { let stage: Stage; func makeUIView(context: Context) -> Stage { stage }; func updateUIView(_ v: Stage, context: Context) {} }

struct RootView: View {
    @Environment(AppModel.self) private var app
    @Environment(Browser.self) private var b
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.verticalSizeClass) private var height
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var sidebar = true
    private var pal: Palette { Palette(b.privateMode ? .slate : b.space.color) }

    var body: some View {
        @Bindable var app = app
        ZStack {
            pal.frame.ignoresSafeArea()
            HStack(spacing: 0) {
                if width == .regular, sidebar { TabsPanel(sidebar: true).frame(width: 300).transition(.move(edge: .leading)) }
                VStack(spacing: 0) {
                    page
                    if !app.editing { notices; BottomBar(oneRow: height == .compact || width == .regular, sidebar: width == .regular ? $sidebar : nil) }
                }
            }.ignoresSafeArea(.keyboard)
            if app.editing { AddressEntry().transition(.opacity) }
            if b.privateMode, phase != .active { pal.frame.ignoresSafeArea().overlay { Image(systemName: "eyeglasses").font(.largeTitle).foregroundStyle(pal.mute) } } // keeps private pages out of the app switcher
        }
        .overlay { if app.sheet == nil { PromptHost() } }
        .foregroundStyle(pal.ink).tint(pal.accent).environment(\.pal, pal)
        .animation(still ? nil : .snappy(duration: 0.22), value: app.editing).animation(still ? nil : .snappy(duration: 0.22), value: sidebar).animation(still ? nil : .snappy(duration: 0.22), value: b.barsHidden)
        .sheet(item: $app.sheet) { s in SheetContent(sheet: s).environment(app).environment(b).environment(\.pal, pal).tint(pal.accent).overlay { PromptHost() }.environment(\.pal, pal) }
        .modifier(Dialogs())
    }
    private var page: some View {
        ZStack {
            pal.page
            StageView(stage: b.stage).opacity(b.current?.failure == nil && b.current?.url != nil ? 1 : 0).accessibilityHidden(b.current?.url == nil)
            if let t = b.current { if let f = t.failure { FailureView(tab: t, text: f) } else if t.url == nil { StartView() } }
        }
        .clipShape(.rect(cornerRadius: width == .regular ? 14 : 18, style: .continuous))
        .padding(width == .regular ? 8 : 0).padding(.bottom, width == .regular ? -4 : 0)
    }
    @ViewBuilder private var notices: some View {
        // Up to two bars. More would cover the page, so they become one.
        if app.working.count > 2 { ManyBar(all: app.working) } else { ForEach(app.working) { AgentBar(now: $0) } }
        if let o = app.offer { OfferBar(offer: o) }
    }
}

struct SheetContent: View {
    let sheet: Sheet
    @Environment(Browser.self) private var b
    @Environment(\.pal) private var pal
    var body: some View {
        switch sheet {
        case .tabs: TabsPanel(sidebar: false).foregroundStyle(pal.ink).presentationDragIndicator(.visible)
        case .tasks: TasksView()
        case .agents: NavigationStack { AgentsView().modifier(DoneButton()) }
        case .vault: NavigationStack { VaultView().modifier(DoneButton()) }
        case .history: NavigationStack { HistoryView().modifier(DoneButton()) }
        case .downloads: NavigationStack { DownloadsView().modifier(DoneButton()) }
        case .settings: NavigationStack { SettingsView().modifier(DoneButton()) }
        case .share: Share(items: [b.current?.url ?? URL(string: "https://example.com")!]).presentationDetents([.medium, .large]).ignoresSafeArea()
        }
    }
}
struct DoneButton: ViewModifier {
    @Environment(AppModel.self) private var app
    func body(content: Content) -> some View { content.toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { app.sheet = nil } } } }
}

/// Shows while an agent works: who, what, and Stop. It cannot be hidden.
struct AgentBar: View {
    let now: Activity.Now
    @Environment(AppModel.self) private var app; @Environment(Browser.self) private var b; @Environment(\.pal) private var pal
    var body: some View {
        let t = b.tab(now.tabID)
        HStack(spacing: 10) {
            Circle().fill(.white).frame(width: 8, height: 8).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(now.name).font(.subheadline.weight(.semibold)).lineLimit(1)
                Text([now.label, t?.name].compactMap { $0 }.joined(separator: " · ")).font(.footnote).lineLimit(1).opacity(0.9)
            }.frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine)
            if let t, t !== b.current { Button("Watch") { b.activate(t) }.buttonStyle(Chip(fill: .white.opacity(0.2), ink: .white)) }
            Button("Stop") { if let t = now.taskID { app.stopTask(t) } else { app.activity.stop(now.agentID) } }.buttonStyle(Chip(fill: .white, ink: Color(oklch(0.5, 0.2, 25)))).accessibilityLabel("Stop \(now.name)")
        }
        .foregroundStyle(.white).padding(.leading, 14).padding(.trailing, 7).padding(.vertical, 6)
        .background(pal.agent, in: .rect(cornerRadius: 16, style: .continuous)).padding(.horizontal, 10).padding(.top, 8)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
    struct Chip: ButtonStyle { let fill: Color, ink: Color; func makeBody(configuration c: Configuration) -> some View { c.label.font(.subheadline.weight(.semibold)).padding(.horizontal, 14).frame(minHeight: 44).foregroundStyle(ink).background(fill, in: .rect(cornerRadius: 11, style: .continuous)).opacity(c.isPressed ? 0.7 : 1) } }
}
struct ManyBar: View {
    let all: [Activity.Now]
    @Environment(AppModel.self) private var app; @Environment(\.pal) private var pal
    var body: some View {
        HStack(spacing: 10) {
            Circle().fill(.white).frame(width: 8, height: 8).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(Set(all.map(\.name)).sorted().formatted()).font(.subheadline.weight(.semibold)).lineLimit(1)
                Text("Working in \(all.count) places").font(.footnote).lineLimit(1).opacity(0.9)
            }.frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine)
            Button("Show") { app.sheet = .tasks }.buttonStyle(AgentBar.Chip(fill: .white.opacity(0.2), ink: .white))
            Button("Stop All") { app.activity.stop(nil) }.buttonStyle(AgentBar.Chip(fill: .white, ink: Color(oklch(0.5, 0.2, 25))))
        }
        .foregroundStyle(.white).padding(.leading, 14).padding(.trailing, 7).padding(.vertical, 6)
        .background(pal.agent, in: .rect(cornerRadius: 16, style: .continuous)).padding(.horizontal, 10).padding(.top, 8).dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
}
struct OfferBar: View {
    let offer: LoginOffer
    @Environment(AppModel.self) private var app; @Environment(Browser.self) private var b; @Environment(\.pal) private var pal
    var body: some View {
        let known = app.vault.unlocked && app.vault.logins.contains { $0.origin == offer.origin && $0.username == offer.username }
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(known ? "Update the saved password?" : "Save this password?").font(.headline)
                Text([WebOrigin.host(offer.origin), offer.username].filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(pal.mute).lineLimit(2)
            }
            HStack(spacing: 8) {
                Button("Not Now") { b.loginOffer = nil }.buttonStyle(MainButton(quiet: true))
                Button { Task { await app.saveOffer(offer) } } label: { Text(known ? "Update" : "Save").frame(maxWidth: .infinity) }.buttonStyle(MainButton())
                Menu { Button("Never for This Site") { Task { await app.neverOffer(offer) } } } label: { Image(systemName: "ellipsis").frame(width: 44, height: 50) }.accessibilityLabel("More choices")
            }
        }.padding(14).background(pal.card, in: .rect(cornerRadius: 18, style: .continuous)).padding(.horizontal, 10).padding(.top, 8).dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
}

struct FailureView: View {
    let tab: Tab, text: String
    @Environment(Browser.self) private var b; @Environment(\.pal) private var pal
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("This page did not open").font(.title2.weight(.semibold))
                Text(text).foregroundStyle(pal.mute)
                Text(tab.url?.absoluteString ?? "").font(.footnote).foregroundStyle(pal.mute).lineLimit(3)
                Button("Try Again") { b.reload(tab) }.buttonStyle(MainButton()).padding(.top, 8)
            }.frame(maxWidth: 480, alignment: .leading).padding(28).padding(.top, 60).frame(maxWidth: .infinity)
        }
    }
}

struct StartView: View {
    @Environment(AppModel.self) private var app; @Environment(Browser.self) private var b; @Environment(\.pal) private var pal
    var body: some View {
        let agents = app.registry.agents
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                Text(b.privateMode ? "Private" : b.space.name).font(.largeTitle.weight(.bold)).padding(.top, 28)
                if b.privateMode { Text("Pages here are not kept in history. Cookies are deleted when you close the last private tab. Agents cannot see private tabs.").foregroundStyle(pal.mute) }
                if !b.pinned.isEmpty { PinGrid(tabs: b.pinned) { b.activate($0) } }
                if !b.privateMode, !b.history.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Recent").font(.headline).padding(.bottom, 4)
                        ForEach(b.history.prefix(5)) { v in
                            Button { if let u = URL(string: v.url) { b.go(u) } } label: { VisitRow(v: v) }.buttonStyle(PressStyle())
                        }
                    }
                }
                if !b.privateMode {
                    Button { app.sheet = agents.isEmpty ? .agents : .tasks } label: {
                        HStack(spacing: 14) {
                            Image(systemName: agents.isEmpty ? "link" : "checklist").font(.title3).frame(width: 28).foregroundStyle(pal.accent)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(agents.isEmpty ? "Pair an agent" : "Give an agent a task").font(.body.weight(.semibold))
                                Text(agents.isEmpty ? "Let an AI agent on your computer use this browser, with limits you set." : agents.map(\.name).formatted()).font(.subheadline).foregroundStyle(pal.mute).multilineTextAlignment(.leading)
                            }
                            Spacer(minLength: 0)
                        }.padding(16).background(pal.field, in: .rect(cornerRadius: 16, style: .continuous))
                    }.buttonStyle(PressStyle())
                }
            }.frame(maxWidth: 560).padding(.horizontal, 22).padding(.bottom, 24).frame(maxWidth: .infinity)
        }.scrollBounceBehavior(.basedOnSize)
    }
}
struct VisitRow: View {
    let v: Visit; @Environment(Browser.self) private var b; @Environment(\.pal) private var pal
    var body: some View {
        let host = URL(string: v.url)?.host() ?? ""
        HStack(spacing: 12) {
            SiteIcon(image: b.cachedIcon(host), name: host.replacingOccurrences(of: "www.", with: ""), size: 28)
            VStack(alignment: .leading, spacing: 1) { Text(v.title).lineLimit(1); Text(host).font(.footnote).foregroundStyle(pal.mute).lineLimit(1) }
            Spacer(minLength: 0)
        }.frame(minHeight: 50)
    }
}
struct PinGrid: View {
    let tabs: [Tab], open: (Tab) -> Void
    @Environment(Browser.self) private var b; @Environment(\.pal) private var pal; @Environment(\.dynamicTypeSize) private var type
    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: type.isAccessibilitySize ? 130 : 76), spacing: 10)], spacing: 10) {
            ForEach(tabs) { t in
                Button { open(t) } label: {
                    VStack(spacing: 7) { SiteIcon(image: t.icon, name: t.host, size: 30); Text(t.name).font(.caption).lineLimit(1) }
                        .padding(.horizontal, 6).frame(maxWidth: .infinity, minHeight: 76)
                        .background(t === b.current ? pal.card : pal.field, in: .rect(cornerRadius: 16, style: .continuous))
                }.buttonStyle(PressStyle()).accessibilityLabel("\(t.name), pinned").contextMenu { TabMenu(t: t) }
            }
        }
    }
}

/// Questions from web pages, plain messages, and the picker for filling.
struct Dialogs: ViewModifier {
    @Environment(AppModel.self) private var app; @Environment(Browser.self) private var b
    @State private var text = ""
    func body(content: Content) -> some View {
        @Bindable var app = app
        content
            .alert(b.dialog.map { "\($0.site) says" } ?? "", isPresented: .init(get: { b.dialog != nil }, set: { if !$0 { finish(nil) } }), presenting: b.dialog) { d in
                switch d.kind {
                case .alert: Button("OK") { finish("") }
                case .confirm: Button("Cancel", role: .cancel) { finish(nil) }; Button("OK") { finish("") }
                case .prompt: TextField("", text: $text); Button("Cancel", role: .cancel) { finish(nil) }; Button("OK") { finish(text) }
                case .open: Button("Cancel", role: .cancel) { finish(nil) }; Button("Open") { finish("") }
                }
            } message: { Text($0.message) }
            .onChange(of: b.dialog?.id) { if case .prompt(let d)? = b.dialog?.kind { text = d } }
            .alert(app.message ?? "", isPresented: .init(get: { app.message != nil && app.sheet == nil }, set: { if !$0 { app.message = nil } })) { Button("OK") {} }
            .confirmationDialog(app.picking == .card ? "Fill a Card" : "Fill a Password", isPresented: .init(get: { app.picking != nil }, set: { if !$0 { app.picking = nil } }), titleVisibility: .visible, presenting: app.picking) { k in
                let origin = WebOrigin.of(b.current?.url)
                if k == .login { ForEach(app.vault.logins.filter { $0.origin == origin }) { l in Button(l.username.isEmpty ? l.title : l.username) { Task { await app.fill(.login, l.id) } } } }
                else { ForEach(app.vault.cards) { c in Button("\(c.label) (\(c.last4))") { Task { await app.fill(.card, c.id) } } } }
                Button("Open Vault") { app.sheet = .vault }
            } message: { k in
                let origin = WebOrigin.of(b.current?.url) ?? ""
                Text(k == .card ? "Fills the card fields on \(WebOrigin.host(origin))." : app.vault.logins.contains { $0.origin == origin } ? "Saved for \(WebOrigin.host(origin))" : "Nothing is saved for \(WebOrigin.host(origin)).")
            }
    }
    private func finish(_ s: String?) { let d = b.dialog; b.dialog = nil; d?.answer(s) }
}
