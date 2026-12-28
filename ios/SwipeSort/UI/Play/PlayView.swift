import SwiftUI

/// Play, full screen: the question, two cards to swipe between, and floating glass controls.
/// A round runs until you leave; the top bar counts what you did. Quick tier shares the frame with one card and a tier pad.
struct PlayView: View {
    let session: AppModel.PlaySession
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var details: Entity?
    @State private var started = false
    @State private var command: PlayCommand?
    /// Why a round within a tier couldn't start.
    @State private var startError: String?

    private var view: ShelfView? { model.views[session.shelfID] }

    /// The tier a round within one tier compares.
    private var scopeTier: Tier? {
        if case let .within(tier) = session.mode { tier } else { nil }
    }

    var body: some View {
        ZStack {
            if let error = view?.loadError {
                ContentUnavailableView {
                    Label("Couldn't Load This Pile", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(error)
                } actions: {
                    Button("Close") { dismiss() }
                        .buttonStyle(.glass)
                }
            } else if let startError {
                ContentUnavailableView {
                    Label("Couldn't Compare This Tier", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(startError)
                } actions: {
                    Button("Back to Tiers") { dismiss() }
                        .buttonStyle(.glass)
                }
            } else if let view, started {
                if superseded(view) {
                    otherSession(view)
                } else if session.mode == .quick {
                    QuickTierView(view: view, onDetails: { details = $0 }, onDone: { dismiss() })
                } else {
                    compare(view)
                }
            } else {
                ProgressView()
                    .controlSize(.large)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { PlayBackdrop(view: view) }
        .sheet(item: $details) { entity in
            ItemSheet(shelfID: session.shelfID, entity: entity, allowsTierEditing: scopeTier == nil)
        }
        .task { await begin() }
        .onDisappear {
            if let scopeTier, let round = view?.round, round.compareTier == scopeTier, round.choices > 0 {
                model.sorted = .init(shelfID: session.shelfID, tier: scopeTier)
            }
            model.close(session.shelfID)
        }
        .statusBarHidden(false)
    }

    // MARK: Another session

    /// The pile has one session: another device may have started its own since this one opened.
    private func superseded(_ view: ShelfView) -> Bool {
        guard let round = view.round else { return false }
        return session.mode == .quick ? round.goal != .quick : round.goal == .quick || round.compareTier != scopeTier
    }

    private func otherSession(_ view: ShelfView) -> some View {
        VStack(spacing: 0) {
            AsideBar(view: view)
            ContentUnavailableView {
                Label("Another Session Started", systemImage: "rectangle.on.rectangle")
            } description: {
                Text("This pile's last session was a different one. Your choices are saved.")
            } actions: {
                Button(scopeTier.map { "Sort Within \($0.rawValue)" } ?? "Start Again") {
                    Task { await start(view) }
                }
                .buttonStyle(.glassProminent)
                .accessibilityIdentifier("play-restart")
                Button("Close") { dismiss() }
                    .buttonStyle(.glass)
            }
        }
    }

    // MARK: Compare

    @ViewBuilder
    private func compare(_ view: ShelfView) -> some View {
        let round = view.round
        VStack(spacing: 0) {
            topBar(done: round?.count ?? 0)
            AsideBar(view: view)
            // Compact, so the cards get the room.
            VStack(spacing: 4) {
                Text(view.question)
                    .font(.title2.bold())
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
                    .accessibilityAddTraits(.isHeader)
                    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                if let scopeTier {
                    VStack(spacing: 2) {
                        Text("\(scopeTier.rawValue) only")
                            .font(.footnote.weight(.semibold))
                        if !typeSize.isAccessibilitySize {
                            Text("These choices also affect the overall ranking.")
                                .font(.caption)
                        }
                    }
                    .foregroundStyle(.secondary)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(scopeTier.rawValue) only. These choices also affect the overall ranking.")
                    .accessibilityIdentifier("play-scope")
                } else if !typeSize.isAccessibilitySize {
                    Text("Swipe toward your pick")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 24)
            .padding(.top, 6)
            ZStack {
                if view.round?.prompt == nil {
                    exhausted(view)
                }
                CardPairView(view: view, command: command, scoped: scopeTier != nil, onCommit: { prompt, outcome in record(prompt, outcome) }, onDetails: { details = $0 })
            }
            .frame(maxHeight: .infinity)
            controls(view)
        }
    }

    private func record(_ prompt: Prompt, _ outcome: PlayOutcome) {
        let action: Action = switch outcome {
        case .a: .judge(a: prompt.a, b: prompt.b, r: .a)
        case .b: .judge(a: prompt.a, b: prompt.b, r: .b)
        case .tie: .judge(a: prompt.a, b: prompt.b, r: .tie)
        case .skip: .skip(a: prompt.a, b: prompt.b)
        }
        model.dispatch(session.shelfID, action)
    }

    /// No pair on screen: the next one is coming, or there is none (as the web's Play says).
    @ViewBuilder
    private func exhausted(_ view: ShelfView) -> some View {
        if view.thinking {
            ProgressView()
        } else if view.entities.count < 2 {
            ContentUnavailableView("Add at least two \(view.copy.plural) to compare.", systemImage: "square.stack")
        } else if let scopeTier, view.entities.count(where: { view.tiers[$0.key] == scopeTier }) < 2 {
            ContentUnavailableView("Add at least two \(view.copy.plural) to \(scopeTier.rawValue) to compare.", systemImage: "square.stack")
        } else {
            ContentUnavailableView {
                Label(scopeTier.map { "No More Pairs in \($0.rawValue)" } ?? "No More Pairs This Session", systemImage: "checkmark.circle")
            } actions: {
                Button(scopeTier == nil ? "See Pile" : "Back to Tiers") { dismiss() }
                    .buttonStyle(.glass)
            }
            .transition(.opacity)
        }
    }

    // MARK: Chrome

    private func topBar(done: Int) -> some View {
        HandedTopBar(hand: model.handedness, close: { dismiss() }) {
            Text("\(done) done")
                .font(.subheadline.monospacedDigit().weight(.semibold))
                .contentTransition(.numericText())
            .padding(.horizontal, 18)
            .padding(.vertical, 8)
            .glassEffect(.regular, in: .capsule)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(done) done")
            .accessibilityIdentifier("play-progress")
            .animation(.smooth, value: done)
        } trailing: {
            // Balances the close button so the progress sits in the middle.
            Color.clear.frame(width: 48, height: 48)
        }
    }

    private func controls(_ view: ShelfView) -> some View {
        let prompt = view.round?.prompt
        // Spacing below the gaps between buttons, so they stay separate shapes.
        return GlassEffectContainer(spacing: 4) {
            // Labels when they fit, icons alone at the largest text sizes.
            ViewThatFits(in: .horizontal) {
                controlRow(view, labels: true)
                controlRow(view, labels: false)
            }
            .controlSize(.large)
            .padding(.horizontal, 20)
            .padding(.bottom, 8)
        }
        .disabled(prompt == nil)
    }

    private func controlRow(_ view: ShelfView, labels: Bool) -> some View {
        let prompt = view.round?.prompt
        let entities = Dictionary(view.entities.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        return HStack(spacing: 0) {
            Button {
                Haptics.play("impact")
                model.undo(view.id, within: scopeTier)
            } label: {
                Image(systemName: "arrow.uturn.backward")
                    .font(.body.weight(.semibold))
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.glass)
            .buttonBorderShape(.circle)
            .disabled(!(scopeTier == nil ? view.canUndo : view.canUndoSession ?? view.canUndo))
            .accessibilityLabel("Undo")
            .accessibilityIdentifier("play-undo")

            Spacer(minLength: 10)

            HStack(spacing: 12) {
                Button {
                    command = PlayCommand(outcome: .tie)
                } label: {
                    controlLabel("Tie", systemImage: "equal", labels: labels)
                }
                .buttonStyle(.glass)
                .accessibilityLabel("Tie")
                .accessibilityIdentifier("play-tie")

                Button {
                    command = PlayCommand(outcome: .skip)
                } label: {
                    controlLabel("Skip", systemImage: "arrow.up", labels: labels)
                }
                .buttonStyle(.glass)
                .accessibilityLabel("Skip")
                .accessibilityIdentifier("play-skip")
            }

            Spacer(minLength: 10)

            Menu {
                if let prompt {
                    ForEach([prompt.a, prompt.b], id: \.self) { key in
                        if let entity = entities[key] {
                            Section(entity.name) {
                                PairItemActions(shelfID: view.id, entity: entity, allowsTier: scopeTier == nil, onDetails: { details = $0 })
                            }
                        }
                    }
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.body.weight(.semibold))
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.glass)
            .buttonBorderShape(.circle)
            .accessibilityLabel("More")
            .accessibilityIdentifier("play-more")
        }
    }

    @ViewBuilder
    private func controlLabel(_ title: String, systemImage: String, labels: Bool) -> some View {
        if labels {
            Label(title, systemImage: systemImage)
                .font(.body.weight(.semibold))
                .fixedSize()
                .padding(.horizontal, 2)
                .frame(minHeight: 24)
        } else {
            Image(systemName: systemImage)
                .font(.body.weight(.semibold))
                .frame(width: 24, height: 24)
        }
    }

    // MARK: Start

    private func begin() async {
        await model.open(session.shelfID)
        guard let view = model.views[session.shelfID], view.loadError == nil else { return }
        // Every cover at card size, so no pair ever appears before its art.
        ImageLoader.prefetch(view.entities.compactMap(\.cover?.url), origin: model.bridge.origin, width: 190)
        await start(view)
        started = true
    }

    private func start(_ view: ShelfView) async {
        let round = view.round
        switch session.mode {
        case .quick:
            await model.startRound(view.id, .quick)
        case let .within(tier):
            // Always fresh, so the previous round's pair never shows first.
            if !(await model.startRound(view.id, .within(tier))) {
                startError = model.notice ?? "Couldn't start comparing this tier."
                model.notice = nil
            }
        case .compare:
            // Opening Compare starts a new session; a Top or Focus round started from the pile carries on.
            if round == nil || round?.goal == .quick || round?.goal == .continue || round?.prompt == nil {
                await model.startRound(view.id, .continue)
            }
        }
    }
}

/// Comparisons a conflict turned away: save those that still make sense, or let them go.
struct AsideBar: View {
    var view: ShelfView
    @Environment(AppModel.self) private var model

    var body: some View {
        if view.staleCount > 0, let keepable = view.keepable {
            HStack(spacing: 12) {
                Text("This pair changed. Review before continuing.")
                    .font(.subheadline)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if keepable > 0 {
                    Button("Save \(keepable)") { model.settleAside(view.id, keep: true) }
                        .buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("aside-keep")
                }
                Button(keepable > 0 ? "Discard" : "OK") { model.settleAside(view.id, keep: false) }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("aside-discard")
            }
            .padding(12)
            .background(Color.accentColor.opacity(0.12), in: .rect(cornerRadius: 14))
            .padding(.horizontal, 16)
            .padding(.bottom, 6)
        }
    }
}

/// What you can do with one item of the pair, from a long press on its card or the More menu:
/// skip it for this session, see its details, set its tier (not in a round within a tier, where that
/// would retire the question) or exclude it. Each action checks the item is still on screen.
struct PairItemActions: View {
    var shelfID: String
    var entity: Entity
    var allowsTier: Bool
    var onDetails: (Entity) -> Void
    @Environment(AppModel.self) private var model

    private var prompt: Prompt? { model.views[shelfID]?.round?.prompt }
    private var onScreen: Bool { prompt.map { $0.a == entity.key || $0.b == entity.key } ?? false }

    var body: some View {
        Button("Skip for This Session", systemImage: "forward") {
            guard let prompt, onScreen else { return }
            model.dispatch(shelfID, .skipSide(key: entity.key, other: entity.key == prompt.a ? prompt.b : prompt.a))
        }
        Button("Details", systemImage: "info.circle") { onDetails(entity) }
        if allowsTier {
            let current = model.views[shelfID]?.tiers[entity.key]
            Menu("Set Tier", systemImage: "square.3.layers.3d") {
                ForEach(Tier.allCases) { tier in
                    Button {
                        guard onScreen, tier != current else { return }
                        Haptics.play("select")
                        model.dispatch(shelfID, .tier(keys: [entity.key], tier: tier, before: nil))
                    } label: {
                        if tier == current { Label(tier.rawValue, systemImage: "checkmark") } else { Text(tier.rawValue) }
                    }
                }
                if current != nil {
                    Button("No Tier") {
                        guard onScreen else { return }
                        model.dispatch(shelfID, .tier(keys: [entity.key], tier: nil, before: nil))
                    }
                }
            }
        }
        Button("Exclude from Pile", systemImage: "eye.slash", role: .destructive) {
            guard onScreen else { return }
            model.dispatch(shelfID, .exclude(keys: [entity.key]))
        }
    }
}

/// The top bar of Compare and Quick tier: the close button in the corner of the hand that holds
/// the phone, `other` in the opposite corner, and `center` between them.
struct HandedTopBar<Center: View, Other: View>: View {
    var hand: Handedness
    var close: () -> Void
    @ViewBuilder var center: Center
    @ViewBuilder var trailing: Other

    var body: some View {
        GlassEffectContainer {
            HStack {
                if hand == .left { closeButton } else { trailing }
                Spacer()
                center
                Spacer()
                if hand == .left { trailing } else { closeButton }
            }
            .padding(.horizontal, 16)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
    }

    private var closeButton: some View {
        Button(action: close) {
            Image(systemName: "xmark")
                .font(.body.weight(.semibold))
                .frame(width: 26, height: 26)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .controlSize(.large)
        .accessibilityLabel("Close")
        .accessibilityIdentifier("play-close")
    }
}

/// Tie or Skip from the controls, handed to the card pair so it animates them like a gesture.
struct PlayCommand: Equatable {
    var id = UUID()
    var outcome: PlayOutcome
}

/// The two covers, blurred far out behind everything, so the glass has colour to bend.
struct PlayBackdrop: View {
    var view: ShelfView?
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    var body: some View {
        let entities = view.map { Dictionary($0.entities.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a }) } ?? [:]
        let prompt = view?.round?.prompt
        GeometryReader { proxy in
            ZStack {
                Color(.systemBackground)
                if !reduceTransparency, let prompt, let a = entities[prompt.a], let b = entities[prompt.b] {
                    HStack(spacing: 0) {
                        CoverView(entity: a, cornerRadius: 0)
                            .frame(width: proxy.size.width / 2)
                        CoverView(entity: b, cornerRadius: 0)
                            .frame(width: proxy.size.width / 2)
                    }
                    .scaleEffect(2.2)
                    .blur(radius: 60)
                    .saturation(1.3)
                    // A faint tint in light mode, deeper colour in dark.
                    .opacity(colorScheme == .dark ? 0.5 : 0.12)
                    .transition(.opacity)
                    .id(prompt)
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
            .clipped()
        }
        .animation(.easeInOut(duration: 0.5), value: prompt)
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}
