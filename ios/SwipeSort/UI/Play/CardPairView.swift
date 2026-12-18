import SwiftUI

/// The two cards of a comparison and the gesture over them. The pair follows the finger; the card
/// it leans toward grows, lifts and shows a ring and a check, the other shrinks, dims and turns
/// away. Up fades both toward Skip, down draws them together toward a tie. On release past the
/// threshold the loser leaves off its edge, the winner settles in the middle and lifts away, and
/// the next pair springs in.
struct CardPairView: View {
    var view: ShelfView
    /// Tie or Skip from the controls.
    var command: PlayCommand?
    /// Called once per committed outcome, as the exit animation starts.
    var onCommit: (Prompt, PlayOutcome) -> Void
    var onDetails: (Entity) -> Void

    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Room under each cover for two lines of title and one of author.
    @ScaledMetric(relativeTo: .headline) private var caption: CGFloat = 64
    @State private var current: Prompt?
    @State private var drag: CGSize = .zero
    @State private var armed: PlayOutcome?
    @State private var outgoing: Outgoing?
    @State private var commits = 0
    @State private var lastCommit = Date.distantPast
    @State private var lastMove = Date.distantPast

    private struct Outgoing: Equatable {
        var prompt: Prompt
        var outcome: PlayOutcome
        var release: CGSize
        var stage: Stage = .released
    }

    enum Stage { case released, settled, lifted }

    /// The pile's prompt now; `view` is the snapshot this body was built from.
    private var latestPrompt: Prompt? {
        (model.views[view.id] ?? view).round?.prompt
    }

