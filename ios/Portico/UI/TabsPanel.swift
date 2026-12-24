import SwiftUI

struct TabMenu: View {
    let t: Tab; @Environment(Browser.self) private var b
    var body: some View {
        if !t.isPrivate {
            Button(t.pinned ? "Unpin" : "Pin", systemImage: t.pinned ? "pin.slash" : "pin") { b.pin(t, !t.pinned) }
            if b.spaces.count > 1 { Menu("Move to Space", systemImage: "arrow.right.square") { ForEach(b.spaces.filter { $0.id != t.space }) { s in Button(s.name) { b.move(t, to: s.id) } } } }
        }
        if let u = t.url { Button("Copy Address", systemImage: "doc.on.doc") { UIPasteboard.general.url = u } }
        Button("Close Tab", systemImage: "xmark", role: .destructive) { b.close(t) }
    }
}

/// Spaces and their tabs. A sheet on iPhone, the sidebar on iPad.
struct TabsPanel: View {
    let sidebar: Bool
    @Environment(AppModel.self) private var app; @Environment(Browser.self) private var b; @Environment(\.pal) private var pal
    @State private var editingSpace: Space?
    @State private var adding = false
    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(b.privateMode ? "Private" : b.space.name).font(sidebar ? .title3.weight(.bold) : .title.weight(.bold)).lineLimit(1).accessibilityAddTraits(.isHeader)
                Spacer()
                if !b.privateMode {
                    Menu {
                        Button("Edit Space", systemImage: "paintpalette") { editingSpace = b.space }
                        Button("Reopen Closed Tab", systemImage: "arrow.uturn.backward") { b.reopen(); done() }.disabled(b.closed.isEmpty)
                        Button("Close Other Tabs", systemImage: "xmark.square", role: .destructive) { b.closeLoose() }.disabled(b.loose.count < 2)
                    } label: { Image(systemName: "ellipsis").font(.system(size: 20, weight: .medium)).frame(width: 48, height: 48).contentShape(.rect) }.accessibilityLabel("Space options")
                }
            }.padding(.leading, 20).padding(.trailing, 10).padding(.top, sidebar ? 6 : 22)
            List {
                if !b.pinned.isEmpty { PinGrid(tabs: b.pinned) { b.activate($0); done() }.listRowInsets(.init(top: 4, leading: 12, bottom: 12, trailing: 12)).listRowBackground(Color.clear).listRowSeparator(.hidden) }
                ForEach(b.loose) { row($0) }.onMove { b.moveLoose($0, $1) }
            }.listStyle(.plain).scrollContentBackground(.hidden).environment(\.defaultMinListRowHeight, 10)
            VStack(spacing: 10) {
                spaces
                Button { b.open(nil); done(); app.editing = true } label: { Label(b.privateMode ? "New Private Tab" : "New Tab", systemImage: "plus").frame(maxWidth: .infinity) }.buttonStyle(MainButton()).padding(.horizontal, 14).accessibilityIdentifier("new-tab")
            }.padding(.top, 8).padding(.bottom, 10)
        }
        .background(pal.frame.ignoresSafeArea())
        .sheet(item: $editingSpace) { s in SpaceEditor(space: s).environment(b).environment(\.pal, pal).presentationDetents([.medium, .large]) }
        .sheet(isPresented: $adding) { SpaceEditor(space: nil).environment(b).environment(\.pal, pal).presentationDetents([.medium, .large]) }
    }
    private func done() { if !sidebar { app.sheet = nil } }
    private func row(_ t: Tab) -> some View {
        HStack(spacing: 0) {
            Button { b.activate(t); done() } label: {
                HStack(spacing: 12) {
                    SiteIcon(image: t.icon, name: t.host, size: 26)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(t.name).font(.body.weight(t === b.current ? .semibold : .regular)).lineLimit(1)
                        if !sidebar, !t.host.isEmpty { Text(t.host).font(.footnote).foregroundStyle(pal.mute).lineLimit(1) }
                    }
                    Spacer(minLength: 4)
                    if let a = app.registry.get(t.owner) { AgentTag(name: a.name) }
                }.padding(.leading, 12).frame(minHeight: sidebar ? 46 : 58)
            }.buttonStyle(PressStyle()).accessibilityAddTraits(t === b.current ? .isSelected : [])
            Button { withAnimation { b.close(t) } } label: { Image(systemName: "xmark").font(.system(size: 13, weight: .semibold)).foregroundStyle(pal.mute).frame(width: 44, height: 44) }.buttonStyle(PressStyle()).accessibilityLabel("Close \(t.name)")
        }
        .background(t === b.current ? pal.card : .clear, in: .rect(cornerRadius: 14, style: .continuous))
        .listRowInsets(.init(top: 2, leading: 12, bottom: 2, trailing: 12)).listRowBackground(Color.clear).listRowSeparator(.hidden)
        .swipeActions(edge: .leading) { if !t.isPrivate { Button("Pin", systemImage: "pin") { b.pin(t, true) }.tint(pal.accent) } }
        .swipeActions(edge: .trailing) { Button("Close", systemImage: "xmark", role: .destructive) { b.close(t) } }
        .contextMenu { TabMenu(t: t) }
    }
    private var spaces: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(b.spaces) { s in chip(s.name, on: !b.privateMode && s.id == b.spaceID, dot: Palette(s.color).accent) { b.go(to: s.id) } }
                chip("Private", on: b.privateMode, symbol: "eyeglasses") { b.setPrivate(true) }
                Button { adding = true } label: { Image(systemName: "plus").font(.system(size: 15, weight: .semibold)).frame(width: 44, height: 44) }.buttonStyle(PressStyle()).accessibilityLabel("Add a space")
            }.padding(.horizontal, 14)
        }.scrollIndicators(.hidden)
    }
    private func chip(_ name: String, on: Bool, dot: Color? = nil, symbol: String? = nil, _ f: @escaping () -> Void) -> some View {
        Button(action: f) {
            HStack(spacing: 7) { if let dot { Circle().fill(dot).frame(width: 10, height: 10) }; if let symbol { Image(systemName: symbol).font(.footnote) }; Text(name).font(.subheadline.weight(on ? .semibold : .medium)).lineLimit(1) }
                .padding(.horizontal, 14).frame(minHeight: 44).background(on ? pal.card : pal.field, in: .capsule)
        }.buttonStyle(PressStyle()).accessibilityAddTraits(on ? .isSelected : [])
    }
}

