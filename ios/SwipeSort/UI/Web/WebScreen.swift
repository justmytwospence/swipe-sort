import SafariServices
import SwiftUI
import WebKit

/// A page of the site the app does not draw natively (Insights, the pile editor, New pile,
/// Library, account details, Methodology, Privacy). It shares the bridge's cookies and user agent,
/// so it is signed in and gets `data-shell="native"` (no web rail, tab bar or page titles); links
/// off the site open in Safari.
struct WebScreen: UIViewRepresentable {
    var path: String
    @Environment(AppModel.self) private var model
    @AppStorage(Appearance.storageKey) private var appearance: Appearance = .system

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let proxy = MessageProxy()
        proxy.services = AppConfig.services
        let webView = WKWebView(frame: .zero, configuration: WebConfiguration.make(handler: proxy))
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.isInspectable = true
        webView.accessibilityIdentifier = "web-screen"
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        context.coordinator.origin = model.bridge.origin
        if let url = url { webView.load(URLRequest(url: url)) }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        webView.overrideUserInterfaceStyle = switch appearance {
        case .system: .unspecified
        case .light: .light
        case .dark: .dark
        }
    }

    private var url: URL? {
        guard let origin = model.bridge.origin else { return nil }
        var components = URLComponents(url: origin.appending(path: path), resolvingAgainstBaseURL: false)
        let query = path.split(separator: "?", maxSplits: 1).dropFirst().first.map(String.init)
        components?.path = String(path.split(separator: "?").first ?? "")
        components?.query = [query, "embed=1"].compactMap { $0 }.joined(separator: "&")
        return components?.url
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var origin: URL?

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url, action.targetFrame?.isMainFrame ?? true else { return .allow }
            if url.host == origin?.host || url.scheme == "about" || url.scheme == "blob" { return .allow }
            // Off the site: Safari, not this view.
            if url.scheme == "https" || url.scheme == "http" {
                await UIApplication.shared.open(url)
            }
            return .cancel
        }

        // `target=_blank` links: same rule.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url {
                if url.host == origin?.host { webView.load(URLRequest(url: url)) } else { UIApplication.shared.open(url) }
            }
            return nil
        }
    }
}

/// A web screen to present as a sheet.
struct WebDestination: Identifiable, Hashable {
    var title: String
    var path: String
    var id: String { path }
}

/// A web screen in a sheet with a title and a close button. Fixture mode has no site, so it shows
/// where the page would be instead.
struct WebSheet: View {
    var destination: WebDestination
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            WebPage(path: destination.path, title: destination.title)
                .navigationTitle(destination.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(role: .close) { dismiss() }
                    }
                }
        }
        .presentationDetents([.large])
    }
}

/// `WebScreen`, or a placeholder when there is no site (fixtures).
struct WebPage: View {
    var path: String
    var title: String
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.bridge.origin == nil {
            ContentUnavailableView {
                Label(title, systemImage: "safari")
            } description: {
                Text("This screen comes from swipesort.net (\(path)). Fixture mode has no site to load it from.")
            }
        } else {
            WebScreen(path: path)
                .ignoresSafeArea(edges: .bottom)
        }
    }
}

/// The Library tab: the site's library page under a native large title.
struct LibraryView: View {
    var body: some View {
        NavigationStack {
            WebPage(path: "/library", title: "Library")
                .navigationTitle("Library")
        }
    }
}
