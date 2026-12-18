import XCTest

/// The comparison gesture end to end on fixtures: swipes past the threshold commit (left, right,
/// up to skip, down to tie), a short drag springs back, and a tap chooses.
final class PlayGestureTests: FixtureTestCase {
    func testSwipesCommitAndShortDragsSpringBack() {
        let app = launch(screen: "play")
        XCTAssertTrue(app.descendants(matching: .any)["card-a"].firstMatch.waitForExistence(timeout: 5))
        settle(1)
        XCTAssertEqual(progress(app), "4 of 10")

        // Not far enough: springs back, nothing recorded.
        drag(app, dx: -60, dy: 0)
        settle(0.8)
        XCTAssertEqual(progress(app), "4 of 10")

        drag(app, dx: -190, dy: 0)
        settle(0.8)
        XCTAssertEqual(progress(app), "5 of 10")

        drag(app, dx: 190, dy: 0)
        settle(0.8)
        XCTAssertEqual(progress(app), "6 of 10")

        drag(app, dx: 0, dy: -230)
        settle(0.8)
        XCTAssertEqual(progress(app), "7 of 10")

        drag(app, dx: 0, dy: 230)
        settle(0.8)
        XCTAssertEqual(progress(app), "8 of 10")

        app.descendants(matching: .any)["card-b"].firstMatch.tap()
        settle(0.8)
        XCTAssertEqual(progress(app), "9 of 10")

        app.buttons["play-undo"].tap()
        settle(0.8)
        XCTAssertEqual(progress(app), "8 of 10")
    }

    /// Drives a whole round slowly, for the screen recording (`xcrun simctl io … recordVideo`).
    func testRecordRound() {
        let app = launch(screen: "play")
        XCTAssertTrue(app.descendants(matching: .any)["card-a"].firstMatch.waitForExistence(timeout: 5))
        settle(2.5)
        let moves: [(CGFloat, CGFloat)] = [(-60, 0), (-200, 6), (210, -8), (0, -240), (-190, 10), (0, 220), (200, 4), (-210, -6)]
        for (dx, dy) in moves {
            drag(app, dx: dx, dy: dy, velocity: 420)
            settle(1.1)
        }
        XCTAssertTrue(app.buttons["recap-another"].waitForExistence(timeout: 5))
        settle(3)
    }
}
