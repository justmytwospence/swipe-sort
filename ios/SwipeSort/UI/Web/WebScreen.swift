import SafariServices
import SwiftUI
import WebKit

/// A page of the site the app does not draw natively (Insights, the pile editor, New pile,
/// Library, account details, Methodology, Privacy). It shares the bridge's cookies and user agent,
/// so it is signed in and gets `data-shell="native"` (no web rail, tab bar or page titles); links
/// off the site open in Safari.
struct WebScreen: UIViewRepresentable {
    var path: String
    var controls: WebControls? = nil
    @Environment(AppModel.self) private var model
    @AppStorage(Appearance.storageKey) private var appearance: Appearance = .system

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let proxy = MessageProxy()
        proxy.services = AppConfig.services
        proxy.controls = controls
        proxy.origin = model.bridge.origin
        let webView = WKWebView(frame: .zero, configuration: WebConfiguration.make(handler: proxy))
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.isInspectable = true
        webView.accessibilityIdentifier = "web-screen"
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        context.coordinator.origin = model.bridge.origin
        context.coordinator.controls = controls
        controls?.view = webView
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
        weak var controls: WebControls?

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            controls?.reset()
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url, action.targetFrame?.isMainFrame ?? true else { return .allow }
            if origin.map({ WebControls.sameOrigin(url, $0) }) == true || url.scheme == "about" || url.scheme == "blob" { return .allow }
            // Off the site: Safari, not this view.
            if url.scheme == "https" || url.scheme == "http" {
                await UIApplication.shared.open(url)
            }
            return .cancel
        }

        // `target=_blank` links: same rule.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url {
                if origin.map({ WebControls.sameOrigin(url, $0) }) == true { webView.load(URLRequest(url: url)) } else if url.scheme == "https" || url.scheme == "http" { UIApplication.shared.open(url) }
            }
            return nil
        }
    }
}

/// A web screen to present as a sheet.
struct WebDestination: Identifiable, Hashable {
    var title: String
    var path: String
    var selection: [Int] = []
    var id: String { path }
}

/// A web screen in a sheet. Editor actions are native only when the page accepts the contract.
struct WebSheet: View {
    var destination: WebDestination
    var onEditorComplete: ((Bool, String) -> Void)? = nil
    @State private var controls = WebControls()
    @Environment(\.dismiss) private var dismiss
    @Environment(AppModel.self) private var model

    private var isEditor: Bool {
        let path = destination.path.split(separator: "?").first
        return path == "/new" || path?.hasSuffix("/edit") == true
    }

    var body: some View {
        NavigationStack {
            WebPage(path: destination.path, title: destination.title, controls: controls)
                .navigationTitle(controls.state?.edit == false ? "New Pile" : destination.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if let state = controls.state, state.surface == .editor {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(role: .cancel) { dismiss() } label: {
                                Label("Cancel", systemImage: "xmark").labelStyle(.iconOnly)
                            }
                            .disabled(state.saving == true)
                        }
                        ToolbarItem(placement: .confirmationAction) {
                            Button(role: .confirm) { controls.send("save") } label: {
                                if state.saving == true { ProgressView() }
                                else { Image(systemName: "checkmark") }
                            }
                            .disabled(state.saving == true || state.modal)
                            .accessibilityLabel(state.edit == true ? "Save Changes" : "Create Pile")
                            .accessibilityIdentifier("editor-save")
                        }
                        if state.edit == true {
                            ToolbarItem(placement: .topBarTrailing) {
                                Menu("More", systemImage: "ellipsis") {
                                    Button("Duplicate with a New Question") { controls.send("duplicate") }
                                    Button("Delete Pile", role: .destructive) { controls.send("delete") }
                                }
                                .disabled(state.saving == true || state.modal)
                            }
                        }
                        ToolbarItem(placement: .bottomBar) {
                            Text("\(state.count ?? 0) \(state.summary ?? "")")
                                .font(.subheadline.monospacedDigit())
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .accessibilityIdentifier("editor-count")
                        }
                        .sharedBackgroundVisibility(.hidden)
                        if state.preview == true {
                            ToolbarSpacer(.flexible, placement: .bottomBar)
                            ToolbarItem(placement: .bottomBar) {
                                Button("Preview", systemImage: "eye") { controls.send("preview") }
                                    .disabled(state.saving == true || state.modal)
                                    .accessibilityIdentifier("editor-preview")
                            }
                        }
                    } else {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button(role: .close) { dismiss() }
                        }
                    }
                }
        }
        .onAppear {
            if isEditor { model.editorPresented = true }
            controls.selection = destination.selection
            controls.selectionPath = destination.path
            controls.completion = { deleted, id in
                onEditorComplete?(deleted, id)
                dismiss()
            }
        }
        .onDisappear {
            if isEditor { model.editorPresented = false }
            controls.completion = nil
            controls.selection = []
            controls.selectionPath = nil
            controls.reset()
        }
        .presentationDetents([.large])
    }
}

/// Apply editor results after the sheet is gone, not during the dismissal transition.
struct PileEditorSheet: ViewModifier {
    @Binding var item: WebDestination?
    var onOpenPile: () -> Void = {}
    @Environment(AppModel.self) private var model
    @State private var result: (deleted: Bool, id: String)?

    func body(content: Content) -> some View {
        content.sheet(item: $item, onDismiss: complete) { destination in
            WebSheet(destination: destination) { deleted, id in result = (deleted, id) }
        }
    }

    private func complete() {
        guard let outcome = result else { return }
        result = nil
        Task {
            await model.refreshShelves()
            if outcome.deleted { model.pilesPath.removeAll { $0 == outcome.id } }
            else if model.pilesPath.last == outcome.id { await model.reload(outcome.id) }
            else {
                model.editorOpenedPile = outcome.id
                model.pilesPath = [outcome.id]
                onOpenPile()
            }
        }
    }
}

/// `WebScreen`, or a placeholder when there is no site (fixtures).
struct WebPage: View {
    var path: String
    var title: String
    var controls: WebControls? = nil
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.bridge.origin == nil {
            ContentUnavailableView {
                Label(title, systemImage: "safari")
            } description: {
                Text("This screen comes from swipesort.net (\(path)). Fixture mode has no site to load it from.")
            }
        } else {
            WebScreen(path: path, controls: controls)
                .id(path)
                .ignoresSafeArea(edges: controls?.state == nil ? .bottom : [])
        }
    }
}
