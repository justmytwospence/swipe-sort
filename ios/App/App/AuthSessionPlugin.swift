import AuthenticationServices
import Capacitor
import UIKit

/// `Capacitor.Plugins.AuthSession.open({ url, scheme? })`: signs in through the system browser.
///
/// Hardcover and Trakt refuse embedded web views, so the site's sign-in and link flows run in an
/// `ASWebAuthenticationSession` (docs/platforms.md, "Native layer"). The server ends them by
/// redirecting to `<scheme>://auth?code=…` (or `?error=…`); the session catches that redirect and
/// this call resolves `{ url }` with it. The scheme defaults to the app's own URL scheme
/// (`swipesort` or `swipesort-staging`, from Info.plist). Backing out rejects with code `cancelled`.
@objc(AuthSessionPlugin)
public class AuthSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AuthSessionPlugin"
    public let jsName = "AuthSession"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise)
    ]

    /// The running session; ASWebAuthenticationSession must be kept alive until it completes.
    private var session: ASWebAuthenticationSession?
    private let anchor = PresentationAnchor()

    /// The first URL scheme the app registers (CFBundleURLTypes).
    static var appScheme: String? {
        let types = Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]]
        return (types?.first?["CFBundleURLSchemes"] as? [String])?.first
    }

    @objc func open(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw), url.scheme == "https" else {
            call.reject("open needs an https url", "invalid")
            return
        }
        guard let scheme = call.getString("scheme") ?? Self.appScheme else {
            call.reject("The app has no URL scheme to return to", "invalid")
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            // One sheet at a time: a second tap while one is up replaces it.
            self.session?.cancel()
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { [weak self] callback, error in
                self?.session = nil
                if let callback {
                    call.resolve(["url": callback.absoluteString])
                } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    call.reject("Sign-in was cancelled", "cancelled")
                } else {
                    call.reject(error?.localizedDescription ?? "Sign-in failed", "failed", error)
                }
            }
            // Share Safari's cookies, so someone already signed in to the provider is not asked again.
            session.prefersEphemeralWebBrowserSession = false
            self.anchor.window = self.bridge?.viewController?.view.window
            session.presentationContextProvider = self.anchor
            self.session = session
            if !session.start() {
                self.session = nil
                call.reject("Couldn't open the sign-in sheet", "failed")
            }
        }
    }
}

/// Presents the sheet over the app's window.
private final class PresentationAnchor: NSObject, ASWebAuthenticationPresentationContextProviding {
    weak var window: UIWindow?

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window ?? ASPresentationAnchor()
    }
}
