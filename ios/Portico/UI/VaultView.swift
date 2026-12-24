import SwiftUI

struct VaultView: View {
    @Environment(AppModel.self) private var app; @Environment(\.pal) private var pal
    @State private var erase = false
    @State private var q = ""
    var body: some View {
        let v = app.vault
        Group {
            if !v.exists {
                intro("Keep passwords and cards here", "They are encrypted on this \(UIDevice.current.model) and open with Face ID, Touch ID or your passcode. They are not backed up or synced: erasing the device, moving to a new one or turning off its passcode loses them. This is an early version whose security nobody outside the project has reviewed.", "Set Up Vault") { try await v.create() }
            } else if !v.unlocked {
                intro("The vault is locked", "It locks when you leave Portico.", "Unlock") { try await v.unlock() }
            } else { list }
        }
        .panel().navigationTitle("Vault").navigationBarTitleDisplayMode(.inline).modifier(SheetMessage())
        .confirmationDialog("Erase every saved password, card and agent permission? This cannot be undone.", isPresented: $erase, titleVisibility: .visible) { Button("Erase Vault", role: .destructive) { v.erase(); app.registry.agents.forEach { a in app.registry.update(a.id) { $0.hint = .init() } } } }
    }
    private func intro(_ t: String, _ s: String, _ b: String, _ f: @escaping () async throws -> Void) -> some View {
        ScrollView { VStack(alignment: .leading, spacing: 14) {
            Text(t).font(.title2.weight(.bold)); Text(s).foregroundStyle(pal.mute)
            Button { Task { await app.attempt(f) } } label: { Text(b).frame(maxWidth: .infinity) }.buttonStyle(MainButton()).padding(.top, 8)
            if app.vault.exists { Button("Erase Vault") { erase = true }.font(.subheadline).foregroundStyle(Palette.stop).frame(minHeight: 44) }
        }.padding(24).frame(maxWidth: 520).frame(maxWidth: .infinity) }
    }
    private var list: some View {
        let logins = app.vault.logins.filter { q.isEmpty || "\($0.title) \($0.origin) \($0.username)".localizedCaseInsensitiveContains(q) }
        return List {
            Section("Passwords") {
                ForEach(logins) { l in NavigationLink { LoginForm(old: l) } label: { HStack(spacing: 12) {
                    SiteIcon(image: app.browser.cachedIcon(WebOrigin.host(l.origin)), name: l.title, size: 28)
                    VStack(alignment: .leading, spacing: 2) { Text(l.title).lineLimit(1); if !l.username.isEmpty { Text(l.username).font(.footnote).foregroundStyle(pal.mute).lineLimit(1) } } } }
                }.onDelete { i in i.map { logins[$0].id }.forEach { id in try? app.vault.remove(.login, id) } }
                NavigationLink { LoginForm(old: nil) } label: { Label("Add Password", systemImage: "plus").foregroundStyle(pal.accent) }
            }.listRowBackground(pal.card)
            Section("Cards") {
                ForEach(app.vault.cards) { c in NavigationLink { CardForm(old: c) } label: { HStack(spacing: 12) { Image(systemName: "creditcard").frame(width: 28).foregroundStyle(pal.accent); VStack(alignment: .leading, spacing: 2) { Text(c.label).lineLimit(1); Text("\(c.brand) ending in \(c.last4)").font(.footnote).foregroundStyle(pal.mute) } } } }
                    .onDelete { i in let ids = i.map { app.vault.cards[$0].id }; ids.forEach { try? app.vault.remove(.card, $0) } }
                NavigationLink { CardForm(old: nil) } label: { Label("Add Card", systemImage: "plus").foregroundStyle(pal.accent) }
            }.listRowBackground(pal.card)
            Section { Button("Lock Now") { app.vault.lock() }; Button("Erase Vault", role: .destructive) { erase = true } }.listRowBackground(pal.card)
        }.searchable(text: $q, prompt: "Search passwords")
    }
}
/// iOS offers to put a typed password in the Passwords app when its field goes away. Emptying the fields first avoids that:
/// a login saved here should stay only here.
private struct Reveal: View {
    let title: String, id: String; @Binding var text: String; var digits = false; @State private var show = false
    var body: some View {
        HStack {
            Group { if show { TextField(title, text: $text) } else { SecureField(title, text: $text) } }.textContentType(.oneTimeCode) /* keeps iOS from offering to store it in another password app */.keyboardType(digits ? .numberPad : .default).textInputAutocapitalization(.never).autocorrectionDisabled().privacySensitive().accessibilityIdentifier(id)
            Button { show.toggle() } label: { Image(systemName: show ? "eye.slash" : "eye").frame(width: 44, height: 30) }.buttonStyle(.borderless).accessibilityLabel(show ? "Hide" : "Show")
        }
    }
}
struct LoginForm: View {
    let old: Login?
    @Environment(AppModel.self) private var app; @Environment(\.pal) private var pal; @Environment(\.dismiss) private var dismiss
    @State private var site = ""
    @State private var user = ""
    @State private var pass = ""
    @State private var title = ""
    var body: some View {
        Form {
            Section {
                TextField("Website, for example https://example.com", text: $site).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled().accessibilityIdentifier("site")
                TextField("Username or email", text: $user).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled().accessibilityIdentifier("username")
                Reveal(title: "Password", id: "password", text: $pass)
                TextField("Title (optional)", text: $title)
            } footer: { Text("It is only filled on exactly this site.") }.listRowBackground(pal.card)
            if let old { Section { Button("Copy Password") { UIPasteboard.general.setItems([["public.utf8-plain-text": old.password]], options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(60)]) }; Button("Delete", role: .destructive) { try? app.vault.remove(.login, old.id); dismiss() } }.listRowBackground(pal.card) }
        }
        .panel().navigationTitle(old == nil ? "Add Password" : "Password").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Save") { Task { await app.attempt { try app.vault.saveLogin(id: old?.id, title: title, site: site, username: user, password: pass); await leave() } } } } }
        .navigationBarBackButtonHidden().toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { Task { await leave() } } } }
        .onAppear { if let old, site.isEmpty { site = old.origin; user = old.username; pass = old.password; title = old.title } else if old == nil, site.isEmpty { site = WebOrigin.of(app.browser.current?.url).flatMap { WebOrigin.isSecure($0) ? $0 : nil } ?? "" } }
        .onChange(of: app.vault.unlocked) { _, on in if !on { pass = ""; dismiss() } }
    }
}
extension LoginForm { private func leave() async { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil); pass = ""; user = ""; try? await Task.sleep(for: .milliseconds(150)); dismiss() } }
struct CardForm: View {
    let old: Card?
    @Environment(AppModel.self) private var app; @Environment(\.pal) private var pal; @Environment(\.dismiss) private var dismiss
    @State private var number = ""
    @State private var exp = ""
    @State private var cvc = ""
    @State private var holder = ""
    @State private var label = ""
    var body: some View {
        Form {
            Section {
                Reveal(title: "Card number", id: "number", text: $number, digits: true)
                TextField("Expiry, MM/YY", text: $exp).keyboardType(.numbersAndPunctuation).accessibilityIdentifier("exp")
                Reveal(title: "Security code (optional)", id: "cvc", text: $cvc, digits: true)
                TextField("Name on card", text: $holder).textInputAutocapitalization(.words).autocorrectionDisabled().accessibilityIdentifier("holder")
                TextField("Label (optional)", text: $label)
            }.listRowBackground(pal.card)
            if let old {
                if !old.origins.isEmpty { Section { ForEach(old.origins, id: \.self) { Text(WebOrigin.host($0)) }.onDelete { i in var o = old.origins; o.remove(atOffsets: i); try? app.vault.setCardSites(old.id, o); dismiss() } } header: { Text("Used on") } footer: { Text("Agents set to Allow may use this card on these sites without asking.") }.listRowBackground(pal.card) }
                Section { Button("Delete", role: .destructive) { try? app.vault.remove(.card, old.id); dismiss() } }.listRowBackground(pal.card)
            }
        }
        .panel().navigationTitle(old == nil ? "Add Card" : "Card").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Save") { Task { await app.attempt { try app.vault.saveCard(id: old?.id, label: label, holder: holder, number: number, exp: exp, cvc: cvc); dismiss() } } } } }
        .onAppear { if let old, number.isEmpty { number = old.number; exp = old.exp; cvc = old.cvc; holder = old.holder; label = old.label } }
        .onChange(of: app.vault.unlocked) { _, on in if !on { number = ""; cvc = ""; dismiss() } }
    }
}
