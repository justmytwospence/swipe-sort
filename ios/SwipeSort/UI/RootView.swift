import SwiftUI
import WebKit

/// Signed out: the welcome screen. Signed in: Piles, Library and Account tabs, with "Continue"
/// above the tab bar. Play is a full-screen cover over all of it, zooming out of whatever opened it.
struct RootView: View {
    @Environment(AppModel.self) private var model
    @Namespace private var transitions
    @State private var tab: AppTab = .piles

    enum AppTab: Hashable { case piles, library, account }

    var body: some View {
        @Bindable var model = model
        ZStack {
            switch model.phase {
            case .launching:
                LaunchView()
            case .signedOut:
                WelcomeView()
                    .transition(.opacity)
            case .signedIn:
                tabs
                    .transition(.opacity)
            }
        }
        .animation(.smooth(duration: 0.35), value: model.phase)
        // Whoever signs in next starts on Piles, not on the Account tab the last one signed out from.
        .onChange(of: model.phase) { _, phase in
            if phase == .signedOut { tab = .piles }
        }
        .environment(\.transitions, transitions)
        .fullScreenCover(item: $model.play) { session in
            PlayView(session: session)
                .navigationTransition(.zoom(sourceID: session.sourceID, in: transitions))
        }
        .alert("SwipeSort", isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.notice ?? "")
        }
        .background {
            if let web = model.bridge as? WebBridge {
                BridgeHost(webView: web.webView)
                    .frame(width: 1, height: 1)
                    .opacity(0.01)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .onOpenURL { url in open(url) }
        .task(id: model.shelvesLoaded) {
            guard model.shelvesLoaded, LaunchOptions.current.screen != nil else { return }
            // After the tab view has faded in, so the fixture navigation starts with a visible stack.
            try? await Task.sleep(for: .seconds(0.6))
            route(LaunchOptions.current.screen)
        }
    }

    private var tabs: some View {
        TabView(selection: $tab) {
            Tab("Piles", systemImage: "square.stack.fill", value: .piles) {
                PilesView()
            }
            Tab("Library", systemImage: "books.vertical.fill", value: .library) {
                LibraryView(onConnection: { provider in
                    model.requestedConnection = provider
                    tab = .account
                }, onOpenPile: { tab = .piles })
            }
            Tab("Account", systemImage: "person.crop.circle.fill", value: .account) {
                AccountView()
            }
        }
        // Both bars stay full size while scrolling, like a podcast app's mini player over its tabs.
        .tabBarMinimizeBehavior(.never)
        // Not over a pile, which has its own Compare.
        .modifier(ContinueAccessoryModifier(enabled: model.recentShelf != nil && !model.editorPresented && (tab != .piles || model.pilesPath.isEmpty) && (tab != .library || !model.libraryHidesContinue)))
    }

    /// Universal links (`https://<host>/s/<id>`) open the pile.
    private func open(_ url: URL) {
        guard url.scheme == "https", url.host == AppConfig.origin.host else { return }
        let parts = url.pathComponents
        if parts.count >= 3, parts[1] == "s" {
            tab = .piles
            model.pilesPath = [parts[2]]
        }
    }

    /// Fixture screenshots open straight into a screen.
    private func route(_ screen: String?) {
        guard let screen, model.shelvesLoaded, let first = model.shelves.first else { return }
        switch screen {
        case "account": tab = .account
        case "library": tab = .library
        case "pile", "tiers", "suggested": model.pilesPath = [first.id]
        case "movies":
            if let films = model.shelves.first(where: { $0.unit == .movie }) { model.pilesPath = [films.id] }
        case "play": model.startPlay(first.id, from: "continue")
        case "quick": model.startPlay(first.id, mode: .quick, from: "continue")
        default: break
        }
    }
}

// MARK: - Continue

private struct ContinueAccessoryModifier: ViewModifier {
    var enabled: Bool

    func body(content: Content) -> some View {
        if #available(iOS 26.1, *) {
            content.tabViewBottomAccessory(isEnabled: enabled) { ContinueAccessory() }
        } else {
            content.tabViewBottomAccessory {
                if enabled { ContinueAccessory() }
            }
        }
    }
}

/// "Continue · <pile>" above the tab bar: one tap back into comparing the most recent pile.
private struct ContinueAccessory: View {
    @Environment(AppModel.self) private var model
    @Environment(\.transitions) private var transitions
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement

    var body: some View {
        if let shelf = model.recentShelf {
            Button {
                model.startPlay(shelf.id, from: "continue")
            } label: {
                HStack(spacing: 10) {
                    if let first = shelf.top.first {
                        CoverView(entity: first, cornerRadius: 3)
                            .frame(height: 30)
                    }
                    VStack(alignment: .leading, spacing: 0) {
                        Text("Continue")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text(shelf.name)
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    Image(systemName: "play.fill")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.tint)
                        .padding(.trailing, 4)
                }
                .padding(.horizontal, placement == .inline ? 8 : 14)
                .contentShape(.rect)
                // Like the tab bar's own labels, the accessory stops growing at the largest sizes.
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            }
            .buttonStyle(.plain)
            .transitionSource("continue", in: transitions)
            .accessibilityLabel("Continue comparing \(shelf.name)")
            .accessibilityIdentifier("continue")
        }
    }
}

// MARK: - Launch

/// Before the bridge says who is signed in: the launch screen's colour, then a spinner, or a way
/// to retry when the site can't be reached.
private struct LaunchView: View {
    @Environment(AppModel.self) private var model
    @State private var showSpinner = false

    var body: some View {
        ZStack {
            Color(.launchBackground).ignoresSafeArea()
            if model.connection == .offline || model.accountOffline {
                ContentUnavailableView {
                    Label("Can't reach SwipeSort", systemImage: "wifi.slash")
                } description: {
                    Text("Check your connection. SwipeSort will keep trying.")
                } actions: {
                    Button("Try Again") { model.retry() }
                        .buttonStyle(.glass)
                }
            } else if showSpinner {
                ProgressView()
                    .controlSize(.large)
            }
        }
        .task {
            try? await Task.sleep(for: .seconds(0.6))
            showSpinner = true
        }
    }
}

/// Puts the bridge's web view in the window at one point, so WebKit keeps it running at full speed
/// and the passkey sheet can present from it.
private struct BridgeHost: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

// MARK: - Environment

extension EnvironmentValues {
    /// The namespace zoom transitions share (pile cards into piles, buttons into Play).
    @Entry var transitions: Namespace.ID? = nil
}

extension View {
    /// `matchedTransitionSource` when there is a namespace to match in.
    @ViewBuilder
    func transitionSource(_ id: String, in namespace: Namespace.ID?) -> some View {
        if let namespace {
            matchedTransitionSource(id: id, in: namespace)
        } else {
            self
        }
    }
}
