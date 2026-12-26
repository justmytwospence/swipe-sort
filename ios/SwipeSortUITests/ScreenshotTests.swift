import XCTest

/// Every screen on fixtures, light and dark, plus Piles, Play, Ranking, Welcome, the suggested-tier
/// review and a longer session at the largest accessibility text size. Screenshots are attachments named
/// `<appearance>-<nn>-<screen>`; export them with
/// `xcrun xcresulttool export attachments --path <result bundle> --output-path <dir>`.
final class ScreenshotTests: FixtureTestCase {
    func testLight() {
        captureEveryScreen("light")
    }

    func testDark() {
        captureEveryScreen("dark")
    }

    func testNativeLibrary() {
        let app = launch(appearance: "dark", screen: "library", largeLibrary: true)
        let row = app.buttons["library-item-1"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        shot("dark-native-library")
        row.tap()
        XCTAssertTrue(app.navigationBars["Item Details"].waitForExistence(timeout: 5))
        shot("dark-native-library-details")
        app.navigationBars["Item Details"].buttons.firstMatch.tap()
        app.buttons["library-select"].tap()
        row.tap()
        XCTAssertTrue(app.buttons["library-make-pile"].isEnabled)
        XCTAssertFalse(app.buttons["continue"].exists)
        shot("dark-native-library-selection")
        app.buttons["Done"].firstMatch.tap()
        app.buttons["library-controls"].tap()
        app.buttons["Filters…"].tap()
        XCTAssertTrue(app.navigationBars["Filters"].waitForExistence(timeout: 5))
        shot("dark-native-library-filters")
        app.navigationBars["Filters"].buttons["Done"].tap()

        let small = launch(screen: "library")
        XCTAssertTrue(small.buttons["library-item-1"].waitForExistence(timeout: 10))
        let last = small.buttons["library-item-41"]
        for _ in 0..<15 where !last.isHittable { small.swipeUp() }
        XCTAssertTrue(last.isHittable)
        small.swipeUp()
        // The tab bar keeps its full size while scrolling.
        XCTAssertTrue(small.tabBars.buttons["Library"].isHittable)
        XCTAssertLessThanOrEqual(last.frame.maxY, small.tabBars.firstMatch.frame.minY)
        shot("light-native-library-scrolled")

        let large = launch(screen: "library", largeText: true)
        XCTAssertTrue(large.buttons["library-item-1"].waitForExistence(timeout: 10))
        shot("ax-native-library")
    }

    func testScrolledPileChrome() {
        for screen in ["pile", "movies"] {
            let app = launch(appearance: "dark", screen: screen)
            let section = app.descendants(matching: .any)["pile-section"].firstMatch
            XCTAssertTrue(section.waitForExistence(timeout: 10))
            app.swipeUp()
            settle(1)
            XCTAssertTrue(section.exists)
            XCTAssertTrue(app.buttons["Search"].exists)
            shot("dark-scrolled-\(screen)")
        }
        XCUIDevice.shared.press(.home)
        settle(1)
        shot("home-screen-swipesort")
    }

    func testLargestText() {
        launch(largeText: true)
        settle(3)
        shot("ax-01-piles")

        let play = launch(screen: "play", largeText: true)
        XCTAssertTrue(play.descendants(matching: .any)["card-a"].firstMatch.waitForExistence(timeout: 5))
        settle(3)
        shot("ax-02-play")

        launch(screen: "pile", largeText: true)
        settle(3)
        shot("ax-03-ranking")

        launch(signedOut: true, largeText: true)
        settle(2)
        shot("ax-04-welcome")

        launch(screen: "suggested", largeText: true)
        settle(3)
        shot("ax-05-suggested")

        launch(screen: "tiers", largeText: true)
        settle(3)
        shot("ax-05b-tiers")

        let searching = launch(screen: "pile", largeText: true)
        settle(2)
        let search = searching.searchFields.firstMatch.exists ? searching.searchFields.firstMatch : searching.buttons["Search"].firstMatch
        if search.exists {
            search.tap()
            settle(1.5)
        }
        shot("ax-05c-search")

        let round = launch(screen: "play", largeText: true)
        let card = round.descendants(matching: .any)["card-a"].firstMatch
        for _ in 0..<7 {
            XCTAssertTrue(card.waitForExistence(timeout: 3))
            card.tap()
            settle(0.7)
        }
        XCTAssertEqual(progress(round), "7 done")
        settle(2)
        shot("ax-06-play-session")
    }

    private func captureEveryScreen(_ appearance: String) {
        launch(appearance: appearance, signedOut: true)
        settle(2)
        shot("\(appearance)-01-welcome")

        launch(appearance: appearance)
        settle(3)
        shot("\(appearance)-02-piles")

        launch(appearance: appearance, screen: "pile")
        settle(3)
        shot("\(appearance)-03-ranking")

        let tiers = launch(appearance: appearance, screen: "tiers")
        settle(3)
        shot("\(appearance)-04-tiers")
        let cover = tiers.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'tier-tile' AND label ENDSWITH 'no tier'")).firstMatch
        if cover.waitForExistence(timeout: 2) {
            cover.tap()
            settle(1)
            shot("\(appearance)-05-tier-held")
            cover.press(forDuration: 1)
            if tiers.buttons["Details"].waitForExistence(timeout: 2) {
                tiers.buttons["Details"].tap()
                settle(1.5)
                shot("\(appearance)-05b-item-sheet")
            }
        }

        launch(appearance: appearance, screen: "suggested")
        settle(3)
        shot("\(appearance)-06-suggested")

        let play = launch(appearance: appearance, screen: "play")
        XCTAssertTrue(play.descendants(matching: .any)["card-a"].firstMatch.waitForExistence(timeout: 5))
        settle(3)
        shot("\(appearance)-07-play")

        for (index, direction) in ["left", "right", "up", "down"].enumerated() {
            launch(appearance: appearance, screen: "play", drag: direction)
            settle(3)
            shot("\(appearance)-\(String(format: "%02d", 8 + index))-play-drag-\(direction)")
        }

        // Compare starts a new session: seven choices, and the pairs keep coming.
        let round = launch(appearance: appearance, screen: "play")
        let card = round.descendants(matching: .any)["card-a"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        for _ in 0..<7 {
            XCTAssertTrue(card.waitForExistence(timeout: 3))
            card.tap()
            settle(0.7)
        }
        XCTAssertEqual(progress(round), "7 done")
        settle(2)
        shot("\(appearance)-12-play-session")

        launch(appearance: appearance, screen: "quick")
        settle(3)
        shot("\(appearance)-13-quick-tier")

        launch(appearance: appearance, screen: "account")
        settle(2)
        shot("\(appearance)-14-account")
    }
}
