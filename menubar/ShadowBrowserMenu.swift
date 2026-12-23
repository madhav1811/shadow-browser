// The menu bar panel: an eye with a green dot while Claude works, and a small
// window with the live view, the latest steps, Take over and Pause. With several
// sandboxes open, a button for each shows what happens there and switches to it.
// It talks to the helper (server.mjs) on this Mac and to nothing else.

import AppKit
import Combine
import SwiftUI

struct Step: Decodable, Identifiable, Equatable {
    let id: String
    let text: String
    let state: String
}

struct Panel: Decodable, Equatable, Identifiable {
    var id = "" // the sandbox
    var name = ""
    var status = "idle" // idle | running | stopping | paused
    var connected = false
    var task = ""
    var steps = 0
    var seconds = 0
    var recent: [Step] = []
    var ready = false
    var title = ""

    // What happens there, in a few words.
    var state: String {
        switch status {
        case "running": return "Working"
        case "stopping": return "Stopping"
        case "paused": return "Paused"
        default: return !ready ? "Not ready" : task.isEmpty ? "Ready" : "Done"
        }
    }
    var color: Color {
        switch status {
        case "running", "stopping": return .blue
        case "paused": return .orange
        default: return ready ? .green : .gray
        }
    }
}

struct Panels: Decodable {
    let boxes: [Panel]
}

@MainActor
final class Model: ObservableObject {
    @Published var panels: [Panel] = []   // one for each open sandbox; none: no answer
    @Published var picked: String?        // the sandbox being looked at
    @Published var trouble = ""           // the helper runs, but could not answer
    @Published var shot: NSImage?
    @Published var problem = ""
    @Published var busy = false
    var isOpen = false

    let base: URL

    // The one you picked; until then, one where Claude is busy.
    var panel: Panel? {
        panels.first { $0.id == picked } ?? panels.first { $0.status == "running" } ?? panels.first { $0.status == "paused" } ?? panels.first
    }
    var working: Bool { panels.contains { $0.status == "running" } }

    init() {
        let port = ProcessInfo.processInfo.environment["SHADOW_UI_PORT"].flatMap(Int.init) ?? (Bundle.main.object(forInfoDictionaryKey: "ShadowPort") as? Int) ?? 6090
        base = URL(string: "http://localhost:\(port)")!
    }

    private func fetch(_ path: String, box: String = "", post: Bool = false) async throws -> Data {
        let url = base.appending(path: path).appending(queryItems: box.isEmpty ? [] : [URLQueryItem(name: "box", value: box)])
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        if post {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data("{}".utf8)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            throw NSError(domain: "helper", code: 1, userInfo: [NSLocalizedDescriptionKey: body?["error"] as? String ?? "Something went wrong."])
        }
        return data
    }

    func refresh() async {
        do {
            let new = try JSONDecoder().decode(Panels.self, from: await fetch("api/chat/panels")).boxes
            if new != panels { panels = new }
            if !trouble.isEmpty { trouble = "" }
        } catch {
            if !panels.isEmpty { panels = [] }
            // No answer at all is the helper being off. Anything else is a fault to show as it is.
            let new = error is URLError ? "" : error is DecodingError ? "It gave an answer this panel does not know. Build the panel again." : error.localizedDescription
            if new != trouble { trouble = new }
        }
    }

    func pick(_ id: String) async {
        guard id != panel?.id else { picked = id; return }
        picked = id
        shot = nil
        problem = ""
        await refreshShot()
    }

    func refreshShot() async {
        guard let now = panel, now.ready else { shot = nil; return }
        // Another sandbox may be picked while this picture is on its way.
        if let data = try? await fetch("api/chat/shot", box: now.id), panel?.id == now.id { shot = NSImage(data: data) }
    }

    func act(_ name: String) async {
        guard let box = panel?.id else { return }
        picked = box
        busy = true
        problem = ""
        do { _ = try await fetch("api/chat/\(name)", box: box, post: true) } catch { problem = error.localizedDescription }
        await refresh()
        busy = false
    }

    func openPage(takeOver: Bool = false) {
        var query: [URLQueryItem] = []
        if let box = panel?.id, !box.isEmpty { query.append(URLQueryItem(name: "box", value: box)) }
        if takeOver { query.append(URLQueryItem(name: "takeover", value: "1")) }
        NSWorkspace.shared.open(query.isEmpty ? base : base.appending(path: "/").appending(queryItems: query))
    }

    // Pause Claude first, then hand over the browser.
    func takeOver() async {
        if panel?.status == "running" { await act("pause") }
        if problem.isEmpty { openPage(takeOver: true) }
    }

    // Often while it matters, rarely when nothing is happening.
    func watch() async {
        while !Task.isCancelled {
            await refresh()
            if isOpen { await refreshShot() }
            let quick = isOpen || working
            try? await Task.sleep(for: .seconds(quick ? 1 : 3))
        }
    }
}

