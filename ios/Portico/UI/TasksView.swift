import SwiftUI

struct TasksView: View {
    @Environment(AppModel.self) private var app; @Environment(Browser.self) private var b; @Environment(\.pal) private var pal
    @State private var text = ""
    @State private var agentID: String?
    @State private var share = false
    @State private var path: [String] = []
    @FocusState private var typing: Bool
    private var agent: Agent? { app.registry.get(agentID) ?? app.registry.agents.max { $0.lastSeen < $1.lastSeen } }
    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if app.registry.agents.isEmpty, app.tasks.list.isEmpty {
                    ScrollView { VStack(alignment: .leading, spacing: 12) {
                        Text("No agent is paired yet").font(.title2.weight(.semibold))
                        Text("Pair an AI agent that runs on your computer. You can then send it tasks from here and watch it work in this browser.").foregroundStyle(pal.mute)
                        Button("Pair an Agent") { app.sheet = .agents }.buttonStyle(MainButton()).padding(.top, 6)
                    }.padding(24).frame(maxWidth: .infinity, alignment: .leading) }
                } else if app.tasks.list.isEmpty {
                    VStack { Spacer(); Text("Tasks you send appear here.").foregroundStyle(pal.mute); Spacer() }.frame(maxWidth: .infinity)
                } else {
                    List { ForEach(app.tasks.list.reversed()) { t in
                        NavigationLink(value: t.id) { TaskRow(t: t) }.listRowBackground(pal.card).alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
                            .swipeActions { if t.status.open { Button("Stop") { stop(t) }.tint(Palette.stop) } else { Button("Delete", role: .destructive) { app.tasks.remove(t.id) } } }
                    } }.contentMargins(.top, 10, for: .scrollContent)
                }
            }
            .panel().navigationTitle("Tasks").navigationBarTitleDisplayMode(.inline)
            .navigationDestination(for: String.self) { TaskDetail(id: $0) }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { if app.tasks.list.contains(where: { !$0.status.open }) { Button("Clear Finished") { app.tasks.clearFinished() } } }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { app.sheet = nil } }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) { if let a = agent { composer(a) } }
        }
    }
    private func stop(_ t: AgentTask) { app.stopTask(t.id) }
    private func composer(_ a: Agent) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if !app.server.ready { ConnectionNote() }
            TextField("What should \(a.name) do?", text: $text, axis: .vertical).lineLimit(2...6).focused($typing).padding(14).background(pal.card, in: .rect(cornerRadius: 16, style: .continuous)).accessibilityIdentifier("task-text")
            HStack(spacing: 8) {
                if app.registry.agents.count > 1 {
                    Menu { ForEach(app.registry.agents) { x in Button(x.name) { agentID = x.id } } } label: { HStack(spacing: 5) { Text(a.name).lineLimit(1); Image(systemName: "chevron.up.chevron.down").font(.caption2) }.font(.subheadline.weight(.medium)).padding(.horizontal, 12).frame(minHeight: 48).background(pal.field, in: .rect(cornerRadius: 14)) }.accessibilityLabel("Agent: \(a.name)")
                }
                if let t = b.current, t.url != nil, !t.isPrivate {
                    Toggle(isOn: $share) { Label("This tab", systemImage: share ? "checkmark" : "paperclip").font(.subheadline.weight(.medium)).lineLimit(1).frame(minHeight: 36) }.toggleStyle(.button).buttonBorderShape(.roundedRectangle(radius: 14)).accessibilityHint("Lets \(a.name) use \(t.name) for this task")
                }
                Spacer(minLength: 0)
                Button("Send") { send(a) }.buttonStyle(MainButton()).disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }.padding(14).padding(.top, 10).background { VStack(spacing: 0) { LinearGradient(colors: [pal.frame.opacity(0), pal.frame], startPoint: .top, endPoint: .bottom).frame(height: 22); pal.frame }.ignoresSafeArea(edges: .bottom) }
    }
    private func send(_ a: Agent) { do { try app.send(text, to: a, tab: share ? b.current : nil); text = ""; share = false; typing = false } catch { app.message = error.localizedDescription } }
}
extension AgentServer { var ready: Bool { if case .on = state { return true }; return false } }

struct ConnectionNote: View {
    @Environment(AppModel.self) private var app; @Environment(\.pal) private var pal
    var body: some View { Label("The agent connection is off, so agents cannot pick up tasks. Turn it on under Agents.", systemImage: "wifi.slash").font(.footnote).foregroundStyle(Palette.warn) }
}
struct StatusText: View {
    let s: AgentTask.Status
    var body: some View {
        let (t, i, c): (String, String, Color) = switch s { case .queued: ("Waiting for the agent", "clock", .secondary); case .running: ("Working", "circle.dotted", Palette.good); case .done: ("Done", "checkmark", Palette.good); case .failed: ("Did not finish", "exclamationmark.triangle", Palette.warn); case .stopped: ("Stopped", "stop.fill", .secondary) }
        Label(t, systemImage: i).font(.footnote.weight(.medium)).foregroundStyle(c)
    }
}
struct TaskRow: View {
    let t: AgentTask; @Environment(\.pal) private var pal
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(t.text).font(.body.weight(.medium)).lineLimit(2)
            if let s = t.status == .running ? t.progress.last?.text : t.result, !s.isEmpty { Text(s.oneLine).font(.subheadline).foregroundStyle(pal.mute).lineLimit(2) }
            HStack { StatusText(s: t.status); Spacer(); Text(t.agentName).font(.footnote).foregroundStyle(pal.mute).lineLimit(1) }
        }.padding(.vertical, 5)
    }
}
struct TaskDetail: View {
    let id: String
    @Environment(AppModel.self) private var app; @Environment(\.pal) private var pal
    var body: some View {
        List {
            if let t = app.tasks.get(id) {
                Section { Text(t.text).textSelection(.enabled); if let b = t.tab { Label(b.title, systemImage: "paperclip").font(.subheadline).foregroundStyle(pal.mute) } }
                Section {
                    HStack { StatusText(s: t.status); Spacer(); if t.status.open, let a = app.registry.get(t.agentID) { Text("Last heard \(a.lastSeen, style: .relative) ago").font(.footnote).foregroundStyle(pal.mute) } }
                    ForEach(Array(t.progress.enumerated()), id: \.offset) { _, s in HStack(alignment: .firstTextBaseline) { Text(s.text); Spacer(); Text(s.t, style: .time).font(.footnote).foregroundStyle(pal.mute) } }
                    if t.status.open { Button("Stop This Task", role: .destructive) { app.stopTask(id) } }
                } header: { Text("Progress") } footer: { if t.status.open { Text("Keep Portico open on the screen until this is done. iOS pauses it when you switch apps or lock the \(UIDevice.current.model).") } }
                if let r = t.result { Section("Result") { Text(r).textSelection(.enabled); Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = r } } }
            }
        }.panel().navigationTitle(app.tasks.get(id)?.agentName ?? "Task").navigationBarTitleDisplayMode(.inline)
    }
}
