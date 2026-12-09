import Cocoa
import Darwin
import WebKit

private struct StartupPayload: Decodable, Sendable {
    let port: Int
    let token: String
    let status: String?
}

private struct StatusPayload: Decodable, Sendable {
    let title: String
    let level: String
    let language: String?
}

private struct MenuCopy {
    let openDashboard: String
    let refreshNow: String
    let quitApp: String
}

private final class DashboardWebViewController: NSViewController {
    let webView: WKWebView

    init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        self.webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 460, height: 680), configuration: config)
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func loadView() {
        let container = NSView(frame: NSRect(x: 0, y: 0, width: 460, height: 680))
        container.wantsLayer = true
        container.layer?.backgroundColor = NSColor(srgbRed: 0.094, green: 0.094, blue: 0.106, alpha: 1.0).cgColor

        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.setValue(false, forKey: "drawsBackground")
        container.addSubview(webView)

        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            webView.topAnchor.constraint(equalTo: container.topAnchor),
            webView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])

        self.view = container
    }

    func loadDashboard(port: Int, token: String) {
        var components = URLComponents()
        components.scheme = "http"
        components.host = "127.0.0.1"
        components.port = port
        components.path = "/"
        components.queryItems = [URLQueryItem(name: "token", value: token)]
        guard let url = components.url else { return }
        webView.load(URLRequest(url: url))
    }
}