    private var byKey: [EntityKey: Entity] {
        Dictionary(view.entities.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
    }

    var body: some View {
        GeometryReader { proxy in
            let size = proxy.size
            let layout = PairLayout(size: size, caption: min(caption, 110))
            let entities = byKey
            ZStack {
                if let outgoing, let a = entities[outgoing.prompt.a], let b = entities[outgoing.prompt.b] {
                    // Above the next pair, which springs in beneath the winner lifting away.
                    pair(a: a, b: b, layout: layout, interactive: false, outgoing: outgoing)
                        .allowsHitTesting(false)
                        .zIndex(3)
                }
                if let current, let a = entities[current.a], let b = entities[current.b] {
                    pair(a: a, b: b, layout: layout, interactive: true, outgoing: nil)
                        .id(current)
                        .transition(insertion)
                        .zIndex(2)
                }
                guides(layout: layout)
                    .zIndex(4)
            }
            .frame(width: size.width, height: size.height)
            .contentShape(.rect)
            .gesture(dragGesture(layout: layout), isEnabled: current != nil)
        }
        .sensoryFeedback(.selection, trigger: armed)
        .sensoryFeedback(.impact(weight: .medium), trigger: commits)
        .onChange(of: view.round?.prompt, initial: true) { _, prompt in
            show(prompt)
        }
        .onChange(of: command) { _, command in
            if let command { commit(command.outcome) }
        }
        .onAppear {
            if let preview = LaunchOptions.current.dragPreview { drag = Self.previewDrag(preview) }
        }
    }

    // MARK: Pair

    private func pair(a: Entity, b: Entity, layout: PairLayout, interactive: Bool, outgoing: Outgoing?) -> some View {
        let translation = interactive ? drag : (outgoing?.release ?? .zero)
        let lean = PlayGesture.lean(translation, in: layout.size)
        let follow = reduceMotion ? .zero : layout.follow(translation)
        return ZStack {
            card(a, side: .a, lean: lean, layout: layout, outgoing: outgoing)
                .offset(x: -layout.centerOffset)
            card(b, side: .b, lean: lean, layout: layout, outgoing: outgoing)
                .offset(x: layout.centerOffset)
        }
        .offset(outgoing == nil ? follow : .zero)
    }

    private func card(_ entity: Entity, side: PlayOutcome, lean: PlayGesture.Lean, layout: PairLayout, outgoing: Outgoing?) -> some View {
        let pose = outgoing.map { exitPose(side: side, layout: layout, outgoing: $0, lean: lean) } ?? livePose(side: side, lean: lean, layout: layout)
        return PlayCard(entity: entity, width: layout.cardWidth, pose: pose, captionHeight: layout.caption)
            .scaleEffect(pose.scale)
            .rotationEffect(.degrees(pose.rotation), anchor: .bottom)
            .offset(pose.offset)
            .opacity(pose.opacity)
            .animation(outgoing.map { exitAnimation(side: side, outgoing: $0) } ?? nil, value: outgoing?.stage)
            .onTapGesture { choose(side) }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Choose \(entity.name)")
            .accessibilityValue(entity.byline)
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier(side == .a ? "card-a" : "card-b")
            .accessibilityAction { choose(side) }
            .accessibilityActions {
                Button("Skip") { commit(.skip) }
                Button("Tie") { commit(.tie) }
                Button("Details") { onDetails(entity) }
                Button("Exclude \(entity.name)") {
                    model.dispatch(view.id, .exclude(keys: [entity.key]))
                }
            }
    }

    /// The pose while the finger is down (or springing back).
    private func livePose(side: PlayOutcome, lean: PlayGesture.Lean, layout: PairLayout) -> CardPose {
        let pick = side == .a ? lean.pickA : lean.pickB
        let reject = side == .a ? lean.pickB : lean.pickA
        let away: CGFloat = side == .a ? -1 : 1
        var pose = CardPose()
        pose.scale = 1 + 0.08 * pick - 0.08 * reject - 0.05 * lean.up - 0.03 * lean.down
        pose.rotation = reduceMotion ? 0 : Double(away * 4 * reject)
        pose.opacity = 1 - 0.4 * lean.up
        pose.dim = 0.45 * reject
        pose.lift = pick
        pose.ring = pick
        pose.badge = smoothstep(0.55, 1, pick)
        // A tie draws the two together until their edges meet.
        let together = (PairLayout.gap / 2 + layout.cardWidth * 0.03) * lean.down
        pose.offset = CGSize(width: reduceMotion ? 0 : -away * together, height: reduceMotion ? 0 : -18 * lean.up)
        return pose
    }

    /// The pose after a commit: the loser off its edge, the winner to the middle then up and away;
    /// a skip floats both up, a tie merges them. Reduce Motion fades in place.
    private func exitPose(side: PlayOutcome, layout: PairLayout, outgoing: Outgoing, lean: PlayGesture.Lean) -> CardPose {
        var pose = livePose(side: side, lean: lean, layout: layout)
        let follow = layout.follow(outgoing.release)
        if !reduceMotion { pose.offset.width += follow.width; pose.offset.height += follow.height }
        guard outgoing.stage != .released else { return pose }
        if reduceMotion {
            pose.opacity = 0
            return pose
        }
        let away: CGFloat = side == .a ? -1 : 1
        switch outgoing.outcome {
        case .a, .b:
            let won = outgoing.outcome == side
            if won {
                pose.ring = 1
                pose.badge = 1
                pose.lift = 1
                pose.dim = 0
                pose.rotation = 0
                // To the middle of the screen, then up.
                pose.offset = CGSize(width: -away * layout.centerOffset, height: 0)
                pose.scale = 1.1
                if outgoing.stage == .lifted {
                    pose.offset.height = -layout.size.height * 0.18
                    pose.scale = 1.16
                    pose.opacity = 0
                }
            } else {
                pose.offset = CGSize(width: away * (layout.size.width * 0.5 + layout.cardWidth * 1.2), height: layout.size.height * 0.06)
                pose.rotation = Double(away * 16)
                pose.scale = 0.9
            }
        case .skip:
            pose.offset.height = -layout.size.height * 0.55
            pose.opacity = 0
            pose.scale = 0.9
        case .tie:
            pose.offset = CGSize(width: -away * layout.centerOffset * 0.55, height: layout.size.height * 0.1)
            pose.scale = 0.82
            pose.opacity = 0
        }
        return pose
    }

    private func exitAnimation(side: PlayOutcome, outgoing: Outgoing) -> Animation {
        if reduceMotion { return .easeOut(duration: 0.25) }
        switch outgoing.outcome {
        case .a, .b:
            if outgoing.outcome == side {
                return outgoing.stage == .lifted ? .easeIn(duration: 0.26) : .spring(duration: 0.26, bounce: 0.1)
            }
            return .easeIn(duration: 0.3)
        case .skip:
            return .easeIn(duration: 0.3)
        case .tie:
            return .easeInOut(duration: 0.32)
        }
    }

    private var insertion: AnyTransition {
        if reduceMotion { return .opacity }
        return .asymmetric(
            insertion: .scale(scale: 0.9).combined(with: .opacity).combined(with: .offset(y: 28)),
            removal: .identity
        )
    }

    // MARK: Guides (Skip and Tie labels)

    @ViewBuilder
    private func guides(layout: PairLayout) -> some View {
        let lean = PlayGesture.lean(drag, in: layout.size)
        let tieShown = max(lean.down, outgoing?.outcome == .tie && outgoing?.stage == .released ? 1 : 0)
        let follow = reduceMotion ? .zero : layout.follow(drag)
        Label("Skip", systemImage: "arrow.up")
            .font(.headline)
            .foregroundStyle(.primary)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .glassEffect(.regular, in: .capsule)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .scaleEffect(0.6 + 0.4 * lean.up)
            .opacity(Double(smoothstep(0.1, 0.8, lean.up)))
            .offset(y: follow.height - 10)
            .accessibilityHidden(true)

        Label("Tie", systemImage: "equal")
            .font(.headline)
            .foregroundStyle(Color.onAccent)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Color.accentColor, in: .capsule)
            .overlay { Capsule().strokeBorder(.white.opacity(0.9), lineWidth: 2) }
            .shadow(color: .black.opacity(0.25), radius: 10, y: 4)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .scaleEffect(0.6 + 0.4 * tieShown)
        .opacity(Double(smoothstep(0.1, 0.8, tieShown)))
        .offset(y: follow.height - 10)
        .accessibilityHidden(true)
    }

