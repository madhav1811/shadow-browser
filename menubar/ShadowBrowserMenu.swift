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
    var symbol: String {
        switch status {
        case "running", "stopping": return "sparkles"
        case "paused": return "pause.fill"
        default: return !ready ? "moon.fill" : task.isEmpty ? "eye.fill" : "checkmark"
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

// The frosted glass behind everything. macOS makes it solid by itself when
// "Reduce transparency" is on.
struct Glass: NSViewRepresentable {
    func makeNSView(context: Context) -> NSVisualEffectView {
        let view = NSVisualEffectView()
        view.material = .popover
        view.blendingMode = .behindWindow
        view.state = .active
        return view
    }
    func updateNSView(_ view: NSVisualEffectView, context: Context) {}
}

// A lighter sheet of glass that holds one part of the panel.
struct Sheet: ViewModifier {
    var over = false // the pointer is on a sheet that can be clicked
    @Environment(\.colorScheme) private var scheme
    func body(content: Content) -> some View {
        content
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white.opacity(scheme == .dark ? 0.08 : 0.55)))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.white.opacity(scheme == .dark ? 0.10 : 0.5)))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.primary.opacity(over ? 0.12 : 0)).allowsHitTesting(false))
    }
}

let brand = LinearGradient(colors: [Color(red: 0.55, green: 0.42, blue: 1), Color(red: 0.36, green: 0.24, blue: 0.93)], startPoint: .topLeading, endPoint: .bottomTrailing)

struct CardButton: ButtonStyle {
    var main = false
    @Environment(\.isEnabled) private var enabled
    @State private var over = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(main && enabled ? Color.white : Color.primary)
            .frame(maxWidth: .infinity, minHeight: 34)
            .background {
                let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
                if main && enabled { shape.fill(brand).brightness(over ? 0.05 : 0) } else { shape.fill(Color.primary.opacity(over && enabled ? 0.14 : 0.08)) }
            }
            .contentShape(RoundedRectangle(cornerRadius: 10))
            .opacity(configuration.isPressed ? 0.75 : enabled ? 1 : 0.45)
            .onHover { over = $0 }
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
    var glass = true // a picture of the panel cannot show glass
    var close: () -> Void = {}

