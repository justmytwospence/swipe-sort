import XCTest

/// The Debug app against the local test server, end to end through the real bridge page: sign in
/// with the stub Hardcover in the system sheet, wait for the import, play a session on "All read",
/// tier something, check through a second session on the server that it all landed, then Trakt
/// posters, an embedded web screen, and choices made while the server is down.
///
/// Needs `PORT=3111 pnpm test:app` running in the web checkout (stub Hardcover and Trakt, a
/// throwaway database) and is skipped unless `SWIPESORT_LIVE=1` reaches the test runner:
///
///     TEST_RUNNER_SWIPESORT_LIVE=1 TEST_RUNNER_SWIPESORT_SERVER_PID=<test:app pid> \
///       xcodebuild test -project ios/SwipeSort.xcodeproj -scheme SwipeSort \
///       -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:SwipeSortUITests/LiveTests
///
/// If something else has port 3111, use another one for both: `TEST_RUNNER_SWIPESORT_ORIGIN=http://localhost:3112`
/// in the environment and `SWIPESORT_ORIGIN=http://localhost:3112` as an xcodebuild setting.
///
/// `SWIPESORT_SERVER_PID` (the pid test:app prints) lets the offline test take the app server down
/// (SIGUSR1) and bring it back (SIGUSR2); without it that test is skipped.
@MainActor
final class LiveTests: XCTestCase {
    private var app: XCUIApplication!
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUp() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["SWIPESORT_LIVE"] == "1", "Live tests run against PORT=3111 pnpm test:app with SWIPESORT_LIVE=1")
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-appearance", "light"]
    }

    // MARK: Tests (alphabetical order is run order; each starts from wherever the last left off)

    /// Sign in with Hardcover, wait for "All read", play ten pairs, see them counted, tier the top
    /// item S, and find the choices and the tier on the server.
    func test1SignInPlayAndTier() async throws {
        app.launch()
        try signOutIfNeeded()
        try signIn(.hardcover)

        let pile = try waitForPile("All read", timeout: 90)
        snapshot("live-01-piles")
        pile.tap()
        XCTAssertTrue(app.buttons["compare"].waitForExistence(timeout: 20))
        // Real covers from Open Library on the ranking rows.
        await settle(3)
        snapshot("live-02-pile")

        app.buttons["compare"].tap()
        XCTAssertTrue(element("card-a").waitForExistence(timeout: 20))
        await settle(2)
        snapshot("live-03-play")
        // Compare starts a new session, counted from zero, with no end.
        XCTAssertEqual(progress, "0 done")
        let moves: [CGVector] = [CGVector(dx: -190, dy: 0), CGVector(dx: 190, dy: 0)]
        var swiped = 0
        for index in 0..<10 {
            XCTAssertTrue(element("card-a").waitForExistence(timeout: 10), "pair \(index + 1) never arrived")
            let start = progress
            swipe(moves[index % 2])
            swiped += 1
            try await waitFor { self.progress != start }
        }
        XCTAssertEqual(progress, "10 done")
        XCTAssertTrue(element("card-a").waitForExistence(timeout: 10), "the session keeps going")
        await settle(1.5)
        snapshot("live-04-ten-done")
        app.buttons["play-close"].tap()

        // Ranking, then Tiers: put the first ranked item in S.
        XCTAssertTrue(app.buttons["compare"].waitForExistence(timeout: 10))
        await settle(1)
        snapshot("live-05-ranking")
        app.buttons["Tiers"].tap()
        let tile = app.descendants(matching: .any).matching(identifier: "tier-tile").firstMatch
        XCTAssertTrue(tile.waitForExistence(timeout: 10))
        let tiered = tile.label.components(separatedBy: ",").first ?? ""
        tile.tap()
        let highestTier = app.buttons["tier-S"].firstMatch
        XCTAssertTrue(highestTier.waitForExistence(timeout: 10))
        highestTier.tap()
        await settle(1.5)
        snapshot("live-06-tiers")
        let label = "\(tiered), tier S"
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch.waitForExistence(timeout: 5))

        // What the server has, through a second sign-in as the same reader.
        let server = try await Server.signedIn()
        let id = try await server.pileID(named: "All read")
        try await waitFor(timeout: 15) {
            let shelf = try await server.shelf(id)
            return shelf.judgments >= swiped && shelf.tiers.values.contains("S")
        }
        let shelf = try await server.shelf(id)
        XCTAssertGreaterThanOrEqual(shelf.judgments, swiped)
        XCTAssertEqual(shelf.tiers.filter { $0.value == "S" }.count, 1, "one item tiered S: \(shelf.tiers)")
    }

    /// The pile's Insights tab is the site's page in a web view, signed in and without the web's
    /// own chrome (no rail, tab bar or page title).
    func test2InsightsIsEmbedded() async throws {
        app.launch()
        let pile = try waitForPile("All read", timeout: 30)
        pile.tap()
        XCTAssertTrue(app.buttons["Insights"].waitForExistence(timeout: 10))
        app.buttons["Insights"].tap()
        let web = app.webViews["web-screen"]
        XCTAssertTrue(web.waitForExistence(timeout: 15))
        // Charts still render in the web view, but the app owns the controls.
        XCTAssertTrue(app.buttons["insights-chart"].waitForExistence(timeout: 30), "no native chart menu")
        XCTAssertFalse(web.buttons["Previous chart"].exists)
        await settle(2)
        snapshot("live-07-insights")
        // None of the web's own chrome: rail or tab bar, the pile's header and its view tabs.
        for link in ["Piles", "Library", "Account"] {
            XCTAssertFalse(web.links[link].exists, "the web's \(link) link is showing")
        }
        for button in ["Compare", "Ranking", "Tiers", "Excluded", "Share"] {
            XCTAssertFalse(web.buttons[button].exists, "the web's \(button) button is showing")
        }
    }

    /// Connect Trakt from Account, import, make a movie pile, and see its posters, which come from
    /// the site's `/api/artwork/<id>` with the session cookie.
    func test3TraktPosters() async throws {
        app.launch()
        // Linking needs a recent sign-in (the server answers `reauth` otherwise).
        try signOutIfNeeded()
        try signIn(.hardcover)
        _ = try waitForPile("All read", timeout: 30)
        openTab("Account")
        let connect = app.buttons["Connect Trakt"]
        if connect.waitForExistence(timeout: 5) {
            connect.tap()
            try approveSystemSignIn()
        }
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH '@test-watcher'")).firstMatch.waitForExistence(timeout: 60), "Trakt never connected")
        snapshot("live-08-account")
        let server = try await Server.signedIn()
        // The import runs in the bridge page; wait for its movies.
        try await waitFor(timeout: 90) { try await server.movieCount() >= 8 }
        if try await server.pileID(named: "Films", required: false) == nil {
            try await server.createMoviePile(named: "Films")
        }

        openTab("Piles")
        // Pull to refresh: the pile was made by the other session.
        let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25))
        top.press(forDuration: 0.1, thenDragTo: top.withOffset(CGVector(dx: 0, dy: 400)), withVelocity: 600, thenHoldForDuration: 0.5)
        let films = try waitForPile("Films", timeout: 30)
        await settle(3)
        snapshot("live-09-piles-films")
        films.tap()
        XCTAssertTrue(app.buttons["compare"].waitForExistence(timeout: 20))
        await settle(3)
        snapshot("live-10-films-ranking")
        app.buttons["compare"].tap()
        XCTAssertTrue(element("card-a").waitForExistence(timeout: 20))
        await settle(3)
        snapshot("live-11-films-play")
        app.buttons["play-close"].tap()
    }

    /// Choices made while the server is down stay on screen, queue in the page and land when it is
    /// back.
    func test4OfflineChoicesFlush() async throws {
        guard let raw = ProcessInfo.processInfo.environment["SWIPESORT_SERVER_PID"], let pid = Int32(raw) else {
            throw XCTSkip("Set SWIPESORT_SERVER_PID to test:app's pid to take the server down")
        }
        app.launch()
        let pile = try waitForPile("All read", timeout: 30)
        let server = try await Server.signedIn()
        let id = try await server.pileID(named: "All read")
        let before = try await server.shelf(id).judgments

        pile.tap()
        XCTAssertTrue(app.buttons["compare"].waitForExistence(timeout: 20))
        app.buttons["compare"].tap()
        XCTAssertTrue(element("card-a").waitForExistence(timeout: 20))
        await settle(1.5)

        // Down: SIGUSR1 stops the app server; the database and the session stay.
        XCTAssertEqual(kill(pid, SIGUSR1), 0, "could not signal test:app (\(pid))")
        try await waitFor(timeout: 20) { await !Server.isUp() }
        var made = 0
        for index in 0..<4 {
            XCTAssertTrue(element("card-a").waitForExistence(timeout: 10), "offline pair \(index + 1) never arrived")
            let start = progress
            swipe(CGVector(dx: index.isMultiple(of: 2) ? -190 : 190, dy: 0))
            try await waitFor(timeout: 10) { self.progress != start }
            made += 1
        }
        snapshot("live-12-offline-play")

        // Back up: the page retries every few seconds and the queue drains.
        XCTAssertEqual(kill(pid, SIGUSR2), 0)
        try await waitFor(timeout: 60) { await Server.isUp() }
        let again = try await Server.signedIn()
        try await waitFor(timeout: 60) { try await again.shelf(id).judgments >= before + made }
        let after = try await again.shelf(id).judgments
        XCTAssertGreaterThanOrEqual(after, before + made)
        // Still a pair to answer, not an empty round.
        let tie = app.buttons["play-tie"]
        try await waitFor(timeout: 10) { tie.exists && tie.isEnabled }
        await settle(1)
        snapshot("live-13-back-online")
    }

    /// The passkey call path up to the system sheet. The simulator has no passkey provider, so it
    /// ends in the sheet or an error; either way the app must stay usable.
    func test5PasskeyReachesTheSystem() async throws {
        app.launch()
        try signOutIfNeeded(confirm: true)
        app.buttons["signin-passkey"].tap()
        await settle(4)
        snapshot("live-14-passkey")
        // Whatever the system shows, dismiss it and the welcome screen is back.
        if app.alerts.firstMatch.exists { app.alerts.firstMatch.buttons.firstMatch.tap() }
        let cancel = springboard.buttons["Cancel"]
        if cancel.exists { cancel.tap() }
        await settle(2)
        if app.alerts.firstMatch.exists { app.alerts.firstMatch.buttons.firstMatch.tap() }
        XCTAssertTrue(app.buttons["signin-passkey"].waitForExistence(timeout: 10))
        try signIn(.hardcover)
        _ = try waitForPile("All read", timeout: 60)
    }

    /// A native Library selection arrives in the embedded editor without shared session storage.
    func test6LibraryAndEditor() async throws {
        app.launch()
        if app.buttons["Continue with Hardcover"].waitForExistence(timeout: 3) { try signIn(.hardcover) }
        _ = try waitForPile("All read", timeout: 60)
        openTab("Library")
        let cards = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'library-item-'"))
        XCTAssertTrue(cards.firstMatch.waitForExistence(timeout: 30))
        app.buttons["library-select"].tap()
        cards.element(boundBy: 0).tap()
        cards.element(boundBy: 1).tap()
        app.buttons["library-make-pile"].tap()
        let save = app.buttons["editor-save"]
        XCTAssertTrue(save.waitForExistence(timeout: 30), "native editor toolbar did not connect")
        let count = element("editor-count")
        XCTAssertTrue(count.waitForExistence(timeout: 10))
        XCTAssertTrue(count.label.contains("2 books"), "both selected books reached the draft: \(count.label)")
        // The covers are on the page, with the picks kept through a search and a scroll.
        let web = app.webViews["web-screen"]
        XCTAssertFalse(app.buttons["editor-preview"].exists)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        let field = web.textFields["Search books"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText("kindred")
        // WebKit reports a pressed-or-not button as a switch.
        let kindred = web.switches.matching(NSPredicate(format: "label BEGINSWITH 'Kindred'")).firstMatch
        XCTAssertTrue(kindred.waitForExistence(timeout: 10))
        snapshot("live-15-editor-by-hand")
        kindred.tap()
        try await waitFor { count.label.contains("3 books") }
        web.buttons["Clear search"].tap()
        web.swipeUp()
        await settle(1)
        XCTAssertTrue(count.label.contains("3 books"), "scrolling picks nothing: \(count.label)")
        snapshot("live-15-editor-scrolled")
        save.tap()
        let more = app.buttons["pile-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 30), "saved pile did not open natively")
        more.tap()
        app.buttons["Edit Pile"].tap()
        XCTAssertTrue(save.waitForExistence(timeout: 30))
        snapshot("live-16-edit-pile")
        app.buttons["Cancel"].firstMatch.tap()
        app.buttons["Insights"].tap()
        let charts = app.buttons["insights-chart"]
        XCTAssertTrue(charts.waitForExistence(timeout: 30))
        charts.tap()
        app.buttons["Uncertainty"].tap()
        charts.tap()
        app.buttons["About This Chart"].tap()
        XCTAssertTrue(web.buttons["Close"].waitForExistence(timeout: 10) || web.buttons["Done"].exists)
    }

    /// The pile's Share opens the site's share dialog, and nothing of the web's pile behind it.
    func test7ShareOpensTheDialog() async throws {
        app.launch()
        if app.buttons["Continue with Hardcover"].waitForExistence(timeout: 3) { try signIn(.hardcover) }
        let pile = try waitForPile("All read", timeout: 60)
        pile.tap()
        let more = app.buttons["pile-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 20))
        more.tap()
        app.buttons["Share"].firstMatch.tap()
        let web = app.webViews["web-screen"]
        XCTAssertTrue(web.staticTexts["Exact preview"].waitForExistence(timeout: 30), "the share dialog never opened")
        await settle(1)
        snapshot("live-17-share")
        web.buttons["Close"].firstMatch.tap()
        let reopen = web.buttons["Open sharing"]
        XCTAssertTrue(reopen.waitForExistence(timeout: 10))
        reopen.tap()
        XCTAssertTrue(web.staticTexts["Exact preview"].waitForExistence(timeout: 10))
    }

    // MARK: Steps

    private enum Provider: String { case hardcover = "Hardcover", trakt = "Trakt" }

    private func signOutIfNeeded(confirm: Bool = true) throws {
        let welcome = app.buttons["Continue with Hardcover"]
        let account = app.tabBars.buttons["Account"].firstMatch
        let appeared = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in welcome.exists || account.exists }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [appeared], timeout: 30), .completed, "neither the welcome screen nor the tabs appeared")
        guard !welcome.exists else { return }
        account.tap()
        let signOut = app.buttons["sign-out"]
        if !signOut.waitForExistence(timeout: 3) { app.swipeUp() }
        signOut.tap()
        app.buttons["Sign Out"].firstMatch.tap()
        XCTAssertTrue(welcome.waitForExistence(timeout: 15))
    }

    private func signIn(_ provider: Provider) throws {
        app.buttons["Continue with \(provider.rawValue)"].tap()
        try approveSystemSignIn()
    }

    /// `ASWebAuthenticationSession` asks first ("… Wants to Use "localhost" to Sign In"); the stub
    /// provider then approves at once and the sheet closes itself.
    private func approveSystemSignIn() throws {
        let proceed = springboard.buttons["Continue"]
        XCTAssertTrue(proceed.waitForExistence(timeout: 15), "the system sign-in prompt never appeared")
        proceed.tap()
    }

    /// Taps a tab (the tab bar never minimizes, so it is always there to tap).
    private func openTab(_ name: String) {
        let tab = app.tabBars.buttons[name].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 10), "no \(name) tab")
        if !tab.isSelected { tab.tap() }
    }

    /// The pile card whose label starts with `name`.
    private func waitForPile(_ name: String, timeout: TimeInterval) throws -> XCUIElement {
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: timeout), "no tabs")
        openTab("Piles")
        let card = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'pile-' AND label BEGINSWITH %@", name)).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: timeout), "no \(name) pile")
        return card
    }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private var progress: String {
        element("play-progress").label
    }

    private func swipe(_ offset: CGVector) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(offset), withVelocity: 900, thenHoldForDuration: 0.12)
    }

    private func settle(_ seconds: TimeInterval) async {
        try? await Task.sleep(for: .seconds(seconds))
    }

    private func snapshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func waitFor(timeout: TimeInterval = 10, _ condition: () async throws -> Bool) async throws {
        let deadline = Date.now.addingTimeInterval(timeout)
        while Date.now < deadline {
            if (try? await condition()) == true { return }
            try await Task.sleep(for: .milliseconds(250))
        }
        XCTFail("timed out after \(timeout)s")
        throw XCTSkip("timed out")
    }
}

