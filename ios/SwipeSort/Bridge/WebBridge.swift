import Network
import OSLog
import WebKit

/// The bridge to the site: one hidden `WKWebView` on `<origin>/native/bridge`, which runs the
/// website's stores (engine worker, offline queue, cookies, passkeys) and answers the calls in
/// docs/native-bridge.md. The view lives in the window at one point square (`BridgeHost`) so
/// WebKit never throttles it and the passkey sheet has somewhere to present from.
final class WebBridge: NSObject, Bridge {
    let origin: URL?
    var onEvent: ((BridgeEvent) -> Void)?
    let webView: WKWebView
    private let services: NativeServices

    private var ready = false
    private var waiters: [UUID: CheckedContinuation<Void, Error>] = [:]
    private var failures = 0
    private var retry: Task<Void, Never>?
    private var readyTimeout: Task<Void, Never>?
    private let path = NWPathMonitor()

    init(origin: URL, services: NativeServices) {
        self.origin = origin
        self.services = services
        let handler = MessageProxy()
        webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: WebConfiguration.make(handler: handler))
        super.init()
        handler.target = self
        webView.navigationDelegate = self
        webView.isUserInteractionEnabled = false
        webView.isInspectable = true
        // Back online: try at once instead of waiting out the backoff.
        path.pathUpdateHandler = { [weak self] update in
            guard update.status == .satisfied else { return }
            Task { @MainActor in self?.reconnectIfOffline() }
        }
        path.start(queue: .main)
    }

    /// Loads the bridge page; again (as "Try Again" does) when it is not up.
    func start() {
        guard !ready else { return }
        load()
    }

    // MARK: Calls

    func call(_ name: String, _ args: JSON) async throws -> JSON {
        try await waitUntilReady()
        // The page throws `{code, message}`; catch it in the page so the code survives the trip.
        let script = """
        try { return { ok: await window.swipesortBridge.call(name, args) } }
        catch (e) { return { error: { code: String((e && e.code) || "error"), message: String((e && e.message) || e) } } }
        """
        let raw: Any?
        do {
            raw = try await webView.callAsyncJavaScript(script, arguments: ["name": name, "args": args.foundation], in: nil, contentWorld: .page)
        } catch {
            throw BridgeError(code: "bridge", message: error.localizedDescription)
        }
        let result = JSON(foundation: raw)
        if let error = result["error"], case .object = error {
            throw BridgeError(code: error["code"]?.string ?? "error", message: error["message"]?.string ?? "Something went wrong.")
        }
        return result["ok"] ?? .null
    }

    private func waitUntilReady() async throws {
        if ready { return }
        let id = UUID()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            waiters[id] = continuation
            // A call never waits more than 20 seconds for the page.
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(20))
                self?.waiters.removeValue(forKey: id)?.resume(throwing: BridgeError.notReady)
            }
        }
    }

    // MARK: Page lifecycle

    private func load() {
        retry?.cancel()
        onEvent?(.connection(.connecting))
        guard let origin else { return }
        webView.load(URLRequest(url: origin.appending(path: "native/bridge")))
        // A page that loads but never says ready is as good as down.
        readyTimeout?.cancel()
        readyTimeout = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(15))
            guard let self, !Task.isCancelled, !self.ready else { return }
            self.failed()
        }
    }

    fileprivate func pageReady() {
        readyTimeout?.cancel()
        failures = 0
        ready = true
        onEvent?(.connection(.ready))
        let pending = waiters
        waiters.removeAll()
        for continuation in pending.values { continuation.resume() }
    }

    /// Reload with backoff: 1, 2, 4, 8, 16, then every 30 seconds.
    private func failed() {
        ready = false
        readyTimeout?.cancel()
        failures += 1
        onEvent?(.connection(.offline))
        let delay = min(30, pow(2, Double(failures - 1)))
        retry?.cancel()
        retry = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            self?.load()
        }
    }

    private func reconnectIfOffline() {
        guard !ready, failures > 0 else { return }
        load()
    }

    // MARK: Messages

    fileprivate func receive(_ body: JSON) async -> JSON {
        if body["type"]?.string == "ready" {
            pageReady()
            return .null
        }
        do {
            if let event = try BridgeEvent(message: body) {
                onEvent?(event)
                return .null
            }
        } catch {
            Logger(subsystem: "net.swipesort.app", category: "bridge").error("Could not decode a \(body["type"]?.string ?? "?", privacy: .public) push: \(error, privacy: .public)")
            return .null
        }
        return await services.handle(body) ?? .null
    }
}

extension WebBridge: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        if let http = navigationResponse.response as? HTTPURLResponse, http.statusCode >= 400, navigationResponse.isForMainFrame {
            failed()
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { failed() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { failed() }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        failed()
    }
}

/// `WKUserContentController` retains its handlers; this keeps it from retaining the bridge.
final class MessageProxy: NSObject, WKScriptMessageHandlerWithReply {
    weak var target: WebBridge?
    /// For visible web screens, which only use the native services.
    weak var services: NativeServices?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        let body = JSON(foundation: message.body)
        if let target {
            return (await target.receive(body).foundation, nil)
        }
        if let services, let reply = await services.handle(body) {
            return (reply.foundation, nil)
        }
        return (NSNull(), nil)
    }
}

/// The configuration every web view in the app shares: the default (persistent) data store, so the
/// bridge and the visible web screens have one set of cookies, the app's user-agent suffix, and the
/// `swipesort` message handler.
enum WebConfiguration {
    static var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }

    /// Appended after WebKit's own `Mobile/…` token, which `applicationNameForUserAgent` replaces.
    static var applicationName: String { "Mobile/15E148 SwipeSortApp/\(version) (ios)" }

    static func make(handler: WKScriptMessageHandlerWithReply) -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.applicationNameForUserAgent = applicationName
        config.allowsInlineMediaPlayback = true
        config.userContentController.addScriptMessageHandler(handler, contentWorld: .page, name: "swipesort")
        return config
    }
}
