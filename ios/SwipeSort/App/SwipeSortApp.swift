import SwiftUI

@main
struct SwipeSortApp: App {
    @State private var model: AppModel
    @AppStorage(Appearance.storageKey) private var appearance: Appearance = .system

    init() {
        let options = LaunchOptions.current
        let bridge: Bridge = if options.fixture {
            FixtureBridge(signedIn: !options.signedOut)
        } else {
            WebBridge(origin: AppConfig.origin, services: AppConfig.services)
        }
        _model = State(initialValue: AppModel(bridge: bridge, isFixture: options.fixture))
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .preferredColorScheme(appearance.colorScheme)
                .task { model.start() }
        }
    }
}

enum AppConfig {
    /// The site from the build configuration (Info.plist `SwipeSortOrigin`): the local test server
    /// in Debug, staging.swipesort.net in Staging, swipesort.net in Release.
    nonisolated static let origin: URL = {
        let raw = Bundle.main.object(forInfoDictionaryKey: "SwipeSortOrigin") as? String ?? ""
        return URL(string: raw) ?? URL(string: "https://swipesort.net")!
    }()

    /// One set of native services for the bridge page and every visible web screen.
    static let services = NativeServices()
}

/// Launch arguments for UI tests and screenshots (`-uiFixture`, …). Without `-uiFixture` the app
/// talks to the real site and ignores the rest.
struct LaunchOptions {
    var fixture = false
    var signedOut = false
    /// Play opens already dragged this way, for screenshots of the mid-drag states.
    var dragPreview: String?
    /// Opens straight into a screen ("pile", "tiers", "suggested", "play", "quick", "account").
    var screen: String?
    /// The fixture account's dominant hand ("left" or "right").
    var hand: String?

    static let current: LaunchOptions = {
        let args = ProcessInfo.processInfo.arguments
        func value(_ flag: String) -> String? {
            guard let index = args.firstIndex(of: flag), args.indices.contains(index + 1) else { return nil }
            return args[index + 1]
        }
        var options = LaunchOptions()
        options.fixture = args.contains("-uiFixture")
        guard options.fixture else { return options }
        options.signedOut = args.contains("-uiSignedOut")
        options.dragPreview = value("-uiDragPreview")
        options.screen = value("-uiScreen")
        options.hand = value("-uiHand")
        return options
    }()
}

enum Appearance: String, CaseIterable, Identifiable {
    case system, light, dark
    static let storageKey = "appearance"
    var id: String { rawValue }
    var title: String { rawValue.capitalized }
    var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}