// White card buttons with a thin outline.
struct CardButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 14, weight: .medium))
            .frame(maxWidth: .infinity, minHeight: 36)
            .background(RoundedRectangle(cornerRadius: 9).fill(Color.primary.opacity(configuration.isPressed ? 0.09 : 0.001)))
            .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Color.primary.opacity(0.16)))
            .contentShape(RoundedRectangle(cornerRadius: 9))
            .opacity(enabled ? 1 : 0.4)
    }
}

// Slides while Claude works. How many steps are left is not known in advance,
// so it does not pretend to show a percentage.
struct WorkBar: View {
    let status: String
    let finished: Bool
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        GeometryReader { area in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.primary.opacity(0.08))
                if status == "running" && !still {
                    TimelineView(.animation) { now in
                        let part = area.size.width * 0.35
                        let turn = now.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.6) / 1.6
                        Capsule().fill(Color.blue).frame(width: part).offset(x: turn * (area.size.width + part) - part)
                    }
                } else if status == "running" || status == "stopping" {
                    Capsule().fill(Color.blue)
                } else if status == "paused" {
                    Capsule().fill(Color.orange)
                } else if finished {
                    Capsule().fill(Color.green)
                }
            }
            .clipShape(Capsule())
        }
        .frame(height: 5)
        .accessibilityHidden(true)
    }
}

struct PanelView: View {
    @ObservedObject var model: Model
    var close: () -> Void = {}

    private var panel: Panel { model.panel ?? Panel() }
    private var working: Bool { panel.status == "running" || panel.status == "stopping" }

    private var heading: String {
        guard model.panel != nil else { return model.trouble.isEmpty ? "The helper is not running" : "The helper has a problem" }
        switch panel.status {
        case "running": return "Claude is working"
        case "stopping": return "Stopping"
        case "paused": return "Paused"
        default:
            if !panel.ready { return "The hidden browser is off" }
            if !panel.connected { return "Claude is not connected" }
            return panel.task.isEmpty ? "Ready" : "Claude is done"
        }
    }

    private var subheading: String {
        if !model.trouble.isEmpty { return model.trouble }
        if model.panel == nil { return "Run \"node server.mjs\" in the shadow-browser folder." }
        if !panel.task.isEmpty { return panel.task }
        return panel.connected ? "Send a prompt from the control page." : "Open the control page to connect."
    }

    private var time: String {
        let s = panel.seconds
        if s < 60 { return "\(s) s" }
        return s < 3600 ? "\(s / 60) min \(s % 60) s" : "\(s / 3600) h \(s / 60 % 60) min"
    }

