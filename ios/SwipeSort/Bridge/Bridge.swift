import Foundation

/// The app's only source of data and actions (docs/native-bridge.md). `WebBridge` talks to the
/// hidden `/native/bridge` page, which runs the website's own stores; `FixtureBridge` answers from
/// bundled JSON for screenshots, UI tests and work without a server.
protocol Bridge: AnyObject {
    /// The site the bridge page runs on; relative artwork URLs resolve against it.
    var origin: URL? { get }
    /// Pushes from the page (`me`, `shelves`, `shelf`, `sync`) and connection changes.
    var onEvent: ((BridgeEvent) -> Void)? { get set }
    /// Loads the bridge page (or the fixtures). Calls made before it is ready wait for it.
    func start()
    /// One call from the table in "Calls (native → page)".
    func call(_ name: String, _ args: JSON) async throws -> JSON
}

enum BridgeEvent: Sendable {
    /// The page is up (`{type:"ready"}`), or went away and is being reloaded.
    case connection(BridgeConnection)
    case me(Me?)
    case shelves([ShelfSummary])
    case shelf(id: String, view: ShelfView)
    case sync(Provider, SyncStatus)
    case libraryChanged
}

enum BridgeConnection: Sendable, Equatable {
    case connecting
    case ready
    /// The page could not be loaded; it is retried with backoff.
    case offline
}

struct BridgeError: LocalizedError, Sendable {
    /// The page's code (docs/native-bridge.md, "Errors"): `unknown_call`, `bad_request`, `offline`,
    /// `load_failed`, a refused request's code (`unauthorized`, `reauth`, `not_found`, …) or
    /// `failed`; `not_ready` when the page never came up.
    var code: String
    var message: String
    var errorDescription: String? { message }

    static let notReady = BridgeError(code: "not_ready", message: "Couldn't reach SwipeSort.")
}

extension BridgeError {
    /// A failed `callAsyncJavaScript`. The page throws an `Error` whose `name` is its code, so
    /// WebKit's `WKJavaScriptExceptionMessage` reads `<code>: <message>`. Anything else (no page,
    /// a WebKit fault) is `failed`.
    init(javaScript error: Error) {
        let exception = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String
        self.init(exceptionMessage: exception ?? error.localizedDescription)
    }

    init(exceptionMessage text: String) {
        if let colon = text.range(of: ": ") {
            let code = String(text[..<colon.lowerBound])
            if !code.isEmpty, code.allSatisfy({ $0.isLowercase || $0.isNumber || $0 == "_" }) {
                self.init(code: code, message: String(text[colon.upperBound...]))
                return
            }
        }
        self.init(code: "failed", message: text.isEmpty ? "Something went wrong." : text)
    }
}

// MARK: - Typed calls

extension Bridge {
    func me() async throws -> Me? {
        let value = try await call("me", [:])
        return value.isNull ? nil : try value.decode(Me.self)
    }

    func libraryPage(_ query: LibraryQuery) async throws -> LibraryPage {
        try await call("libraryPage", JSON.encode(query)).decode()
    }

    func libraryDetail(unit: Unit, importId: String?, id: Int) async throws -> LibraryDetail {
        var args: [String: JSON] = ["unit": .string(unit.rawValue), "id": .number(Double(id))]
        if let importId { args["importId"] = .string(importId) }
        return try await call("libraryDetail", .object(args)).decode()
    }

    func updateBooks(_ ids: [Int], _ change: BookChange) async throws {
        _ = try await call("updateBooks", ["ids": JSON.encode(ids), "change": JSON.encode(change)])
    }

    func shelves() async throws -> [ShelfSummary] {
        try await call("shelves", ["units": .array(Unit.supported.map { .string($0.rawValue) })]).decode()
    }

    func openShelf(_ id: String) async throws -> ShelfView {
        try await call("openShelf", ["id": .string(id)]).decode()
    }

    func closeShelf(_ id: String) async throws {
        _ = try await call("closeShelf", ["id": .string(id)])
    }

    @discardableResult
    func dispatch(_ id: String, _ action: Action) async throws -> Bool {
        try await call("dispatch", ["id": .string(id), "action": JSON.encode(action)]).bool ?? false
    }

    func startRound(_ id: String, _ request: RoundRequest) async throws {
        _ = try await call("startRound", ["id": .string(id), "request": JSON.encode(request)])
    }

    func quickSkip(_ id: String) async throws {
        _ = try await call("quickSkip", ["id": .string(id)])
    }

    @discardableResult
    func undo(_ id: String, within tier: Tier? = nil) async throws -> Bool {
        try await call("undo", ["id": .string(id), "within": tier.map { .string($0.rawValue) } ?? .null]).bool ?? false
    }

    /// Save or drop the comparisons a conflict set aside.
    func settleAside(_ id: String, keep: Bool) async throws {
        _ = try await call(keep ? "keepAside" : "discardAside", ["id": .string(id)])
    }

    func reloadShelf(_ id: String) async throws {
        _ = try await call("reloadShelf", ["id": .string(id)])
    }

    func sync(_ provider: Provider, start: Bool) async throws {
        _ = try await call("sync", ["provider": .string(provider.rawValue), "start": .bool(start)])
    }

    func signIn(_ provider: Provider) async throws -> AuthOutcome {
        AuthOutcome(rawValue: try await call("signIn", ["provider": .string(provider.rawValue)]).string ?? "") ?? .failed
    }

    func link(_ provider: Provider) async throws -> AuthOutcome {
        AuthOutcome(rawValue: try await call("link", ["provider": .string(provider.rawValue)]).string ?? "") ?? .failed
    }

    /// `"ok"`, `"cancelled"` or an error code.
    func passkey(_ purpose: PasskeyPurpose) async throws -> String {
        try await call("passkey", ["purpose": .string(purpose.rawValue)]).string ?? "failed"
    }

    func signOut() async throws {
        _ = try await call("signOut", [:])
    }

    func setDisplayName(_ name: String?) async throws {
        _ = try await call("setDisplayName", ["name": name.map(JSON.string) ?? .null])
    }

    func setHandedness(_ hand: Handedness) async throws {
        _ = try await call("setHandedness", ["handedness": .string(hand.rawValue)])
    }
}

// MARK: - Pushes

extension BridgeEvent {
    /// Decodes a page message with a push `type`; nil for anything else.
    init?(message: JSON) throws {
        switch message["type"]?.string {
        case "me":
            let me = message["me"] ?? .null
            self = .me(me.isNull ? nil : try me.decode(Me.self))
        case "libraryChanged":
            self = .libraryChanged
        case "shelves":
            self = .shelves(try (message["shelves"] ?? .array([])).decode())
        case "shelf":
            guard let id = message["id"]?.string, let view = message["view"] else { return nil }
            self = .shelf(id: id, view: try view.decode())
        case "sync":
            guard let raw = message["provider"]?.string, let provider = Provider(rawValue: raw) else { return nil }
            let fetched: Int? = if case let .number(n) = message["fetched"] { Int(n) } else { nil }
            self = .sync(provider, SyncStatus(running: message["running"]?.bool ?? false, fetched: fetched, error: message["error"]?.string))
        default:
            return nil
        }
    }
}
