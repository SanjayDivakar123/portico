import SwiftUI

struct BottomBar: View {
    let oneRow: Bool; let sidebar: Binding<Bool>?
    @Environment(AppModel.self) private var app; @Environment(Browser.self) private var b; @Environment(\.pal) private var pal
    @State private var drag: CGFloat = 0
    var body: some View {
        let t = b.current
        Group {
            if b.barsHidden, sidebar == nil {
                Button { b.barsHidden = false } label: { Text(t?.host ?? "").font(.footnote.weight(.medium)).foregroundStyle(pal.mute).frame(maxWidth: .infinity).padding(.vertical, 7) }.accessibilityLabel("\(t?.host ?? ""). Show the toolbar")
            } else if oneRow {
                HStack(spacing: 2) {
                    if let sidebar { icon("sidebar.leading", sidebar.wrappedValue ? "Hide the sidebar" : "Show the sidebar") { sidebar.wrappedValue.toggle() } }
                    backForward(t); pill(t); tasks; menu(t); if sidebar == nil { tabs }
                }.padding(.horizontal, 10).padding(.vertical, 6)
            } else {
                VStack(spacing: 2) {
                    pill(t).padding(.horizontal, 12)
                    HStack(spacing: 0) { backForward(t); tasks.frame(maxWidth: .infinity); menu(t).frame(maxWidth: .infinity); tabs.frame(maxWidth: .infinity) }.padding(.horizontal, 6)
                }.padding(.top, 10)
            }
        }.dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
    private func icon(_ name: String, _ label: String, _ on: Bool = true, _ f: @escaping () -> Void) -> some View {
        Button(action: f) { Image(systemName: name).font(.system(size: 20, weight: .medium)).frame(width: 48, height: 48) }
            .buttonStyle(PressStyle()).disabled(!on).opacity(on ? 1 : 0.3).accessibilityLabel(label).accessibilityShowsLargeContentViewer { Label(label, systemImage: name) }
    }
    @ViewBuilder private func backForward(_ t: Tab?) -> some View {
        icon("chevron.backward", "Back", t?.canBack ?? false) { t?.web?.goBack() }.frame(maxWidth: oneRow ? nil : .infinity)
        icon("chevron.forward", "Forward", t?.canForward ?? false) { t?.web?.goForward() }.frame(maxWidth: oneRow ? nil : .infinity)
    }
    private func pill(_ t: Tab?) -> some View {
        HStack(spacing: 0) {
            Button { app.editing = true } label: {
                HStack(spacing: 8) {
                    if let o = app.registry.get(t?.owner) { AgentTag(name: o.name) }
                    else if t?.url != nil, t?.secure == false, t?.loading == false, t?.failure == nil { Image(systemName: "lock.open").font(.footnote).foregroundStyle(Palette.warn) }
                    Text(t?.url == nil ? "Search or enter address" : t?.host.isEmpty == false ? t!.host : t?.name ?? "").font(.body.weight(t?.url == nil ? .regular : .medium)).foregroundStyle(t?.url == nil ? pal.mute : pal.ink).lineLimit(1).truncationMode(.head)
                }.frame(maxWidth: .infinity, minHeight: 48).padding(.leading, t?.url == nil ? 16 : 48).padding(.trailing, t?.url == nil ? 16 : 0)
            }.buttonStyle(PressStyle())
                .accessibilityLabel(t?.url == nil ? "Search or enter address" : "Address: \(t!.host)\(t!.secure || t!.loading ? "" : ", not secure")").accessibilityIdentifier("address")
                .accessibilityHint("Opens the address field")
            if let t, t.url != nil {
                Button { if t.loading { t.web?.stopLoading() } else { b.reload(t) } } label: { Image(systemName: t.loading ? "xmark" : "arrow.clockwise").font(.system(size: 16, weight: .medium)).foregroundStyle(pal.mute).frame(width: 48, height: 48) }
                    .buttonStyle(PressStyle()).accessibilityLabel(t.loading ? "Stop loading" : "Reload")
            }
        }
        .background(alignment: .bottomLeading) { if let t, t.loading { GeometryReader { g in Rectangle().fill(pal.accent).frame(width: g.size.width * max(0.08, t.progress), height: 2.5).frame(maxHeight: .infinity, alignment: .bottom) } } }
        .background(pal.card).clipShape(.rect(cornerRadius: 16, style: .continuous)).offset(x: drag)
        .simultaneousGesture(DragGesture(minimumDistance: 18).onChanged { v in if abs(v.translation.width) > abs(v.translation.height) { drag = v.translation.width * 0.4 } }.onEnded { v in
            withAnimation(.snappy(duration: 0.2)) { drag = 0 }
            if v.translation.height < -40, abs(v.translation.height) > abs(v.translation.width), sidebar == nil { app.sheet = .tabs } else if abs(v.translation.width) > 70 { b.step(v.translation.width < 0 ? 1 : -1) }
        })
        .accessibilityAction(named: "Next Tab") { b.step(1) }.accessibilityAction(named: "Previous Tab") { b.step(-1) }
    }
    private var tasks: some View {
        let n = app.tasks.list.count { $0.status.open }
        return icon("checklist", n == 0 ? "Tasks" : "Tasks, \(n) in progress") { app.sheet = .tasks }.overlay(alignment: .topTrailing) { if n > 0 { Text("\(n)").font(.caption2.weight(.bold)).foregroundStyle(pal.onAccent).padding(.horizontal, 5).frame(minWidth: 17, minHeight: 17).background(pal.accent, in: .capsule).offset(x: -4, y: 5).accessibilityHidden(true) } }
    }
    private var tabs: some View {
        Button { app.sheet = .tabs } label: {
            Text(b.visible.count > 99 ? "99" : "\(b.visible.count)").font(.system(size: 13, weight: .bold)).frame(width: 25, height: 25).overlay { RoundedRectangle(cornerRadius: 7.5, style: .continuous).strokeBorder(lineWidth: 2) }.frame(width: 48, height: 48)
        }.buttonStyle(PressStyle()).accessibilityLabel("Tabs, \(b.visible.count) open").accessibilityIdentifier("tabs")
    }
    private func menu(_ t: Tab?) -> some View {
        Menu {
            Section {
                Button("Settings", systemImage: "gearshape") { app.sheet = .settings }
                Button("Downloads", systemImage: "arrow.down.circle") { app.sheet = .downloads }
                Button("History", systemImage: "clock") { app.sheet = .history }
                Button("Vault", systemImage: "key") { app.sheet = .vault }
                Button("Agents", systemImage: "person.badge.key") { app.sheet = .agents }
            }
            if let t, t.url != nil {
                Section {
                    Button(t.desktop ? "Mobile Website" : "Desktop Website", systemImage: t.desktop ? "iphone" : "desktopcomputer") { t.desktop.toggle(); b.reload(t) }
                    Button("Fill a Card", systemImage: "creditcard") { Task { await app.pick(.card) } }
                    Button("Fill a Password", systemImage: "key.horizontal") { Task { await app.pick(.login) } }
                }
                ControlGroup {
                    if !t.isPrivate { Button(t.pinned ? "Unpin" : "Pin", systemImage: t.pinned ? "pin.slash" : "pin") { b.pin(t, !t.pinned) } }
                    Button("Find", systemImage: "magnifyingglass") { t.web?.findInteraction?.presentFindNavigator(showingReplace: false) }
                    Button("Share", systemImage: "square.and.arrow.up") { app.sheet = .share }
                }
            }
            ControlGroup {
                Button("New Private Tab", systemImage: "eyeglasses") { b.activate(b.create(nil, isPrivate: true)); app.editing = true }
                Button("New Tab", systemImage: "plus") { b.open(nil); app.editing = true }
            }
        } label: { Image(systemName: "ellipsis").font(.system(size: 20, weight: .medium)).frame(width: 48, height: 48).contentShape(.rect) }
            .menuOrder(.fixed).accessibilityLabel("Menu")
    }
}

/// Typing an address. The field sits right above the keyboard, with suggestions above it, nearest first.
struct AddressEntry: View {
    @Environment(AppModel.self) private var app; @Environment(Browser.self) private var b; @Environment(\.pal) private var pal
    @State private var text = ""; @FocusState private var on: Bool
    private struct Hit: Identifiable { let id: String, title: String, sub: String, icon: UIImage?, symbol: String?, go: () -> Void }
    private var hits: [Hit] {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        var out: [Hit] = []
        if !q.isEmpty {
            if let u = addressFrom(text) { out.append(Hit(id: "url", title: text, sub: "Open", icon: nil, symbol: "arrow.right", go: { b.go(u) })) }
            else { out.append(Hit(id: "search", title: text, sub: "Search \(b.search.rawValue)", icon: nil, symbol: "magnifyingglass", go: { b.submit(text) })) }
        }
        let match = { (s: String, u: String) in q.isEmpty || s.lowercased().contains(q) || u.lowercased().contains(q) }
        for t in b.visible.reversed() where t.url != nil && t !== b.current && match(t.name, t.url!.absoluteString) && out.count < 4 { out.append(Hit(id: t.id, title: t.name, sub: "Switch to tab", icon: t.icon, symbol: nil, go: { b.activate(t) })) }
        if !b.privateMode || !q.isEmpty { for v in b.history where match(v.title, v.url) && out.count < 8 { out.append(Hit(id: v.url, title: v.title, sub: URL(string: v.url)?.host() ?? "", icon: b.cachedIcon(URL(string: v.url)?.host() ?? ""), symbol: nil, go: { if let u = URL(string: v.url) { b.go(u) } })) } }
        return out
    }
    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(hits.reversed()) { h in
                        Button { finish(); h.go() } label: {
                            HStack(spacing: 12) {
                                if let s = h.symbol { Image(systemName: s).font(.body.weight(.medium)).frame(width: 28).foregroundStyle(pal.accent).accessibilityHidden(true) } else { SiteIcon(image: h.icon, name: h.title, size: 28) }
                                VStack(alignment: .leading, spacing: 1) { Text(h.title).lineLimit(1); Text(h.sub).font(.footnote).foregroundStyle(pal.mute).lineLimit(1) }
                                Spacer(minLength: 0)
                            }.padding(.horizontal, 20).frame(minHeight: 56)
                        }.buttonStyle(PressStyle())
                    }
                }.frame(maxWidth: 640).frame(maxWidth: .infinity)
            }.defaultScrollAnchor(.bottom).scrollDismissesKeyboard(.never).contentShape(.rect).onTapGesture { finish() }
            HStack(spacing: 6) {
                TextField("Search or enter address", text: $text).focused($on).font(.body).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.webSearch).submitLabel(.go)
                    .onSubmit { let s = text; finish(); if !s.trimmingCharacters(in: .whitespaces).isEmpty { b.submit(s) } }
                    .padding(.leading, 16).frame(minHeight: 50).accessibilityIdentifier("address-field")
                if !text.isEmpty { Button { text = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(pal.mute).frame(width: 44, height: 48) }.accessibilityLabel("Clear") }
            }.background(pal.card, in: .rect(cornerRadius: 16, style: .continuous))
                .overlay(alignment: .trailing) { EmptyView() }
                .padding(.horizontal, 12).padding(.vertical, 8).frame(maxWidth: 664)
        }
        .background(pal.frame.ignoresSafeArea())
        .overlay(alignment: .topTrailing) { Button("Cancel") { finish() }.font(.body.weight(.medium)).padding(.horizontal, 20).frame(minHeight: 48) }
        .onAppear {
            text = b.current?.url?.absoluteString ?? ""; on = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { UIApplication.shared.sendAction(#selector(UIResponder.selectAll(_:)), to: nil, from: nil, for: nil) }
        }
        .accessibilityAction(.escape) { finish() }
    }
    private func finish() { on = false; app.editing = false }
}
