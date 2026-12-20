import XCTest

/// Launching the app on fixtures (`-uiFixture`, docs/native-bridge.md "Fixtures") and saving
/// screenshots as attachments that outlive the run (`xcresulttool export attachments`).
@MainActor
class FixtureTestCase: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    /// Launches on fixtures. `screen` opens straight into a screen; `drag` poses Play mid-drag.
    @discardableResult
    func launch(appearance: String = "light", screen: String? = nil, drag: String? = nil, signedOut: Bool = false, largeText: Bool = false, hand: String? = nil, largeLibrary: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        var args = ["-uiFixture", "-appearance", appearance]
        if let screen { args += ["-uiScreen", screen] }
        if let drag { args += ["-uiDragPreview", drag] }
        if signedOut { args.append("-uiSignedOut") }
        if let hand { args += ["-uiHand", hand] }
        if largeLibrary { args.append("-uiLargeLibrary") }
        if largeText { args += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
        app.launchArguments = args
        app.launch()
        return app
    }

    /// Waits for animations and cover art to settle.
    func settle(_ seconds: TimeInterval = 2.5) {
        let done = expectation(description: "settle")
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { done.fulfill() }
        wait(for: [done], timeout: seconds + 5)
    }

    func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// A drag across the middle of the card area, held still before release so the release
    /// velocity does not carry it further than `dx`, `dy`.
    func drag(_ app: XCUIApplication, dx: CGFloat, dy: CGFloat, velocity: XCUIGestureVelocity = 900) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55))
        let end = start.withOffset(CGVector(dx: dx, dy: dy))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: velocity, thenHoldForDuration: 0.12)
    }

    func progress(_ app: XCUIApplication) -> String {
        app.descendants(matching: .any)["play-progress"].firstMatch.label
    }
}
