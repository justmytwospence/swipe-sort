import XCTest

/// Every screen on fixtures, light and dark, plus Piles, Play, Ranking, Welcome, the suggested-tier
/// review and the recap at the largest accessibility text size. Screenshots are attachments named
/// `<appearance>-<nn>-<screen>`; export them with
/// `xcrun xcresulttool export attachments --path <result bundle> --output-path <dir>`.
final class ScreenshotTests: FixtureTestCase {
    func testLight() {
        captureEveryScreen("light")
    }

    func testDark() {
        captureEveryScreen("dark")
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
        XCTAssertTrue(round.buttons["recap-another"].waitForExistence(timeout: 5))
        settle(2)
        shot("ax-06-recap")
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
        let cover = tiers.descendants(matching: .any).matching(identifier: "tier-tile").firstMatch
        if cover.waitForExistence(timeout: 2) {
            cover.tap()
            settle(1.5)
            shot("\(appearance)-05-tier-picker")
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

        // The fixture round is at 4 of 10: seven more choices end it.
        let round = launch(appearance: appearance, screen: "play")
        let card = round.descendants(matching: .any)["card-a"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        for _ in 0..<7 {
            XCTAssertTrue(card.waitForExistence(timeout: 3))
            card.tap()
            settle(0.7)
        }
        XCTAssertTrue(round.buttons["recap-another"].waitForExistence(timeout: 5))
        settle(2)
        shot("\(appearance)-12-recap")

        launch(appearance: appearance, screen: "quick")
        settle(3)
        shot("\(appearance)-13-quick-tier")

        launch(appearance: appearance, screen: "account")
        settle(2)
        shot("\(appearance)-14-account")
    }
}