struct SpaceEditor: View {
    let space: Space?
    @Environment(Browser.self) private var b; @Environment(\.pal) private var pal; @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var color = SpaceColor.blue
    @State private var separate = false
    @State private var confirm = false
    var body: some View {
        NavigationStack {
            Form {
                Section { TextField("Name", text: $name).accessibilityIdentifier("space-name") }
                Section("Color") {
                    HStack { ForEach(SpaceColor.allCases) { c in
                        Button { color = c } label: { Circle().fill(Palette(c).accent).frame(width: 30, height: 30).padding(4).overlay { if c == color { Circle().strokeBorder(pal.ink, lineWidth: 2) } }.frame(maxWidth: .infinity, minHeight: 44) }.buttonStyle(.plain).accessibilityLabel(c.rawValue.capitalized).accessibilityAddTraits(c == color ? .isSelected : [])
                    } }
                }
                if space == nil { Section { Toggle("Separate logins", isOn: $separate) } footer: { Text("Keeps its own cookies, so you can be signed in to a site with a different account here. Useful for a space your agents work in.") } }
                else if b.spaces.count > 1 { Section { Button("Delete Space", role: .destructive) { confirm = true } } }
            }
            .panel().navigationTitle(space == nil ? "New Space" : "Edit Space").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { if let space { b.editSpace(space.id, name: name, color: color) } else { b.addSpace(name: name, color: color, separate: separate) }; dismiss() }.disabled(name.cleanName().isEmpty) }
            }
            .confirmationDialog("Delete this space and close its tabs?", isPresented: $confirm, titleVisibility: .visible) { Button("Delete Space", role: .destructive) { if let space { b.removeSpace(space.id) }; dismiss() } }
        }.onAppear { if let space { name = space.name; color = space.color } }
    }
}
