import SwiftUI

/// Quick tier: one item at a time, a tier pad of S to F beneath it. Tap a tier to give it and move
/// on; swipe the card up to skip it.
struct QuickTierView: View {
    var view: ShelfView
    var onDetails: (Entity) -> Void
    var onDone: () -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var drag: CGSize = .zero
    @State private var flash: Tier?
    @State private var leaving: Leaving?
    @State private var lastMove = Date.distantPast

    private struct Leaving: Equatable {
        var key: EntityKey
        var up: Bool
    }

    private var round: Round? { view.round }
    private var entities: [EntityKey: Entity] {
        Dictionary(view.entities.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
    }

    /// The queue without items that have since been excluded.
    private var queue: [EntityKey] {
        let excluded = Set(view.excluded)
        return (round?.quick ?? []).filter { entities[$0] != nil && !excluded.contains($0) }
    }

    private var currentKey: EntityKey? {
        guard let round else { return nil }
        let excluded = Set(view.excluded)
        return round.quick.dropFirst(min(round.quickIndex, round.quick.count)).first { entities[$0] != nil && !excluded.contains($0) }
    }

    private var done: Int {
        guard let round else { return 0 }
        let rest = round.quick.dropFirst(min(round.quickIndex, round.quick.count)).filter { entities[$0] != nil && !view.excluded.contains($0) }.count
        return queue.count - rest
    }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            if let key = currentKey, let entity = entities[key] {
                GeometryReader { proxy in
                    let width = min(proxy.size.width * 0.64, (proxy.size.height - 130) / 1.5)
                    VStack(spacing: 16) {
                        Spacer(minLength: 0)
                        CoverView(entity: entity, cornerRadius: 12)
                            .frame(width: width)
                            .shadow(color: .black.opacity(0.22), radius: 18, y: 10)
                            .overlay(alignment: .top) {
                                Label("Skip", systemImage: "arrow.up")
                                    .font(.headline)
                                    .foregroundStyle(.secondary)
                                    .offset(y: -44)
                                    .opacity(Double(smoothstep(0.1, 0.8, -drag.height / (proxy.size.height * PlayGesture.verticalCommit))))
                            }
                            .onTapGesture { onDetails(entity) }
                        VStack(spacing: 4) {
                            Text(entity.name)
                                .font(.title2.weight(.semibold))
                                .fontDesign(.serif)
                                .multilineTextAlignment(.center)
                                .lineLimit(2)
                            Text(subtitle(entity))
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                            Text("Pick a tier, or swipe up to skip")
                                .font(.footnote)
                                .foregroundStyle(.tertiary)
                                .padding(.top, 6)
                        }
                        .padding(.horizontal, 24)
                        Spacer(minLength: 0)
                    }
                    .frame(maxWidth: .infinity)
                    .offset(y: reduceMotion ? 0 : min(0, drag.height) * PlayGesture.follow)
                    .opacity(1 - Double(min(1, max(0, -drag.height) / (proxy.size.height * 0.6))))
                    .id(key)
                    .transition(transition)
                    .contentShape(.rect)
                    .gesture(
                        DragGesture(minimumDistance: 8)
                            .onChanged { value in
                                drag = value.translation
                                lastMove = value.time
                            }
                            .onEnded { value in
                                if PlayGesture.projected(value, lastMove: lastMove).height < -proxy.size.height * PlayGesture.verticalCommit {
                                    skip(key)
                                } else {
                                    withAnimation(.interactiveSpring(response: 0.35, dampingFraction: 0.75)) { drag = .zero }
                                }
                            }
                    )
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("quick-card")
                    .accessibilityActions {
                        Button("Skip") { skip(key) }
                        Button("Details") { onDetails(entity) }
                    }
                }
                pad(for: key)
            } else {
                finished
            }
        }
        .animation(reduceMotion ? .easeOut(duration: 0.2) : .spring(duration: 0.35, bounce: 0.15), value: currentKey)
        .sensoryFeedback(.selection, trigger: flash)
        .sensoryFeedback(.success, trigger: currentKey == nil) { _, finished in finished }
    }

    private var transition: AnyTransition {
        if reduceMotion { return .opacity }
        return .asymmetric(
            insertion: .scale(scale: 0.92).combined(with: .opacity).combined(with: .offset(y: 30)),
            removal: .opacity.combined(with: .offset(y: leaving?.up == true ? -220 : -40)).combined(with: .scale(scale: 0.9))
        )
    }

    private func subtitle(_ entity: Entity) -> String {
        let tier = view.tiers[entity.key].map { "Tier \($0.rawValue)" } ?? "No tier yet"
        return entity.byline.isEmpty ? tier : "\(entity.byline) · \(tier)"
    }

    // MARK: Chrome

    private var topBar: some View {
        GlassEffectContainer {
            HStack {
                Button { onDone() } label: {
                    Image(systemName: "xmark")
                        .font(.body.weight(.semibold))
                        .frame(width: 26, height: 26)
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .controlSize(.large)
                .accessibilityLabel("Close")
                .accessibilityIdentifier("play-close")
                Spacer()
                VStack(spacing: 5) {
                    Text("Quick tier · \(min(done + (currentKey == nil ? 0 : 1), queue.count)) of \(queue.count)")
                        .font(.subheadline.monospacedDigit().weight(.semibold))
                    ProgressView(value: queue.isEmpty ? 1 : Double(done) / Double(queue.count))
                        .frame(width: 64)
                        .tint(.accentColor)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 8)
                .glassEffect(.regular, in: .capsule)
                .accessibilityElement(children: .combine)
                Spacer()
                Button {
                    Haptics.play("impact")
                    model.undo(view.id)
                } label: {
                    Image(systemName: "arrow.uturn.backward")
                        .font(.body.weight(.semibold))
                        .frame(width: 26, height: 26)
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .controlSize(.large)
                .disabled(!view.canUndo)
                .accessibilityLabel("Undo")
            }
            .padding(.horizontal, 16)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
    }

    /// Six tier keys in glass tinted with each tier's colour, the current tier ringed.
    private func pad(for key: EntityKey) -> some View {
        let current = view.tiers[key]
        return GlassEffectContainer(spacing: 10) {
            HStack(spacing: 10) {
                ForEach(Tier.allCases) { tier in
                    Button {
                        give(key, tier)
                    } label: {
                        Text(tier.rawValue)
                            .font(.system(.title2, design: .rounded, weight: .bold))
                            .foregroundStyle(Color.tierInk)
                            .frame(maxWidth: .infinity)
                            .frame(height: 56)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.tint(tier.color.opacity(0.85)).interactive(), in: .rect(cornerRadius: 18))
                    .overlay {
                        RoundedRectangle(cornerRadius: 18)
                            .strokeBorder(Color.primary.opacity(0.8), lineWidth: current == tier ? 2.5 : 0)
                    }
                    .scaleEffect(flash == tier ? 1.1 : 1)
                    .accessibilityLabel("Tier \(tier.rawValue)\(current == tier ? ", current" : "")")
                    .accessibilityIdentifier("tier-\(tier.rawValue)")
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 12)
            .padding(.top, 8)
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    private var finished: some View {
        VStack(spacing: 18) {
            Spacer()
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 56))
                .foregroundStyle(.tint)
            Text(queue.isEmpty ? "Nothing to tier" : "All tiered")
                .font(.largeTitle.bold())
            Text(queue.isEmpty ? "Every \(view.copy.singular) already has a tier." : "\(queue.count) \(queue.count == 1 ? view.copy.singular : view.copy.plural) this round.")
                .foregroundStyle(.secondary)
            Spacer()
            Button(action: onDone) {
                Text("See Pile")
                    .font(.headline)
                    .foregroundStyle(Color.onAccent)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.glassProminent)
            .controlSize(.large)
            .padding(.horizontal, 24)
            .padding(.bottom, 12)
        }
    }

    // MARK: Actions

    private func give(_ key: EntityKey, _ tier: Tier) {
        withAnimation(.snappy(duration: 0.18)) { flash = tier }
        leaving = Leaving(key: key, up: false)
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(160))
            model.dispatch(view.id, .tier(keys: [key], tier: tier, before: nil))
            withAnimation(.snappy) { flash = nil }
        }
    }

    private func skip(_ key: EntityKey) {
        leaving = Leaving(key: key, up: true)
        model.quickSkip(view.id)
        withAnimation(.spring(duration: 0.35, bounce: 0.15)) { drag = .zero }
    }
}
