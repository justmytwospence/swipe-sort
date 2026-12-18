import Capacitor
import UIKit
import WebKit

/// Capacitor's web view controller with the few things the site cannot do for itself
/// (docs/platforms.md, "Native layer"): the AuthSession plugin, swipe-back, a background that
/// matches the theme before the first paint, universal links, and an offline page only when the
/// site really could not be reached.
final class SwipeSortViewController: CAPBridgeViewController {
    private let navigationFilter = NavigationErrorFilter()
    private var universalLinks: NSObjectProtocol?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(AuthSessionPlugin())
        guard let webView else { return }

        // Edge swipe goes back (and forward) through the web view's history.
        webView.allowsBackForwardNavigationGestures = true

        // The theme's page colour (Assets: LaunchBackground) rather than system white or black.
        let background = UIColor(named: "LaunchBackground") ?? .systemBackground
        webView.backgroundColor = background
        webView.scrollView.backgroundColor = background

        // Capacitor shows the offline page (server.errorPath) on any failed load, including a load
        // the next one cancelled. Pass on only real network failures.
        navigationFilter.target = webView.navigationDelegate
        webView.navigationDelegate = navigationFilter

        // The offline page's "Try again" goes back to the site, which it cannot know by itself.
        if let server = bridge?.config.serverURL.absoluteString,
           let data = try? JSONSerialization.data(withJSONObject: server, options: .fragmentsAllowed),
           let literal = String(data: data, encoding: .utf8) {
            let script = WKUserScript(source: "window.SwipeSortServerURL = \(literal);", injectionTime: .atDocumentStart, forMainFrameOnly: true)
            webView.configuration.userContentController.addUserScript(script)
        }

        // A universal link (https://<host>/…) opens that page in the shell.
        universalLinks = NotificationCenter.default.addObserver(forName: .capacitorOpenUniversalLink, object: nil, queue: .main) { [weak self] note in
            guard let self, let url = (note.object as? [String: Any])?["url"] as? URL,
                  url.scheme == "https", url.host == self.bridge?.config.serverURL.host else { return }
            self.webView?.load(URLRequest(url: url))
        }
    }

    deinit {
        if let universalLinks { NotificationCenter.default.removeObserver(universalLinks) }
    }
}

/// Sits in front of Capacitor's navigation delegate and forwards everything except failures that
/// are not about the network (a navigation cancelled by the next one, a download, a policy change).
private final class NavigationErrorFilter: NSObject, WKNavigationDelegate {
    weak var target: WKNavigationDelegate?

    override func responds(to aSelector: Selector!) -> Bool {
        super.responds(to: aSelector) || ((target as? NSObject)?.responds(to: aSelector) ?? false)
    }

    override func forwardingTarget(for aSelector: Selector!) -> Any? {
        target
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if Self.isUnreachable(error) { target?.webView?(webView, didFail: navigation, withError: error) }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if Self.isUnreachable(error) { target?.webView?(webView, didFailProvisionalNavigation: navigation, withError: error) }
    }

    private static func isUnreachable(_ error: Error) -> Bool {
        let error = error as NSError
        return error.domain == NSURLErrorDomain && error.code != NSURLErrorCancelled
    }
}
