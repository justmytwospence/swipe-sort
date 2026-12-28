import XCTest

/// The comparison gesture end to end on fixtures: swipes past the threshold commit (left, right,
/// up to skip, down to tie), a short drag springs back, and a tap chooses.
final class PlayGestureTests: FixtureTestCase {
    func testSwipesCommitAndShortDragsSpringBack() {
        let app = launch(screen: "play")
        XCTAssertTrue(app.descendants(matching: .any)["card-a"].firstMatch.waitForExistence(timeout: 5))
        settle(1)
        XCTAssertEqual(progress(app), "0 done")

        // Not far enough: springs back, nothing recorded.
        drag(app, dx: -60, dy: 0)
        settle(0.8)
        XCTAssertEqual(progress(app), "0 done")

        drag(app, dx: -190, dy: 0)
        settle(0.8)
        XCTAssertEqual(progress(app), "1 done")

        drag(app, dx: 190, dy: 0)
        settle(0.8)
        XCTAssertEqual(progress(app), "2 done")

        drag(app, dx: 0, dy: -230)
        settle(0.8)
        XCTAssertEqual(progress(app), "3 done")

        drag(app, dx: 0, dy: 230)
        settle(0.8)
        XCTAssertEqual(progress(app), "4 done")

        app.descendants(matching: .any)["card-b"].firstMatch.tap()
        settle(0.8)
        XCTAssertEqual(progress(app), "5 done")

        app.buttons["play-undo"].tap()
        settle(0.8)
        XCTAssertEqual(progress(app), "4 done")
    }

    /// A long press on a card opens that item's actions; Skip for This Session answers nothing but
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
        XCTAssertTrue(right.buttons["Skip for This Session"].waitForExistence(timeout: 3))
        right.buttons["Skip for This Session"].tap()
        settle(1)
        XCTAssertNotEqual(progress(right), before, "skipping one side moves on")

        let left = launch(screen: "play", hand: "left")
        XCTAssertTrue(left.descendants(matching: .any)["card-a"].firstMatch.waitForExistence(timeout: 5))
        settle(1)
        XCTAssertLessThan(left.buttons["play-close"].firstMatch.frame.midX, left.frame.midX, "left-handed: close on the left")
    }

    /// A ranked row's menu moves it without dragging: to the bottom, then to a place by number.
    func testMoveInRanking() {
        let app = launch(screen: "pile")
        let rows = app.descendants(matching: .any).matching(identifier: "rank-row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 5))
        settle(1)
        let first = rows.element(boundBy: 0).label
        let second = rows.element(boundBy: 1).label
        func name(_ label: String) -> String { label.components(separatedBy: ",").dropFirst().first?.trimmingCharacters(in: .whitespaces) ?? label }
        rows.element(boundBy: 0).press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Move in Ranking"].waitForExistence(timeout: 3))
        app.buttons["Move in Ranking"].tap()
        app.buttons["To Bottom"].tap()
        settle(1)
        XCTAssertEqual(name(rows.element(boundBy: 0).label), name(second), "the next one is first now (was \(name(first)))")

        rows.element(boundBy: 0).press(forDuration: 1.2)
        app.buttons["Move in Ranking"].tap()
        app.buttons["To Position…"].tap()
        let field = app.alerts.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 3))
        field.tap()
        field.typeText(XCUIKeyboardKey.delete.rawValue + "3")
        app.buttons["Move"].tap()
        settle(1)
        XCTAssertEqual(name(rows.element(boundBy: 2).label), name(second))
    }

    /// Tiers: Quick Tier is on the board, every tier and the untiered tray are on screen together, a
    /// tap on a cover then on a tier gives it that tier and picks up the next untiered one, a letter starts a round
    /// within that tier, and closing it comes back to the board. On a pile, search never covers the
    /// Ranking / Tiers / Insights switch.
    func testTierRoundAndSearch() {
        let app = launch(screen: "tiers")
        XCTAssertTrue(app.buttons["quick-tier"].waitForExistence(timeout: 5))
        settle(1)
        let untiered = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'tier-tile' AND label ENDSWITH 'no tier'"))
        let first = untiered.firstMatch
        XCTAssertTrue(first.isHittable, "the tray is on screen")
        XCTAssertTrue(app.buttons["compare-tier-F"].isHittable, "every tier is on screen with the tray")
        XCTAssertLessThan(app.buttons["compare-tier-F"].frame.maxY, first.frame.minY)
        let name = first.label.components(separatedBy: ",").first ?? ""
        first.tap()
        XCTAssertTrue(app.buttons["tier-S"].waitForExistence(timeout: 3))
        app.buttons["tier-S"].tap()
        settle(1)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "\(name), tier S")).firstMatch.exists)
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "\(name), no tier")).firstMatch.exists, "it left the tray")
        XCTAssertTrue(app.buttons["tier-S"].exists, "the next untiered cover is picked up")
        untiered.element(matching: NSPredicate(format: "selected == true")).tap()
        settle(0.5)
        XCTAssertFalse(app.buttons["tier-S"].exists, "a second tap puts it down")

        let letter = app.buttons["compare-tier-A"]
        XCTAssertTrue(letter.waitForExistence(timeout: 3))
        letter.tap()
        XCTAssertTrue(app.descendants(matching: .any)["play-scope"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["card-a"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["play-tie"].tap()
        settle(1)
        app.buttons["play-close"].firstMatch.tap()
        XCTAssertTrue(app.buttons["quick-tier"].waitForExistence(timeout: 5), "back on the board")
        // Its order by comparisons is offered, never applied on its own.
        let close = app.buttons["sorted-close"]
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        close.tap()
        XCTAssertFalse(app.buttons["sorted-close"].waitForExistence(timeout: 1))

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

    /// Drives a session slowly, for the screen recording (`xcrun simctl io … recordVideo`).
    /// Quick tier moves on as soon as a tier is tapped, and taps in a row land on successive items.
    func testQuickTierAdvancesOnTap() {
        let app = launch(screen: "quick")
        let card = { app.descendants(matching: .any)["quick-card"].firstMatch }
        XCTAssertTrue(card().waitForExistence(timeout: 5))
        settle(1)
        var before = card().label
        app.buttons["tier-B"].firstMatch.tap()
        settle(0.5)
        XCTAssertNotEqual(card().label, before, "a tier tap advances")
        for _ in 0..<2 {
            before = card().label
            app.buttons["tier-C"].firstMatch.tap()
            settle(0.5)
            XCTAssertNotEqual(card().label, before, "each tap lands on the next item")
        }
    }

    func testRecordRound() {
        let app = launch(screen: "play")
        XCTAssertTrue(app.descendants(matching: .any)["card-a"].firstMatch.waitForExistence(timeout: 5))
        settle(2.5)
        let moves: [(CGFloat, CGFloat)] = [(-60, 0), (-200, 6), (210, -8), (0, -240), (-190, 10), (0, 220), (200, 4), (-210, -6)]
        for (dx, dy) in moves {
            drag(app, dx: dx, dy: dy, velocity: 420)
            settle(1.1)
        }
        // Compare starts a new session: seven of the eight commit (the first springs back), and it keeps going.
        XCTAssertEqual(progress(app), "7 done")
        XCTAssertTrue(app.descendants(matching: .any)["card-a"].firstMatch.exists)
        settle(3)
    }
}