@MainActor
private final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate, NSPopoverDelegate {
    private var statusItem: NSStatusItem!
    private let popover = NSPopover()
    private let webViewController = DashboardWebViewController()
    private lazy var contextMenu: NSMenu = buildContextMenu()
    private var openMenuItem: NSMenuItem?
    private var refreshMenuItem: NSMenuItem?
    private var quitMenuItem: NSMenuItem?
    private var currentLanguage: String = AppDelegate.resolveHostLanguage()

    private var serverProcess: Process?
    private var stdinPipe: Pipe?
    private var stdoutPipe: Pipe?
    private var statusTimer: Timer?

    private var serverPort: Int?
    private var sessionToken: String?
    private var isTerminating = false

    private let urlSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 3.0
        config.timeoutIntervalForResource = 5.0
        return URLSession(configuration: config)
    }()

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupStatusItem()
        setupPopover()
        startSidecar()
    }

    func applicationWillTerminate(_ notification: Notification) {
        isTerminating = true
        statusTimer?.invalidate()
        statusTimer = nil
        terminateSidecar()
    }

    private func setupStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        guard let button = statusItem.button else { return }
        button.title = "Cursor …"
        button.font = NSFont.monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
        button.target = self
        button.action = #selector(handleStatusClick(_:))
        button.sendAction(on: [.leftMouseUp, .rightMouseUp])
    }

    private func setupPopover() {
        popover.contentSize = NSSize(width: 460, height: 680)
        popover.behavior = .transient
        popover.animates = true
        popover.appearance = NSAppearance(named: .darkAqua)
        popover.delegate = self
        popover.contentViewController = webViewController
    }

    private func buildContextMenu() -> NSMenu {
        let menu = NSMenu()
        menu.delegate = self
        let copy = Self.menuCopy(for: currentLanguage)

        let openItem = NSMenuItem(title: copy.openDashboard, action: #selector(openDashboardMenuAction), keyEquivalent: "")
        openItem.target = self
        menu.addItem(openItem)
        self.openMenuItem = openItem

        let refreshItem = NSMenuItem(title: copy.refreshNow, action: #selector(refreshNowMenuAction), keyEquivalent: "r")
        refreshItem.target = self
        menu.addItem(refreshItem)
        self.refreshMenuItem = refreshItem

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: copy.quitApp, action: #selector(quitAppMenuAction), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)
        self.quitMenuItem = quitItem

        return menu
    }

    private func applyMenuLanguage(_ rawLanguage: String?) {
        let resolved = Self.resolveLanguage(rawLanguage)
        guard resolved != currentLanguage else { return }
        currentLanguage = resolved
        let copy = Self.menuCopy(for: resolved)
        openMenuItem?.title = copy.openDashboard
        refreshMenuItem?.title = copy.refreshNow
        quitMenuItem?.title = copy.quitApp
    }

    func popoverDidClose(_ notification: Notification) {
        pollStatus()
    }

    @objc private func handleStatusClick(_ sender: Any?) {
        guard let event = NSApp.currentEvent else {
            togglePopover()
            return
        }
        let isRightClick =
            event.type == .rightMouseUp ||
            (event.type == .leftMouseUp && event.modifierFlags.contains(.control))
        if isRightClick {
            showContextMenu()
        } else {
            togglePopover()
        }
    }

    private func showContextMenu() {
        if popover.isShown {
            popover.performClose(nil)
        }
        guard let button = statusItem.button else { return }
        statusItem.menu = contextMenu
        button.performClick(nil)
        statusItem.menu = nil
    }

    func menuDidClose(_ menu: NSMenu) {
        statusItem.menu = nil
    }

    @objc private func openDashboardMenuAction() {
        openPopover()
    }

    @objc private func refreshNowMenuAction() {
        triggerRefreshCommand()
    }

    @objc private func quitAppMenuAction() {
        NSApp.terminate(nil)
    }

    private func togglePopover() {
        if popover.isShown {
            popover.performClose(nil)
        } else {
            openPopover()
        }
    }

    private func openPopover() {
        guard let button = statusItem.button else { return }
        NSApp.activate(ignoringOtherApps: true)
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        popover.contentViewController?.view.window?.makeKey()
    }

    private func startSidecar() {
        let resourceURL = Bundle.main.resourceURL
        guard let nodePath = locateNodeExecutable(resourceURL: resourceURL),
              let serverURL = locateServerScript(resourceURL: resourceURL) else {
            updateStatusButton(title: "Cursor ⚠", level: "normal")
            return
        }

        let process = Process()
        process.executableURL = URL(fileURLWithPath: nodePath)
        process.arguments = [serverURL.path]

        let stdout = Pipe()
        let stdin = Pipe()
        process.standardOutput = stdout
        process.standardInput = stdin
        process.standardError = FileHandle.nullDevice

        process.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, !self.isTerminating else { return }
                self.updateStatusButton(title: "Cursor ⚠", level: "normal")
            }
        }

        self.serverProcess = process
        self.stdinPipe = stdin
        self.stdoutPipe = stdout

        do {
            try process.run()
        } catch {
            updateStatusButton(title: "Cursor ⚠", level: "normal")
            return
        }

        let readHandle = stdout.fileHandleForReading
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let lineData = Self.readFirstLine(from: readHandle)
            readHandle.readabilityHandler = { handle in
                let chunk = handle.availableData
                if chunk.isEmpty {
                    handle.readabilityHandler = nil
                }
            }
            guard let lineData,
                  let startup = try? JSONDecoder().decode(StartupPayload.self, from: lineData) else {
                DispatchQueue.main.async {
                    self?.updateStatusButton(title: "Cursor ⚠", level: "normal")
                }
                return
            }
            DispatchQueue.main.async {
                self?.onServerReady(port: startup.port, token: startup.token)
            }
        }
    }

    private func onServerReady(port: Int, token: String) {
        serverPort = port
        sessionToken = token
        webViewController.loadDashboard(port: port, token: token)
        pollStatus()
        statusTimer?.invalidate()
        let timer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.pollStatus()
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        statusTimer = timer
    }

    private func pollStatus() {
        guard let port = serverPort, let token = sessionToken else { return }
        var components = URLComponents()
        components.scheme = "http"
        components.host = "127.0.0.1"
        components.port = port
        components.path = "/status"
        components.queryItems = [URLQueryItem(name: "token", value: token)]
        guard let url = components.url else { return }

        urlSession.dataTask(with: url) { [weak self] data, response, error in
            guard error == nil,
                  let http = response as? HTTPURLResponse,
                  http.statusCode == 200,
                  let data,
                  let payload = try? JSONDecoder().decode(StatusPayload.self, from: data) else {
                return
            }
            DispatchQueue.main.async {
                self?.applyMenuLanguage(payload.language)
                self?.updateStatusButton(title: payload.title, level: payload.level)
            }
        }.resume()
    }

    private func triggerRefreshCommand() {
        guard let port = serverPort, let token = sessionToken else { return }
        var components = URLComponents()
        components.scheme = "http"
        components.host = "127.0.0.1"
        components.port = port
        components.path = "/command"
        guard let url = components.url else { return }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(token, forHTTPHeaderField: "X-Session-Token")
        request.httpBody = Data("{\"type\":\"refresh\"}".utf8)

        urlSession.dataTask(with: request) { [weak self] _, _, _ in
            DispatchQueue.main.async {
                self?.pollStatus()
            }
        }.resume()
    }

    private func updateStatusButton(title: String, level: String) {
        guard let button = statusItem.button else { return }
        let font = NSFont.monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
        switch level {
        case "danger":
            button.attributedTitle = NSAttributedString(
                string: title,
                attributes: [
                    .font: font,
                    .foregroundColor: NSColor.systemRed,
                ]
            )
        case "warning":
            button.attributedTitle = NSAttributedString(
                string: title,
                attributes: [
                    .font: font,
                    .foregroundColor: NSColor.systemOrange,
                ]
            )
        default:
            button.attributedTitle = NSAttributedString(
                string: title,
                attributes: [
                    .font: font,
                ]
            )
        }
    }

    private func terminateSidecar() {
        stdoutPipe?.fileHandleForReading.readabilityHandler = nil
        try? stdinPipe?.fileHandleForWriting.close()
        stdinPipe = nil

        guard let process = serverProcess else { return }
        serverProcess = nil

        if process.isRunning {
            let pid = process.processIdentifier
            process.terminate()
            let deadline = Date().addingTimeInterval(0.5)
            while process.isRunning && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.02)
            }
            if process.isRunning && pid > 0 {
                kill(pid, SIGKILL)
            }
        }
    }

    private func locateNodeExecutable(resourceURL: URL?) -> String? {
        let fm = FileManager.default
        var candidates: [String] = []

        if let envNode = ProcessInfo.processInfo.environment["NODE_BIN"], !envNode.isEmpty {
            candidates.append(envNode)
        }

        if let nodePathFile = resourceURL?.appendingPathComponent("node-path.txt"),
           let recorded = try? String(contentsOf: nodePathFile, encoding: .utf8) {
            let trimmed = recorded.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                candidates.append(trimmed)
            }
        }

        candidates.append(contentsOf: [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
        ])

        if let pathEnv = ProcessInfo.processInfo.environment["PATH"] {
            for dir in pathEnv.split(separator: ":") {
                candidates.append(URL(fileURLWithPath: String(dir)).appendingPathComponent("node").path)
            }
        }

        for candidate in candidates where fm.isExecutableFile(atPath: candidate) {
            return candidate
        }
        return nil
    }

    private func locateServerScript(resourceURL: URL?) -> URL? {
        let fm = FileManager.default
        if let bundled = resourceURL?.appendingPathComponent("menubar-server.cjs"),
           fm.fileExists(atPath: bundled.path) {
            return bundled
        }
        let fallback = URL(fileURLWithPath: fm.currentDirectoryPath)
            .appendingPathComponent("dist/menubar-server.cjs")
        if fm.fileExists(atPath: fallback.path) {
            return fallback
        }
        return nil
    }

    private static let menuCopyByLanguage: [String: MenuCopy] = [
        "zh-TW": MenuCopy(openDashboard: "開啟儀表板", refreshNow: "立即刷新", quitApp: "結束 Cursor Usage Monitor"),
        "zh-CN": MenuCopy(openDashboard: "打开仪表板", refreshNow: "立即刷新", quitApp: "退出 Cursor Usage Monitor"),
        "en": MenuCopy(openDashboard: "Open Dashboard", refreshNow: "Refresh Now", quitApp: "Quit Cursor Usage Monitor"),
        "ja": MenuCopy(openDashboard: "ダッシュボードを開く", refreshNow: "今すぐ更新", quitApp: "Cursor Usage Monitor を終了"),
        "ko": MenuCopy(openDashboard: "대시보드 열기", refreshNow: "지금 새로고침", quitApp: "Cursor Usage Monitor 종료"),
        "es": MenuCopy(openDashboard: "Abrir panel", refreshNow: "Actualizar ahora", quitApp: "Salir de Cursor Usage Monitor"),
        "fr": MenuCopy(openDashboard: "Ouvrir le tableau de bord", refreshNow: "Actualiser", quitApp: "Quitter Cursor Usage Monitor"),
        "de": MenuCopy(openDashboard: "Dashboard öffnen", refreshNow: "Jetzt aktualisieren", quitApp: "Cursor Usage Monitor beenden"),
        "pt-BR": MenuCopy(openDashboard: "Abrir painel", refreshNow: "Atualizar agora", quitApp: "Sair do Cursor Usage Monitor"),
        "ru": MenuCopy(openDashboard: "Открыть панель", refreshNow: "Обновить сейчас", quitApp: "Завершить Cursor Usage Monitor"),
    ]

    private static func menuCopy(for language: String) -> MenuCopy {
        menuCopyByLanguage[language] ?? menuCopyByLanguage["en"]!
    }

    private static func resolveHostLanguage() -> String {
        let preferred = Locale.preferredLanguages.first ?? Locale.current.identifier
        return resolveLanguage(preferred)
    }

    private static func resolveLanguage(_ raw: String?) -> String {
        guard let raw else { return "en" }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return "en" }
        let normalized = trimmed.lowercased()
            .replacingOccurrences(of: "_", with: "-")
            .split(separator: ".")
            .first
            .map(String.init) ?? ""
        if normalized.hasPrefix("zh") {
            if normalized.hasPrefix("zh-tw")
                || normalized.hasPrefix("zh-hk")
                || normalized.hasPrefix("zh-mo")
                || normalized.contains("-hant") {
                return "zh-TW"
            }
            return "zh-CN"
        }
        if normalized.hasPrefix("ja") { return "ja" }
        if normalized.hasPrefix("ko") { return "ko" }
        if normalized.hasPrefix("es") { return "es" }
        if normalized.hasPrefix("fr") { return "fr" }
        if normalized.hasPrefix("de") { return "de" }
        if normalized.hasPrefix("pt") { return "pt-BR" }
        if normalized.hasPrefix("ru") { return "ru" }
        return "en"
    }

    private nonisolated static func readFirstLine(from handle: FileHandle) -> Data? {
        var buffer = Data()
        while true {
            let chunk = handle.availableData
            if chunk.isEmpty {
                return buffer.isEmpty ? nil : buffer
            }
            if let newlineIndex = chunk.firstIndex(of: 0x0A) {
                buffer.append(chunk[..<newlineIndex])
                return buffer
            }
            buffer.append(chunk)
            if buffer.count > 16_384 {
                return buffer
            }
        }
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.accessory)
    app.run()
}
