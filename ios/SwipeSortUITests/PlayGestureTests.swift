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

    /// A long press on a card opens that item's actions; Skip for This Round answers nothing but
    /// moves on. The close button follows the dominant hand.
    func testItemActionsAndHandedness() {
        let right = launch(screen: "play")
        let card = right.descendants(matching: .any)["card-b"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        settle(1)
        let close = right.buttons["play-close"].firstMatch
        XCTAssertGreaterThan(close.frame.midX, right.frame.midX, "right-handed: close on the right")
        let before = progress(right)

        card.press(forDuration: 1.2)
        XCTAssertTrue(right.buttons["Set Tier"].waitForExistence(timeout: 3))
        XCTAssertTrue(right.buttons["Exclude from Pile"].exists)
        right.buttons["Details"].tap()
        XCTAssertTrue(right.staticTexts["Rank"].waitForExistence(timeout: 3))
        right.swipeDown(velocity: .fast)
        settle(1)
        XCTAssertEqual(progress(right), before, "Details answers nothing")

        right.descendants(matching: .any)["card-a"].firstMatch.press(forDuration: 1.2)
        XCTAssertTrue(right.buttons["Skip for This Round"].waitForExistence(timeout: 3))
        right.buttons["Skip for This Round"].tap()
        settle(1)
        XCTAssertNotEqual(progress(right), before, "skipping one side moves on")

        let left = launch(screen: "play", hand: "left")
        XCTAssertTrue(left.descendants(matching: .any)["card-a"].firstMatch.waitForExistence(timeout: 5))
        settle(1)
        XCTAssertLessThan(left.buttons["play-close"].firstMatch.frame.midX, left.frame.midX, "left-handed: close on the left")
    }

    /// Tiers: Quick Tier is on the board, a tap on a cover gives it a tier, a letter starts a round
    /// within that tier, and closing it comes back to the board. On a pile, search never covers the
    /// Ranking / Tiers / Insights switch.
    func testTierRoundAndSearch() {
        let app = launch(screen: "tiers")
        XCTAssertTrue(app.buttons["quick-tier"].waitForExistence(timeout: 5))
        settle(1)
        let cover = app.descendants(matching: .any).matching(identifier: "tier-tile").firstMatch
        XCTAssertTrue(cover.exists)
        cover.tap()
        XCTAssertTrue(app.buttons["Tier S"].waitForExistence(timeout: 3))
        app.buttons["Tier S"].tap()
        settle(1)
        XCTAssertFalse(app.buttons["Tier S"].exists, "choosing a tier closes the picker")

        let letter = app.buttons["compare-tier-A"]
        XCTAssertTrue(letter.waitForExistence(timeout: 3))
        letter.tap()
        XCTAssertTrue(app.descendants(matching: .any)["play-scope"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["card-a"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["play-close"].firstMatch.tap()
        XCTAssertTrue(app.buttons["quick-tier"].waitForExistence(timeout: 5), "back on the board")

        let pile = launch(screen: "pile")
        let section = pile.descendants(matching: .any)["pile-section"].firstMatch
        XCTAssertTrue(section.waitForExistence(timeout: 5))
        settle(1)
        let nav = pile.navigationBars["Fiction"]
        XCTAssertTrue(nav.exists)
        let search = pile.buttons["Search"].firstMatch
        XCTAssertTrue(search.exists)
        XCTAssertFalse(section.frame.intersects(search.frame), "search overlaps the view switch")
        XCTAssertLessThanOrEqual(nav.frame.maxY, section.frame.minY, "the view switch overlaps the title")
        pile.swipeUp()
        XCTAssertTrue(nav.exists)
        XCTAssertFalse(section.frame.intersects(search.frame), "search overlaps after scrolling")
        XCTAssertLessThanOrEqual(nav.frame.maxY, section.frame.minY)
        section.buttons["Tiers"].tap()
        XCTAssertTrue(pile.buttons["quick-tier"].waitForExistence(timeout: 5))
        section.buttons["Ranking"].tap()
        XCTAssertTrue(pile.buttons["Search"].firstMatch.waitForExistence(timeout: 5))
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