    // MARK: Gesture

    private func dragGesture(layout: PairLayout) -> some Gesture {
        DragGesture(minimumDistance: 8)
            .onChanged { value in
                drag = value.translation
                lastMove = value.time
                armed = PlayGesture.armed(value.translation, in: layout.size)
            }
            .onEnded { value in
                if let outcome = PlayGesture.outcome(PlayGesture.projected(value, lastMove: lastMove), in: layout.size) {
                    commit(outcome, release: value.translation)
                } else {
                    armed = nil
                    withAnimation(.interactiveSpring(response: 0.38, dampingFraction: 0.72)) { drag = .zero }
                }
            }
    }

    private func choose(_ side: PlayOutcome) {
        commit(side)
    }

    /// Starts the exit animation and reports the outcome; the next pair arrives from the model.
    private func commit(_ outcome: PlayOutcome, release: CGSize? = nil) {
        guard let prompt = current else { return }
        // A tap commits from a slight lean, so the winner still visibly grows first.
        let start = release ?? Self.tapLean(outcome)
        outgoing = Outgoing(prompt: prompt, outcome: outcome, release: start)
        current = nil
        drag = .zero
        armed = nil
        commits += 1
        lastCommit = .now
        onCommit(prompt, outcome)
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(16))
            outgoing?.stage = .settled
            try? await Task.sleep(for: .milliseconds(reduceMotion ? 220 : 240))
            outgoing?.stage = .lifted
            try? await Task.sleep(for: .milliseconds(300))
            if outgoing?.prompt == prompt { outgoing = nil }
        }
        // If the model's prompt did not change (an error), show it again after a moment. The
        // model's latest view, not this one, which still has the prompt just answered.
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.2))
            if current == nil, outgoing == nil, let prompt = latestPrompt, prompt == view.round?.prompt { show(prompt) }
        }
    }

    /// Shows the model's prompt, a beat after a commit so the exit reads first.
    private func show(_ prompt: Prompt?) {
        guard let prompt, prompt != current else {
            if prompt == nil { current = nil }
            return
        }
        let wait = max(0, 0.26 - Date.now.timeIntervalSince(lastCommit))
        Task { @MainActor in
            if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
            guard latestPrompt == prompt else { return }
            withAnimation(reduceMotion ? .easeOut(duration: 0.25) : .spring(duration: 0.35, bounce: 0.15)) {
                current = prompt
            }
        }
    }

    private static func tapLean(_ outcome: PlayOutcome) -> CGSize {
        switch outcome {
        case .a: CGSize(width: -40, height: 0)
        case .b: CGSize(width: 40, height: 0)
        case .skip: CGSize(width: 0, height: -40)
        case .tie: CGSize(width: 0, height: 40)
        }
    }

    /// Screenshot poses (`-uiDragPreview left|right|up|down`), just past each threshold.
    static func previewDrag(_ direction: String) -> CGSize {
        switch direction {
        case "left": CGSize(width: -128, height: 6)
        case "right": CGSize(width: 128, height: -4)
        case "up": CGSize(width: 4, height: -170)
        case "down": CGSize(width: -3, height: 150)
        default: .zero
        }
    }
}

