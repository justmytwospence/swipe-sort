import SwiftUI

/// What a comparison ends in.
enum PlayOutcome: Equatable, Sendable {
    /// The left card (`prompt.a`) or the right one (`prompt.b`) won.
    case a, b, skip, tie
}

/// The comparison gesture's arithmetic, apart from the views: swipe toward the winner, up to skip,
/// down for a tie. The pair follows the finger at 0.6×; a release commits when its projected
/// translation passes 28% of the width (sideways) or 22% of the height (up or down).
enum PlayGesture {
    static let follow: CGFloat = 0.6
    static let horizontalCommit: CGFloat = 0.28
    static let verticalCommit: CGFloat = 0.22

    /// How far the finger has gone toward each side, as fractions of the commit distance, with the
    /// weaker axis faded out so a diagonal drag leans one way. Negative `h` leans left (toward
    /// `a`), negative `v` up (skip).
    struct Lean: Equatable {
        var h: CGFloat = 0
        var v: CGFloat = 0
        var pickA: CGFloat { max(0, -h) }
        var pickB: CGFloat { max(0, h) }
        var up: CGFloat { max(0, -v) }
        var down: CGFloat { max(0, v) }
    }

    static func lean(_ t: CGSize, in size: CGSize) -> Lean {
        guard size.width > 0, size.height > 0 else { return Lean() }
        let h = t.width / (size.width * horizontalCommit)
        let v = t.height / (size.height * verticalCommit)
        let weight = h * h + v * v == 0 ? 0.5 : (h * h) / (h * h + v * v)
        return Lean(h: clamp(h) * weight, v: clamp(v) * (1 - weight))
    }

    /// The outcome the finger is past the threshold for right now (haptic on crossing).
    static func armed(_ t: CGSize, in size: CGSize) -> PlayOutcome? {
        outcome(t, in: size)
    }

    /// The outcome of a release with this projected translation; nil springs back.
    static func outcome(_ t: CGSize, in size: CGSize) -> PlayOutcome? {
        guard size.width > 0, size.height > 0 else { return nil }
        let h = abs(t.width) / (size.width * horizontalCommit)
        let v = abs(t.height) / (size.height * verticalCommit)
        if h >= 1, h >= v { return t.width < 0 ? .a : .b }
        if v >= 1 { return t.height < 0 ? .skip : .tie }
        return nil
    }

    /// Where a release is headed: the predicted end translation, unless the finger had stopped
    /// before lifting, when it is where the finger stopped (a held drag has no momentum).
    static func projected(_ value: DragGesture.Value, lastMove: Date) -> CGSize {
        value.time.timeIntervalSince(lastMove) > 0.08 ? value.translation : value.predictedEndTranslation
    }

    private static func clamp(_ x: CGFloat) -> CGFloat { min(1, max(-1, x)) }
}