// MARK: - The server, from a second session

/// A session of its own on the test server, signed in through the stub Hardcover, which always
/// answers with the same reader, so it is the app's account.
private struct Server {
    static let origin = URL(string: ProcessInfo.processInfo.environment["SWIPESORT_ORIGIN"] ?? "http://localhost:3111")!
    let session: URLSession

    struct Shelf {
        var judgments: Int
        var tiers: [String: String]
    }

    static func isUp() async -> Bool {
        var request = URLRequest(url: origin.appending(path: "native/bridge"))
        request.timeoutInterval = 3
        let response = try? await URLSession(configuration: .ephemeral).data(for: request).1
        return (response as? HTTPURLResponse)?.statusCode == 200
    }

    static func signedIn() async throws -> Server {
        let session = URLSession(configuration: .ephemeral)
        // start -> stub authorize -> callback (sets the session cookie) -> the site.
        let (_, response) = try await session.data(from: origin.appending(path: "api/auth/start"))
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let server = Server(session: session)
        _ = try await server.get("api/me")
        return server
    }

    func get(_ path: String) async throws -> [String: Any] {
        let (data, response) = try await session.data(from: URL(string: path, relativeTo: Self.origin)!.absoluteURL)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw URLError(.badServerResponse, userInfo: [NSLocalizedDescriptionKey: "GET \(path): \((response as? HTTPURLResponse)?.statusCode ?? 0)"])
        }
        return try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
    }

    func post(_ path: String, _ body: [String: Any]) async throws -> [String: Any] {
        var request = URLRequest(url: Self.origin.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.setValue(Self.origin.absoluteString, forHTTPHeaderField: "origin")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await session.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) else {
            throw URLError(.badServerResponse, userInfo: [NSLocalizedDescriptionKey: "POST \(path): \(String(decoding: data, as: UTF8.self))"])
        }
        return try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
    }

    func pileID(named name: String, required: Bool = true) async throws -> String? {
        let shelves = try await get("api/shelves")["shelves"] as? [[String: Any]] ?? []
        let id = shelves.first { $0["name"] as? String == name }?["id"] as? String
        if required, id == nil { throw URLError(.fileDoesNotExist, userInfo: [NSLocalizedDescriptionKey: "no pile named \(name)"]) }
        return id
    }

    func pileID(named name: String) async throws -> String {
        try await pileID(named: name, required: true)!
    }

    /// Judgments as the server has them, and the tiers its events leave (last one wins).
    func shelf(_ id: String) async throws -> Shelf {
        let events = try await get("api/shelves/\(id)")["events"] as? [[String: Any]] ?? []
        var shelf = Shelf(judgments: 0, tiers: [:])
        for event in events {
            guard let action = event["action"] as? [String: Any] else { continue }
            switch action["t"] as? String {
            case "judge":
                shelf.judgments += 1
            case "tier":
                for key in action["keys"] as? [String] ?? [] { shelf.tiers[key] = action["tier"] as? String }
            default:
                break
            }
        }
        shelf.tiers = shelf.tiers.filter { !$0.value.isEmpty }
        return shelf
    }

    func movieCount() async throws -> Int {
        (try await get("api/library?unit=movie")["items"] as? [Any])?.count ?? 0
    }

    func createMoviePile(named name: String) async throws {
        let config: [String: Any] = [
            "rule": ["kind": "group", "mode": "all", "children": []],
            "membership": ["mode": "live"],
            "include": [], "omit": [],
            "grouping": ["series": "individual", "seriesOverrides": [:], "seriesChoice": [:], "custom": []],
            "seed": ["kind": "fresh"],
            "topN": NSNull(),
            "unit": "movie",
        ]
        _ = try await post("api/shelves", ["name": name, "question": "Which movie did you like more?", "config": config])
    }
}