/// Sizes for the pair from the space it has: two 2:3 covers side by side with titles beneath.
struct PairLayout {
    var size: CGSize
    /// Room under each cover for the title and author.
    var caption: CGFloat = 64
    static let gap: CGFloat = 14
    static let margin: CGFloat = 18

    var cardWidth: CGFloat {
        let byWidth = (size.width - Self.margin * 2 - Self.gap) / 2
        let byHeight = (size.height * 0.8 - caption) / 1.5
        return max(80, min(byWidth, byHeight))
    }

    var cardHeight: CGFloat { cardWidth * 1.5 + caption }
    var centerOffset: CGFloat { (cardWidth + Self.gap) / 2 }

    /// Where the pair sits for a finger translation: 0.6× near the start, easing off toward the
    /// edge of the room it has, so it never covers the question or the controls.
    func follow(_ t: CGSize) -> CGSize {
        let roomX = size.width * 0.16
        let roomY = max(40, (size.height - cardHeight) / 2 * 0.9)
        return CGSize(width: Self.band(t.width * PlayGesture.follow, roomX), height: Self.band(t.height * PlayGesture.follow, roomY))
    }

    private static func band(_ x: CGFloat, _ room: CGFloat) -> CGFloat {
        room * tanh(x / room)
    }
}

/// Everything about a card that the gesture changes.
struct CardPose: Equatable {
    var offset: CGSize = .zero
    var scale: CGFloat = 1
    var rotation: Double = 0
    var opacity: Double = 1
    /// 0…1: how dimmed the card is (the one losing).
    var dim: CGFloat = 0
    /// 0…1: shadow and lift of the card being chosen.
    var lift: CGFloat = 0
    var ring: CGFloat = 0
    var badge: CGFloat = 0
}

/// One card: the cover with its ring and check, the title in the serif and the author beneath.
struct PlayCard: View {
    var entity: Entity
    var width: CGFloat
    var pose: CardPose
    var caption = true
    var captionHeight: CGFloat = 64

    var body: some View {
        VStack(spacing: 10) {
            CoverView(entity: entity, cornerRadius: 10)
                .frame(width: width)
                .overlay {
                    Color.black.opacity(Double(pose.dim) * 0.55)
                        .clipShape(.rect(cornerRadius: 10))
                }
                .overlay {
                    RoundedRectangle(cornerRadius: 12)
                        .strokeBorder(Color.accentColor, lineWidth: 3.5)
                        .padding(-5)
                        .opacity(Double(pose.ring))
                }
                .overlay(alignment: .topTrailing) {
                    Image(systemName: "checkmark")
                        .font(.system(size: 17, weight: .bold))
                        .foregroundStyle(Color.onAccent)
                        .frame(width: 34, height: 34)
                        .background(Color.accentColor, in: .circle)
                        .overlay { Circle().strokeBorder(.white.opacity(0.9), lineWidth: 2) }
                        .shadow(color: .black.opacity(0.2), radius: 4, y: 2)
                        .offset(x: 12, y: -12)
                        .scaleEffect(0.5 + 0.5 * pose.badge)
                        .opacity(Double(pose.badge))
                }
                .shadow(color: .black.opacity(0.16 + 0.16 * Double(pose.lift)), radius: 8 + 14 * pose.lift, y: 5 + 9 * pose.lift)
            if caption {
                captionView
            }
        }
    }

    private var captionView: some View {
            VStack(spacing: 3) {
                Text(entity.name)
                    .font(.headline)
                    .fontDesign(.serif)
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                if !entity.byline.isEmpty {
                    Text(entity.byline)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            .frame(width: width + 8)
            .frame(height: captionHeight - 10, alignment: .top)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .opacity(1 - Double(pose.dim) * 0.6)
    }
}

func smoothstep(_ edge0: CGFloat, _ edge1: CGFloat, _ x: CGFloat) -> CGFloat {
    let t = min(1, max(0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3 - 2 * t)
}