    // One button for each open sandbox: its name, and what happens there.
    private var switcher: some View {
        HStack(spacing: 6) {
            ForEach(model.panels) { box in
                let on = box.id == panel.id
                Button { Task { await model.pick(box.id) } } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 5) {
                            Circle().fill(box.color).frame(width: 7, height: 7)
                            Text(box.name).font(.system(size: 12, weight: .semibold)).lineLimit(1).truncationMode(.middle)
                        }
                        Text(box.state).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1).monospacedDigit()
                    }
                    .padding(.horizontal, 9).padding(.vertical, 7)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 9).fill(on ? Color.accentColor.opacity(0.12) : Color.primary.opacity(0.001)))
                    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(on ? Color.accentColor : Color.primary.opacity(0.16)))
                    .contentShape(RoundedRectangle(cornerRadius: 9))
                }
                .buttonStyle(.plain)
                .help(box.name)
                .accessibilityLabel("\(box.name): \(box.state)")
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
    }

    private var preview: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 5) {
                Circle().fill(Color.primary.opacity(0.18)).frame(width: 8, height: 8)
                Circle().fill(Color.primary.opacity(0.18)).frame(width: 8, height: 8)
                Text(panel.ready ? panel.title : " ")
                    .font(.system(size: 10)).foregroundStyle(.secondary).lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .background(RoundedRectangle(cornerRadius: 5).fill(Color.primary.opacity(0.07)))
            }
            ZStack {
                Color.primary.opacity(0.05)
                if panel.ready, let shot = model.shot {
                    // Fill the frame from the top, so no black edges show.
                    Image(nsImage: shot).resizable().scaledToFill().frame(width: 292, height: 164, alignment: .top)
                } else if panel.ready {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "eye.slash").font(.title2).foregroundStyle(.tertiary)
                }
            }
            .frame(width: 292, height: 164)
            .clipShape(RoundedRectangle(cornerRadius: 6))
            Text(panel.name.isEmpty ? "Live view (hidden browser)" : "Live view of \(panel.name)").lineLimit(1).font(.system(size: 11)).foregroundStyle(.secondary)
        }
        .padding(10)
        .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Color.primary.opacity(0.12)))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Live view of the hidden browser: \(panel.title)")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(heading).font(.system(size: 15, weight: .semibold))
                    Text(subheading).font(.system(size: 13)).foregroundStyle(.secondary).lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Button(action: close) {
                    Image(systemName: "xmark").font(.system(size: 13, weight: .medium))
                        .frame(width: 24, height: 24).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(.secondary).keyboardShortcut(.cancelAction)
                .accessibilityLabel("Close")
            }

            if model.panels.count > 1 { switcher }

            preview

            VStack(alignment: .leading, spacing: 7) {
                HStack {
                    Text(panel.task.isEmpty ? "No steps yet" : panel.steps == 1 ? "1 step" : "\(panel.steps) steps").fontWeight(.medium)
                    Spacer()
                    if !panel.task.isEmpty { Text(time).foregroundStyle(.secondary).monospacedDigit() }
                }
                WorkBar(status: panel.status, finished: !panel.task.isEmpty)
            }
            .font(.system(size: 13))

            VStack(alignment: .leading, spacing: 8) {
                if panel.recent.isEmpty {
                    Text(working ? "Claude is getting started" : "What Claude does will be listed here.").foregroundStyle(.secondary)
                }
                ForEach(panel.recent) { step in
                    HStack(spacing: 7) {
                        icon(step.state).frame(width: 14)
                        Text(step.text).lineLimit(1).foregroundStyle(step.state == "running" ? .primary : .secondary)
                    }
                }
            }
            .font(.system(size: 13))

            if !model.problem.isEmpty {
                Text(model.problem).font(.system(size: 12)).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: 10) {
                Button { Task { await model.takeOver(); if model.problem.isEmpty { close() } } } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "hand.point.up.left")
                        Text("Take over")
                        Image(systemName: "arrow.up.right").font(.system(size: 11, weight: .medium))
                    }
                }
                .disabled(!panel.ready)
                if panel.status == "paused" {
                    Button { Task { await model.act("continue") } } label: { Label("Continue", systemImage: "play") }
                        .disabled(!panel.ready || !panel.connected)
                } else {
                    Button { Task { await model.act("pause") } } label: { Label("Pause", systemImage: "pause") }
                        .disabled(panel.status != "running")
                }
            }
            .buttonStyle(CardButton())
            .disabled(model.busy)

            HStack {
                Button("Open control page") { model.openPage(); close() }.disabled(model.panel == nil)
                Spacer()
                Button("Quit") { NSApp.terminate(nil) }
            }
            .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(.secondary)
        }
        .padding(16)
        .frame(width: 346)
        .background(Color(nsColor: .textBackgroundColor))
    }

    @ViewBuilder private func icon(_ state: String) -> some View {
        switch state {
        case "running": Image(systemName: "circle.dotted").foregroundStyle(.blue)
        case "failed": Image(systemName: "xmark").foregroundStyle(.red)
        case "stopped": Image(systemName: "pause").foregroundStyle(.secondary)
        default: Image(systemName: "checkmark").foregroundStyle(.green)
        }
    }
}

// The eye, drawn as a template so it suits a light or dark menu bar. The green
// dot is added on top while Claude works.
@MainActor
func eyeImage(working: Bool, on button: NSStatusBarButton?) -> NSImage {
    let eye = NSImage(systemSymbolName: "eye", accessibilityDescription: "Shadow Browser")!
        .withSymbolConfiguration(.init(pointSize: 14, weight: .regular))!
    guard working else {
        eye.isTemplate = true
        return eye
    }
    let size = NSSize(width: eye.size.width + 4, height: eye.size.height + 4)
    let image = NSImage(size: size, flipped: false) { _ in
        let rect = NSRect(x: 0, y: 1, width: eye.size.width, height: eye.size.height)
        eye.draw(in: rect)
        let dark = button?.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        (dark ? NSColor.white : NSColor.black).set()
        rect.fill(using: .sourceAtop)
        NSColor.systemGreen.setFill()
        NSBezierPath(ovalIn: NSRect(x: size.width - 7, y: size.height - 7, width: 7, height: 7)).fill()
        return true
    }
    image.accessibilityDescription = "Shadow Browser, Claude is working"
    return image
}

// A plain solid card under the eye, instead of the see-through system popover.
final class CardWindow: NSPanel {
    override var canBecomeKey: Bool { true }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let model = Model()
    private var card: CardWindow!
    private var item: NSStatusItem!
    private var watching: AnyCancellable?
    private var clicks: Any?

