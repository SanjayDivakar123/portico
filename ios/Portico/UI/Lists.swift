import SwiftUI
import QuickLook

struct HistoryView: View {
    @Environment(AppModel.self) private var app; @Environment(Browser.self) private var b; @Environment(\.pal) private var pal
    @State private var q = ""
    @State private var clear = false
    var body: some View {
        let all = b.history.filter { q.isEmpty || $0.title.localizedCaseInsensitiveContains(q) || $0.url.localizedCaseInsensitiveContains(q) }
        let days = Dictionary(grouping: all) { Calendar.current.startOfDay(for: $0.t) }
        List {
            if all.isEmpty { Text(q.isEmpty ? "Pages you visit appear here." : "Nothing matches.").foregroundStyle(pal.mute).listRowBackground(Color.clear) }
            ForEach(days.keys.sorted(by: >), id: \.self) { d in
                Section(d.formatted(.relative(presentation: .named, unitsStyle: .wide)).capitalized == "Now" || Calendar.current.isDateInToday(d) ? "Today" : Calendar.current.isDateInYesterday(d) ? "Yesterday" : d.formatted(date: .abbreviated, time: .omitted)) {
                    ForEach(days[d]!) { v in Button { if let u = URL(string: v.url) { b.open(u) }; app.sheet = nil } label: { VisitRow(v: v) }.swipeActions { Button("Delete", role: .destructive) { b.forget(v) } } }
                }.listRowBackground(pal.card)
            }
        }
        .panel().searchable(text: $q).navigationTitle("History").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarLeading) { Button("Clear") { clear = true }.disabled(b.history.isEmpty) } }
        .confirmationDialog("Clear all history?", isPresented: $clear, titleVisibility: .visible) { Button("Clear History", role: .destructive) { b.clearHistory() } }
    }
}
struct DownloadsView: View {
    @Environment(Browser.self) private var b; @Environment(\.pal) private var pal
    @State private var open: URL?
    var body: some View {
        List {
            if b.downloads.items.isEmpty { Text("Files you download appear here and in the Files app, under Portico.").foregroundStyle(pal.mute).listRowBackground(Color.clear) }
            ForEach(b.downloads.items) { i in
                HStack(spacing: 12) {
                    Button { if i.state == .done { open = i.url } } label: {
                        HStack(spacing: 12) {
                            Image(systemName: i.state == .done ? "doc" : i.state == .running ? "arrow.down.circle" : "exclamationmark.triangle").frame(width: 28).foregroundStyle(pal.accent)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(i.name).lineLimit(2)
                                switch i.state {
                                case .running: if let p = i.progress { ProgressView(p).labelsHidden() }
                                case .done: Text(((try? FileManager.default.attributesOfItem(atPath: i.url.path)[.size]) as? Int64 ?? 0).formatted(.byteCount(style: .file))).font(.footnote).foregroundStyle(pal.mute)
                                case .failed(let e): Text(e).font(.footnote).foregroundStyle(Palette.warn)
                                }
                            }
                            Spacer(minLength: 0)
                        }.frame(minHeight: 44)
                    }.buttonStyle(PressStyle())
                    if i.state == .done { ShareLink(item: i.url) { Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44) }.buttonStyle(.borderless).labelStyle(.iconOnly).accessibilityLabel("Share \(i.name)") }
                    else if i.state == .running { Button { b.downloads.cancel(i) } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }.buttonStyle(.borderless).accessibilityLabel("Cancel") }
                }.listRowBackground(pal.card).swipeActions { Button("Delete", role: .destructive) { b.downloads.remove(i) } }
            }
        }.panel().navigationTitle("Downloads").navigationBarTitleDisplayMode(.inline).quickLookPreview($open)
    }
}
struct SettingsView: View {
    @Environment(AppModel.self) private var app; @Environment(Browser.self) private var b; @Environment(\.pal) private var pal
    @State private var clear = false
    var body: some View {
        @Bindable var b = b
        List {
            Section { Picker("Search with", selection: $b.search) { ForEach(SearchEngine.allCases) { Text($0.rawValue).tag($0) } } }.listRowBackground(pal.card)
            Section { NavigationLink("Agents") { AgentsView() }; NavigationLink("Vault") { VaultView() }; NavigationLink("Vault Activity") { AuditView() } }.listRowBackground(pal.card)
            Section { Button("Clear Cookies and Site Data", role: .destructive) { clear = true } } footer: { Text("Signs you out of every site, in every space.") }.listRowBackground(pal.card)
            Section {
                Link("Source Code", destination: URL(string: "https://github.com/SanjayDivakar123/portico")!)
                NavigationLink("License") { ScrollView { Text((try? String(contentsOf: Bundle.main.url(forResource: "LICENSE", withExtension: nil)!, encoding: .utf8)) ?? "MIT License").font(.footnote).padding(20) }.panel().navigationTitle("License") }
                LabeledContent("Version", value: "\(Bundle.main.infoDictionary?["CFBundleShortVersionString"] ?? "") (\(Bundle.main.infoDictionary?["CFBundleVersion"] ?? ""))")
            } header: { Text("About") } footer: { Text("Portico is free and open source. It is an early version, and nobody outside the project has reviewed its security.") }.listRowBackground(pal.card)
        }
        .panel().navigationTitle("Settings").navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Clear cookies and site data in every space?", isPresented: $clear, titleVisibility: .visible) { Button("Clear", role: .destructive) { Task { await b.clearSiteData() } } }
    }
}
