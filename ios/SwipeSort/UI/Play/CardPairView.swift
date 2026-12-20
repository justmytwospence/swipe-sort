import SwiftUI

/// The two cards of a comparison and the gesture over them, as wide as the screen allows. The card
/// the finger leans toward grows, lifts and shows a ring and a check, moving toward its edge only
/// as far as it stays whole on screen; the other shrinks, dims and turns away. Up lifts both toward
/// Skip, down draws them together toward a tie. On release past the threshold the loser leaves off
/// its edge, the winner stays where it is and fades as the next pair springs in.
struct CardPairView: View {
    var view: ShelfView
    /// Tie or Skip from the controls.
    var command: PlayCommand?
    /// A round within one tier: no tier changes from a card's menu.
    var scoped = false
    /// Called once per committed outcome, as the exit animation starts.
    var onCommit: (Prompt, PlayOutcome) -> Void
    var onDetails: (Entity) -> Void

    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The least room under each cover for the title and author.
    @ScaledMetric(relativeTo: .title3) private var caption: CGFloat = 96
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
            let layout = PairLayout(size: size, caption: min(caption, 150))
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
        let follow = reduceMotion ? 0 : layout.followY(translation.height)
        return ZStack {
            // The chosen card on top, so its lift and ring are never under the other.
            card(a, side: .a, lean: lean, layout: layout, outgoing: outgoing)
                .offset(x: -layout.centerOffset)
                .zIndex(lean.pickA > 0 || outgoing?.outcome == .a ? 1 : 0)
            card(b, side: .b, lean: lean, layout: layout, outgoing: outgoing)
                .offset(x: layout.centerOffset)
                .zIndex(lean.pickB > 0 || outgoing?.outcome == .b ? 1 : 0)
        }
        // Up and down only: sideways, the cards stay put so the chosen one never leaves the screen.
        .offset(y: outgoing == nil ? follow : 0)
    }

    private func card(_ entity: Entity, side: PlayOutcome, lean: PlayGesture.Lean, layout: PairLayout, outgoing: Outgoing?) -> some View {
        let pose = outgoing.map { exitPose(side: side, layout: layout, outgoing: $0, lean: lean) } ?? livePose(side: side, lean: lean, layout: layout)
        return PlayCard(entity: entity, width: layout.cardWidth, height: layout.cardHeight, pose: pose)
            .scaleEffect(pose.scale)
            .rotationEffect(.degrees(pose.rotation), anchor: .bottom)
            .offset(pose.offset)
            .opacity(pose.opacity)
            .animation(outgoing.map { exitAnimation(side: side, outgoing: $0) } ?? nil, value: outgoing?.stage)
            .onTapGesture { choose(side) }
            .contextMenu {
                // Only the live pair: a long press never acts on one that is leaving.
                if outgoing == nil, drag == .zero {
                    PairItemActions(shelfID: view.id, entity: entity, allowsTier: !scoped, onDetails: onDetails)
                }
            }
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
        pose.scale = 1 + PairLayout.pickGrowth * pick - 0.1 * reject - 0.04 * lean.up - 0.03 * lean.down
        pose.rotation = reduceMotion ? 0 : Double(away * 5 * reject)
        pose.opacity = 1 - 0.3 * lean.up
        pose.dim = 0.45 * reject
        pose.lift = pick
        pose.ring = pick
        pose.badge = smoothstep(0.55, 1, pick)
        guard !reduceMotion else { return pose }
        // The chosen card leans toward its edge, never past it; the other drops back and away.
        let toward = away * layout.room * smoothstep(0, 1, pick)
        let dropped = away * 14 * reject
        // A tie draws the two together until their edges meet.
        let together = -away * (PairLayout.gap / 2 + layout.cardWidth * 0.03) * lean.down
        pose.offset = CGSize(width: toward + dropped + together, height: -6 * pick + 10 * reject)
        return pose
    }

    /// The pose after a commit: the loser off its edge while the winner stays, grows a little and
    /// fades as the next pair arrives; a skip floats both up, a tie merges them. Reduce Motion fades
    /// in place.
    private func exitPose(side: PlayOutcome, layout: PairLayout, outgoing: Outgoing, lean: PlayGesture.Lean) -> CardPose {
        var pose = livePose(side: side, lean: lean, layout: layout)
        if !reduceMotion { pose.offset.height += layout.followY(outgoing.release.height) }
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
                pose.scale = 1 + PairLayout.pickGrowth
                if outgoing.stage == .lifted {
                    pose.scale = 1 + PairLayout.pickGrowth * 1.6
                    pose.offset.height -= 10
                    pose.opacity = 0
                }
            } else {
                pose.offset = CGSize(width: away * (layout.size.width * 0.5 + layout.cardWidth * 1.2), height: layout.size.height * 0.06)
                pose.rotation = Double(away * 16)
                pose.scale = 0.9
            }
        case .skip:
            pose.offset.height = -layout.size.height * 0.4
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
        let follow = reduceMotion ? 0 : layout.followY(drag.height)
        Label("Skip", systemImage: "arrow.up")
            .font(.headline)
            .foregroundStyle(.primary)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .glassEffect(.regular, in: .capsule)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .scaleEffect(0.6 + 0.4 * lean.up)
            .opacity(Double(smoothstep(0.1, 0.8, lean.up)))
            .offset(y: follow - 10)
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
        .offset(y: follow - 10)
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