    private var panel: Panel { model.panel ?? Panel() }
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.colorScheme) private var scheme
    @State var overLogo = false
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

    // One part for each open sandbox: its name, and what happens there.
    private var switcher: some View {
        HStack(spacing: 2) {
            ForEach(model.panels) { box in
                let on = box.id == panel.id
                Button { Task { await model.pick(box.id) } } label: {
                    // The state in a word when there is room, else as a symbol.
                    ViewThatFits(in: .horizontal) {
                        segment(box) { Text(box.state) }
                        segment(box) { Image(systemName: box.symbol) }
                        segment(box, tight: true) { Image(systemName: box.symbol) }
                    }
                    .frame(maxWidth: .infinity, minHeight: 28)
                    .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(Color.primary.opacity(on ? 0.16 : 0.001)))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help("\(box.name): \(box.state)")
                .accessibilityLabel("\(box.name): \(box.state)")
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(2)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color.primary.opacity(0.07)))
    }

    private func segment(_ box: Panel, tight: Bool = false, @ViewBuilder badge: () -> some View) -> some View {
        HStack(spacing: 6) {
            Text(box.name).font(.system(size: 12.5, weight: .semibold)).lineLimit(1).truncationMode(.middle)
                .fixedSize(horizontal: !tight, vertical: false)
            badge().font(.system(size: 10, weight: .bold)).foregroundStyle(scheme == .dark ? box.color : Color(nsColor: NSColor(box.color).blended(withFraction: 0.45, of: .black) ?? .labelColor))
                .padding(.horizontal, 6).frame(minHeight: 17)
                .background(Capsule().fill(box.color.opacity(0.18)))
                .fixedSize()
        }
        .padding(.horizontal, 6)
    }

    private var header: some View {
        HStack(spacing: 8) {
            Text("Shadow Browser").font(.system(size: 15, weight: .bold))
            Spacer()
            Menu {
                Button("Open control page") { model.openPage(); close() }.disabled(model.panel == nil)
                Divider()
                Button("Quit") { NSApp.terminate(nil) }
            } label: {
                Image(systemName: "gearshape.fill").font(.system(size: 16)).foregroundStyle(.secondary)
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
            .accessibilityLabel("Settings")
            // Escape closes the panel, as the close button did.
            Button("Close", action: close).keyboardShortcut(.cancelAction).buttonStyle(.plain).frame(width: 0, height: 0).opacity(0).accessibilityHidden(true)
        }
    }

    // The logo and the sandbox shown. A click opens its page.
    private var logo: some View {
        let on = model.panel != nil
        return Button { model.openPage(); close() } label: {
            HStack(spacing: 11) {
                Image(systemName: "eye.fill").font(.system(size: 18, weight: .bold)).foregroundStyle(.white)
                    .frame(width: 42, height: 42)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(brand))
                VStack(alignment: .leading, spacing: 1) {
                    Text(panel.name.isEmpty ? "Shadow Browser" : panel.name).font(.system(size: 14, weight: .semibold)).lineLimit(1).truncationMode(.middle)
                    Text(on ? "Sandbox" : "Not available").font(.system(size: 12)).foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                if overLogo && on { Text("Open\u{2026}").font(.system(size: 13)).foregroundStyle(.secondary) }
            }
            .modifier(Sheet(over: overLogo && on))
            .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .disabled(!on)
        .onHover { overLogo = $0 }
        .help("Open the page of this sandbox")
        .accessibilityLabel("Open the page of \(panel.name)")
    }

    private var preview: some View {
        VStack(alignment: .leading, spacing: 9) {
            if model.panels.count > 1 { switcher }
            ZStack {
                Color.primary.opacity(0.06)
                if panel.ready, let shot = model.shot {
                    // Fill the frame from the top, so no black edges show.
                    Image(nsImage: shot).resizable().scaledToFill().frame(width: 294, height: 165, alignment: .top)
                } else if panel.ready {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "eye.slash").font(.title2).foregroundStyle(.tertiary)
                }
            }
            .frame(width: 294, height: 165)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Color.primary.opacity(0.12)))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Live view of the hidden browser: \(panel.title)")
            HStack(spacing: 6) {
                Image(systemName: "globe").font(.system(size: 11))
                Text(panel.ready ? panel.title : "Live view").font(.system(size: 12)).lineLimit(1)
            }
            .foregroundStyle(.secondary)
        }
        .modifier(Sheet())
    }

    private var progress: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 7) {
                Circle().fill(model.panel == nil ? Color.gray : panel.color).frame(width: 8, height: 8).accessibilityHidden(true)
                Text(heading).font(.system(size: 13.5, weight: .semibold))
                Spacer()
                if !panel.task.isEmpty { Text("\(panel.steps) \(panel.steps == 1 ? "step" : "steps"), \(time)").foregroundStyle(.secondary).monospacedDigit().lineLimit(1) }
            }
            Text(subheading).foregroundStyle(.secondary).lineLimit(2).fixedSize(horizontal: false, vertical: true)
            WorkBar(status: panel.status, finished: !panel.task.isEmpty)
            if panel.recent.isEmpty && model.panel != nil {
                Text(working ? "Claude is getting started" : "What Claude does will be listed here.").foregroundStyle(.secondary)
            }
            ForEach(panel.recent) { step in
                HStack(spacing: 7) {
                    icon(step.state).font(.system(size: 13)).frame(width: 16)
                    Text(short(step.text)).lineLimit(1).foregroundStyle(step.state == "running" ? .primary : .secondary)
                }
                .help(step.text)
            }
        }
        .font(.system(size: 12.5))
        .modifier(Sheet())
    }

    // "Open https://site/page" says the page; the site is the same most of the time.
    private func short(_ text: String) -> String {
        guard text.hasPrefix("Open http"), let start = text.range(of: "://")?.upperBound else { return text }
        let address = text[start...]
        guard let slash = address.firstIndex(of: "/"), address[slash...].count > 1 else { return "Open \(address)" }
        return "Open \(address[slash...])"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header.padding(.horizontal, 2).padding(.bottom, 2)
            logo
            preview
            progress

            if !model.problem.isEmpty {
                Text(model.problem).font(.system(size: 12)).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: 8) {
                Button { Task { await model.takeOver(); if model.problem.isEmpty { close() } } } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "hand.point.up.left.fill")
                        Text("Take over")
                    }
                }
                .buttonStyle(CardButton(main: true))
                .disabled(!panel.ready)
                if panel.status == "paused" {
                    Button { Task { await model.act("continue") } } label: { Label("Continue", systemImage: "play.fill") }
                        .buttonStyle(CardButton()).disabled(!panel.ready || !panel.connected)
                } else {
                    Button { Task { await model.act("pause") } } label: { Label("Pause", systemImage: "pause.fill") }
                        .buttonStyle(CardButton()).disabled(panel.status != "running")
                }
            }
            .disabled(model.busy)
        }
        .padding(14)
        .frame(width: 346)
        .background { if glass { Glass() } else { Color(nsColor: .windowBackgroundColor) } }
    }

    @ViewBuilder private func icon(_ state: String) -> some View {
        switch state {
        case "running": Image(systemName: "circle.dotted").foregroundStyle(.blue)
        case "failed": Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
        case "stopped": Image(systemName: "pause.circle.fill").foregroundStyle(.secondary)
        default: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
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

// A card under the eye.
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
    private var anchor: NSPoint? // top middle of the card, set when it opens

    func applicationDidFinishLaunching(_ note: Notification) {
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.image = eyeImage(working: false, on: nil)
        item.button?.target = self
        item.button?.action = #selector(toggle)

        let host = NSHostingController(rootView: PanelView(model: model, close: { [weak self] in self?.close() }))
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
                let top = card.frame.maxY
                let keyFirst = card.isKeyWindow
                model.problem = "A line that makes the card taller"
                try? await Task.sleep(for: .milliseconds(300))
                model.problem = ""
                try? await Task.sleep(for: .milliseconds(300))
                print("keyAtOpen=\(keyFirst) keyLater=\(card.isKeyWindow) front=\(NSWorkspace.shared.frontmostApplication?.localizedName ?? "-")")
                print("window=\(card.windowNumber) topStays=\(card.frame.maxY == top)")
                fflush(stdout)
                try? await Task.sleep(for: .seconds(1.5))
                print("shown=\(card.isVisible) key=\(card.isKeyWindow) size=\(card.frame.size) onScreen=\(screen.contains(card.frame)) gapBelowMenuBar=\(screen.maxY - card.frame.maxY)")
                // Escape, as if pressed in the card.
                if let esc = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: card.windowNumber, context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53) { _ = card.performKeyEquivalent(with: esc) }
                print("closedByEscape=\(!card.isVisible)")
                if card.isVisible { toggle() }
                print("closed=\(!card.isVisible)")
                exit(0)
            }
        }
    }

    // Right under the eye, kept inside the screen. The place is chosen once, when
    // the card opens: the menu bar, and the eye with it, may move or hide later.
    private func place() {
        if anchor == nil {
            guard let button = item.button, let bar = button.window, let screen = bar.screen ?? NSScreen.main else { return }
            let eye = bar.convertToScreen(button.convert(button.bounds, to: nil))
            let area = screen.visibleFrame
            let half = card.frame.width / 2
            // In full screen the visible area runs under the menu bar, so leave room for it.
            let top = min(eye.minY, area.maxY, screen.frame.maxY - NSStatusBar.system.thickness)
            anchor = NSPoint(x: min(max(eye.midX, area.minX + half + 8), area.maxX - half - 8), y: top - 6)
        }
        if let anchor { card.setFrameTopLeftPoint(NSPoint(x: anchor.x - card.frame.width / 2, y: anchor.y)) }
    }

    // While an app is full screen, macOS hides the menu bar as soon as the
    // pointer leaves it, unless a menu is open. This says one is, as menus do.
    private func holdMenuBar(_ on: Bool) {
        let name = "com.apple.HIToolbox.\(on ? "begin" : "end")MenuTrackingNotification"
        DistributedNotificationCenter.default().postNotificationName(.init(name), object: nil, userInfo: nil, deliverImmediately: true)
        item.button?.highlight(on)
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
        anchor = nil
        place()
        card.makeKeyAndOrderFront(nil)
        holdMenuBar(true)
        // The button takes its highlight away again when the click ends.
        DispatchQueue.main.async { [weak self] in if self?.card.isVisible == true { self?.item.button?.highlight(true) } }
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
        if card.isVisible { holdMenuBar(false) }
        model.isOpen = false
        card.orderOut(nil)
        if let clicks { NSEvent.removeMonitor(clicks) }
        clicks = nil
    }

    // Never leave the menu bar held when quitting from the open card.
    func applicationWillTerminate(_ note: Notification) {
        if card.isVisible { holdMenuBar(false) }
    }

    // The card grows and shrinks with its content; keep its top edge in place.
    func windowDidResize(_ note: Notification) {
        if card.isVisible { place() }
        card.invalidateShadow()
    }
}

// "--check <file.png> [pause | continue | dark | hover] [box=<id>]" does that action, draws the panel
// into a picture and quits. It is there to test the panel without clicking.
@MainActor
func check(_ args: [String]) async {
    let model = Model()
    await model.refresh()
    if let box = args.first(where: { $0.hasPrefix("box=") }) { await model.pick(String(box.dropFirst(4))) }
    if args.count > 1, args[1] == "pause" || args[1] == "continue" { await model.act(args[1]) }
    await model.refreshShot()
    let view = NSHostingView(rootView: PanelView(model: model, glass: false, overLogo: args.contains("hover")))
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
