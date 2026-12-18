import AuthenticationServices
import UIKit

/// What web pages ask the app to do (docs/native-bridge.md, "Native services"): haptics, the
/// share sheet and the system browser sign-in sheet. Both the bridge page and the visible web
/// screens send these.
final class NativeServices {
    /// Called with `"light"` or `"dark"` when a page reports its resolved theme.
    var onTheme: ((String) -> Void)?
    private var session: ASWebAuthenticationSession?
    private let anchor = PresentationAnchor()

    /// The reply for a service message, or nil when the message is not a service.
    func handle(_ message: JSON) async -> JSON? {
        switch message["type"]?.string {
        case "haptic":
            Haptics.play(message["kind"]?.string ?? "select")
            return .null
        case "share":
            return .string(await share(title: message["title"]?.string, text: message["text"]?.string, url: message["url"]?.string))
        case "authSession":
            return await authSession(url: message["url"]?.string, scheme: message["scheme"]?.string)
        case "theme":
            if let theme = message["theme"]?.string { onTheme?(theme) }
            return .null
        default:
            return nil
        }
    }

    // MARK: Share

    func share(title: String?, text: String?, url: String?) async -> String {
        var items: [Any] = []
        if let text, !text.isEmpty { items.append(text) }
        if let url, let link = URL(string: url) { items.append(link) }
        guard !items.isEmpty, let presenter = UIApplication.shared.topViewController else { return "cancelled" }
        return await withCheckedContinuation { continuation in
            let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
            if let title { sheet.title = title }
            sheet.completionWithItemsHandler = { _, completed, _, _ in
                continuation.resume(returning: completed ? "shared" : "cancelled")
            }
            presenter.present(sheet, animated: true)
        }
    }

    // MARK: Sign in through the system browser

    /// Runs `url` in an `ASWebAuthenticationSession` until the site redirects to
    /// `<scheme>://auth?…`. Hardcover and Trakt refuse embedded web views (docs/platforms.md).
    func authSession(url raw: String?, scheme: String?) async -> JSON {
        guard let raw, let url = URL(string: raw), url.scheme == "https" || url.host == "127.0.0.1" || url.host == "localhost",
              let scheme = scheme ?? Self.appScheme else {
            return ["cancelled": true]
        }
        session?.cancel()
        return await withCheckedContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callback: .customScheme(scheme)) { [weak self] callback, _ in
                Task { @MainActor in
                    self?.session = nil
                    if let callback {
                        continuation.resume(returning: ["url": .string(callback.absoluteString)])
                    } else {
                        continuation.resume(returning: ["cancelled": true])
                    }
                }
            }
            // Share Safari's cookies, so someone already signed in to the provider is not asked again.
            session.prefersEphemeralWebBrowserSession = false
            session.presentationContextProvider = anchor
            self.session = session
            if !session.start() {
                self.session = nil
                continuation.resume(returning: ["cancelled": true])
            }
        }
    }

    /// The first URL scheme the app registers (CFBundleURLTypes): `swipesort` or `swipesort-staging`.
    static var appScheme: String? {
        let types = Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]]
        return (types?.first?["CFBundleURLSchemes"] as? [String])?.first
    }
}

private final class PresentationAnchor: NSObject, ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        if let window = UIApplication.shared.keyWindow { return window }
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else {
            preconditionFailure("Sign-in needs a window scene to present from")
        }
        return UIWindow(windowScene: scene)
    }
}

extension UIApplication {
    var keyWindow: UIWindow? {
        connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first { $0.isKeyWindow }
    }

    /// The view controller on top, to present the share sheet from.
    var topViewController: UIViewController? {
        var top = keyWindow?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }
}

/// Haptics for the web's kinds (`select`, `success`, `warning`, `impact`).
enum Haptics {
    static func play(_ kind: String) {
        switch kind {
        case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
        case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
        case "impact": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        default: UISelectionFeedbackGenerator().selectionChanged()
        }
    }
}