/// Sizes for the pair from the space it has: two tall cards side by side, filling the width but for
/// the margins and a small gap, each a 2:3 cover with its title beneath, as tall as the room allows.
/// Shorter screens and big text shrink the covers before the titles.
struct PairLayout {
    var size: CGSize
    /// The least room under each cover for the title and author.
    var caption: CGFloat = 104
    static let gap: CGFloat = 10
    static let margin: CGFloat = 16
    /// How much the chosen card grows.
    static let pickGrowth: CGFloat = 0.04
    /// Room above and below for the chosen card's lift and growth.
    static let breathing: CGFloat = 28

    var cardWidth: CGFloat {
        let byWidth = (size.width - Self.margin * 2 - Self.gap) / 2
        let byHeight = (size.height - caption - Self.breathing) / 1.5
        return max(80, min(byWidth, byHeight))
    }

    /// The cover plus a plate for the title: at least `caption`, at most twice it, never more than
    /// the space.
    var cardHeight: CGFloat {
        let cover = cardWidth * 1.5
        let plate = max(caption, min(size.height - Self.breathing - cover, caption * 2))
        return cover + plate
    }

    var centerOffset: CGFloat { (cardWidth + Self.gap) / 2 }

    /// How far the chosen card may move toward its edge, grown, and still be whole on screen.
    var room: CGFloat {
        let edge = size.width / 2 - centerOffset - cardWidth / 2
        // Less the ring, which sits 5 points outside the card, and a little air.
        return max(0, edge - cardWidth * Self.pickGrowth / 2 - 5 - 6)
    }

    /// Where the pair sits for a finger moving up (Skip) or down (Tie): 0.6x near the start, easing
    /// off before either card leaves its space, so they never cover the question or the controls.
    func followY(_ dy: CGFloat) -> CGFloat {
        let room = max(12, (size.height - cardHeight) / 2 - 4)
        return room * tanh(dy * PlayGesture.follow / room)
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

/// One card. In Play, a tall card: the cover full width on top, the title and author beneath on
/// the cover's own colours, so the pair fills the screen without cropping or shrinking the art.
/// Without a caption (the welcome screen), the cover alone. Either way the ring and check show the
/// pick and the other card dims.
struct PlayCard: View {
    var entity: Entity
    var width: CGFloat
    /// The whole card's height in Play; the plate beneath the cover takes what the cover leaves.
    var height: CGFloat?
    var pose: CardPose
    var caption = true
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    private var radius: CGFloat { caption ? 16 : 10 }

    var body: some View {
        content
            .overlay {
                Color.black.opacity(Double(pose.dim) * 0.55)
                    .clipShape(.rect(cornerRadius: radius))
            }
            .overlay {
                RoundedRectangle(cornerRadius: radius + 2)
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
    }

    @ViewBuilder
    private var content: some View {
        if caption {
            let plate = max(0, (height ?? width * 2.2) - width * 1.5)
            VStack(spacing: 0) {
                CoverView(entity: entity, cornerRadius: 0)
                    .frame(width: width)
                captionView
                    .frame(width: width, height: plate)
            }
            .background { backdrop }
            .clipShape(.rect(cornerRadius: radius))
            .overlay {
                RoundedRectangle(cornerRadius: radius)
                    .strokeBorder(.white.opacity(0.12), lineWidth: 0.5)
            }
        } else {
            CoverView(entity: entity, cornerRadius: radius)
                .frame(width: width)
        }
    }

    /// The cover again, blurred far out and darkened, under the title.
    @ViewBuilder
    private var backdrop: some View {
        let h = height ?? width * 2.2
        ZStack {
            Color(white: 0.16)
            if !reduceTransparency {
                CoverView(entity: entity, cornerRadius: 0)
                    .frame(width: h / 1.5)
                    .blur(radius: 36)
                    .saturation(1.2)
                Color.black.opacity(0.42)
            }
        }
        .frame(width: width, height: h)
        .clipped()
    }

    private var captionView: some View {
        VStack(spacing: 4) {
            Text(entity.name)
                .font(.title3.weight(.semibold))
                .fontDesign(.serif)
                .multilineTextAlignment(.center)
                .lineLimit(4)
                .minimumScaleFactor(0.8)
            if !entity.byline.isEmpty {
                Text(entity.byline)
                    .font(.subheadline)
                    .opacity(0.78)
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
            }
        }
        .foregroundStyle(.white)
        .shadow(color: .black.opacity(0.35), radius: 3, y: 1)
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    }
}

func smoothstep(_ edge0: CGFloat, _ edge1: CGFloat, _ x: CGFloat) -> CGFloat {
    let t = min(1, max(0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3 - 2 * t)
}