    func applicationDidFinishLaunching(_ note: Notification) {
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.image = eyeImage(working: false, on: nil)
        item.button?.target = self
        item.button?.action = #selector(toggle)

        let host = NSHostingController(rootView: PanelView(model: model) { [weak self] in self?.close() })
        host.sizingOptions = .preferredContentSize
        card = CardWindow(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        card.contentViewController = host
        card.isOpaque = false
        card.backgroundColor = .clear
        card.hasShadow = true
        card.level = .popUpMenu
        card.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        card.isReleasedWhenClosed = false
        card.hidesOnDeactivate = false
        card.delegate = self
        host.view.wantsLayer = true
        host.view.layer?.cornerRadius = 16
        host.view.layer?.cornerCurve = .continuous
        host.view.layer?.masksToBounds = true

        watching = model.$panels.map { $0.contains { $0.status == "running" } }.removeDuplicates().sink { [weak self] working in
            guard let button = self?.item.button else { return }
            button.image = eyeImage(working: working, on: button)
        }
        Task { await model.watch() }

        // For testing: open at once, report where the card is, and quit.
        if CommandLine.arguments.contains("--check-window") {
            Task {
                try? await Task.sleep(for: .seconds(1))
                toggle()
                try? await Task.sleep(for: .seconds(1.5))
                let screen = card.screen?.visibleFrame ?? .zero
                print("shown=\(card.isVisible) key=\(card.isKeyWindow) size=\(card.frame.size) onScreen=\(screen.contains(card.frame)) gapBelowMenuBar=\(screen.maxY - card.frame.maxY)")
                toggle()
                print("closed=\(!card.isVisible)")
                exit(0)
            }
        }
    }

    // Right under the eye, kept inside the screen.
    private func place() {
        guard let button = item.button, let bar = button.window, let screen = bar.screen ?? NSScreen.main else { return }
        let eye = bar.convertToScreen(button.convert(button.bounds, to: nil))
        let area = screen.visibleFrame
        let x = min(max(eye.midX - card.frame.width / 2, area.minX + 8), area.maxX - card.frame.width - 8)
        card.setFrameTopLeftPoint(NSPoint(x: x, y: min(eye.minY, area.maxY) - 6))
    }

    @objc private func toggle() {
        if card.isVisible {
            close()
            return
        }
        model.isOpen = true
        model.problem = ""
        // Keep looking at one sandbox while the card is open.
        Task { await model.refresh(); model.picked = model.panel?.id; await model.refreshShot() }
        card.layoutIfNeeded()
        place()
        card.makeKeyAndOrderFront(nil)
        clicks = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            Task { @MainActor in self?.closeUnlessOnEye() }
        }
    }

    // A click on the eye itself is handled by toggle().
    private func closeUnlessOnEye() {
        if let button = item.button, let bar = button.window,
           bar.convertToScreen(button.convert(button.bounds, to: nil)).contains(NSEvent.mouseLocation) { return }
        close()
    }

    private func close() {
        model.isOpen = false
        card.orderOut(nil)
        if let clicks { NSEvent.removeMonitor(clicks) }
        clicks = nil
    }

    // The card grows and shrinks with its content; keep its top edge in place.
    func windowDidResize(_ note: Notification) {
        if card.isVisible { place() }
        card.invalidateShadow()
    }
}

// "--check <file.png> [pause | continue | dark] [box=<id>]" does that action, draws the panel
// into a picture and quits. It is there to test the panel without clicking.
@MainActor
func check(_ args: [String]) async {
    let model = Model()
    await model.refresh()
    if let box = args.first(where: { $0.hasPrefix("box=") }) { await model.pick(String(box.dropFirst(4))) }
    if args.count > 1, args[1] == "pause" || args[1] == "continue" { await model.act(args[1]) }
    await model.refreshShot()
    let view = NSHostingView(rootView: PanelView(model: model))
    if args.contains("dark") { NSApp.appearance = NSAppearance(named: .darkAqua) }
    view.frame = NSRect(origin: .zero, size: view.fittingSize)
    let window = NSWindow(contentRect: view.frame, styleMask: .borderless, backing: .buffered, defer: false)
    window.contentView = view // never shown
    view.layoutSubtreeIfNeeded()
    try? await Task.sleep(for: .milliseconds(200))
    let picture = view.bitmapImageRepForCachingDisplay(in: view.bounds)!
    view.cacheDisplay(in: view.bounds, to: picture)
    try? picture.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: args[0]))
    print("open=\(model.panels.map { "\($0.name): \($0.state)" }) showing=\(model.panel?.name ?? "-") trouble=\(model.trouble)")
    print("status=\(model.panel?.status ?? "no helper") steps=\(model.panel?.steps ?? 0) seconds=\(model.panel?.seconds ?? 0) shot=\(model.shot != nil) problem=\(model.problem)")
}

@main
struct Main {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let args = CommandLine.arguments
        if let i = args.firstIndex(of: "--check"), args.count > i + 1 {
            Task { await check(Array(args[(i + 1)...])); exit(0) }
            app.run()
        }
        let delegate = AppDelegate()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
