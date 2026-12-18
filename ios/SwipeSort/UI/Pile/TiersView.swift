import SwiftUI

/// Tiers S to F, by hand (Mine) or as the ranking suggests (Suggested). Mine: drag covers between
/// rows, or long-press for "Move to Tier". Suggested: step through the differences and accept a
/// suggestion or pick a tier (the web's review, src/ui/tierReview.ts).
struct TiersView: View {
    enum Mode: String, CaseIterable, Identifiable {
        case mine = "Mine", suggested = "Suggested"
        var id: String { rawValue }
    }

    var view: ShelfView
    @Binding var mode: Mode
    @Binding var details: Entity?
    @Environment(AppModel.self) private var model
    @State private var review = Review(keys: [], index: 0)
    @State private var reviewStarted = false

    private var byKey: [EntityKey: Entity] {
        Dictionary(view.entities.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                Picker("Tiers", selection: $mode) {
                    ForEach(Mode.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .padding(.bottom, 6)
                .accessibilityIdentifier("tier-mode")

                if mode == .mine {
                    ForEach(Tier.allCases) { tier in
                        TierRow(tier: tier, entities: mine(tier), view: view, details: $details)
                    }
                    TierRow(tier: nil, entities: mine(nil), view: view, details: $details)
                } else {
                    if suggestedKeys.isEmpty {
                        ContentUnavailableView("No Suggestions Yet", systemImage: "wand.and.sparkles", description: Text("Compare \(view.copy.plural) and the ranking will suggest tiers."))
                    }
                    ForEach(Tier.allCases) { tier in
                        TierRow(tier: tier, entities: suggested(tier), view: view, details: $details, showsDifference: true, current: currentKey)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 24)
        }
        .background(Color(.systemGroupedBackground))
        .safeAreaInset(edge: .bottom) {
            if mode == .suggested, !suggestedKeys.isEmpty {
                ReviewBar(view: view, entity: currentKey.flatMap { byKey[$0] }, review: $review, differences: differences)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 6)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.smooth, value: mode)
        .onChange(of: mode, initial: true) { _, mode in
            if mode == .suggested, !reviewStarted {
                review = Review(keys: differences, index: 0)
                reviewStarted = true
            }
        }
        .onChange(of: view.tiers) { _, _ in
            // Keep the review on its course as tiers change; decided items stay in the list.
            review.keys = review.keys.filter { view.estimates[$0]?.suggested != nil }
        }
    }

    // MARK: Data

    private func mine(_ tier: Tier?) -> [Entity] {
        let entities = byKey
        if let tier {
            let keys = view.tierOrder.filter { view.tiers[$0] == tier }
            let rest = view.order.filter { view.tiers[$0] == tier && !keys.contains($0) }
            return (keys + rest).compactMap { entities[$0] }
        }
        return (view.order + view.unplaced).filter { view.tiers[$0] == nil }.compactMap { entities[$0] }
    }

    private var suggestedKeys: [EntityKey] {
        view.order.filter { view.estimates[$0]?.suggested != nil }
    }

    private func suggested(_ tier: Tier) -> [Entity] {
        let entities = byKey
        return view.order.filter { view.estimates[$0]?.suggested == tier }.compactMap { entities[$0] }
    }

    /// Items whose suggested tier is not the one you gave them, in ranking order.
    private var differences: [EntityKey] {
        suggestedKeys.filter { view.estimates[$0]?.suggested != view.tiers[$0] }
    }

    private var currentKey: EntityKey? {
        review.keys.indices.contains(review.index) ? review.keys[review.index] : nil
    }
}

/// The review's position: the items to step through and where you are (`src/ui/tierReview.ts`).
struct Review: Equatable {
    var keys: [EntityKey]
    var index: Int

    mutating func move(_ step: Int, decided: Bool = false) {
        let max = decided ? keys.count : Swift.max(0, keys.count - 1)
        index = Swift.max(0, Swift.min(max, index + step))
    }
}

// MARK: - Rows

/// One tier: its letter on the tier colour, then the covers in it, wrapping. A drop target.
struct TierRow: View {
    var tier: Tier?
    var entities: [Entity]
    var view: ShelfView
    @Binding var details: Entity?
    var showsDifference = false
    var current: EntityKey?
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var targeted = false

    private var coverWidth: CGFloat { typeSize.isAccessibilitySize ? 64 : 50 }

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            label
            Group {
                if entities.isEmpty {
                    Text(showsDifference ? "None" : tier == nil ? "Everything has a tier" : "Drop \(view.copy.plural) here")
                        .font(.subheadline)
                        .foregroundStyle(.tertiary)
                        .frame(maxWidth: .infinity, minHeight: coverWidth * 1.5, alignment: .leading)
                } else {
                    FlowLayout(spacing: 6, lineSpacing: 6) {
                        ForEach(entities) { entity in
                            tile(entity)
                        }
                    }
                }
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Color(.secondarySystemGroupedBackground), in: .rect(cornerRadius: 14))
        .overlay {
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(Color.accentColor, lineWidth: targeted ? 2 : 0)
        }
        .clipShape(.rect(cornerRadius: 14))
        .dropDestination(for: String.self) { keys, _ in
            guard !showsDifference, !keys.isEmpty else { return false }
            Haptics.play("select")
            model.dispatch(view.id, .tier(keys: keys, tier: tier, before: nil))
            return true
        } isTargeted: { targeted = $0 }
        .animation(.snappy, value: entities.map(\.key))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(tier.map { "Tier \($0.rawValue), \(entities.count)" } ?? "No tier, \(entities.count)")
    }

    @ViewBuilder
    private var label: some View {
        VStack(spacing: 2) {
            Text(tier?.rawValue ?? "–")
                .font(.system(.title2, design: .rounded, weight: .bold))
            Text("\(entities.count)")
                .font(.caption2.monospacedDigit().weight(.medium))
                .opacity(0.6)
        }
        .foregroundStyle(tier == nil ? Color.secondary : Color.tierInk)
        .frame(width: typeSize.isAccessibilitySize ? 64 : 46)
        .frame(maxHeight: .infinity)
        .background(tier?.color ?? Color(.tertiarySystemFill))
    }

    private func tile(_ entity: Entity) -> some View {
        let mine = view.tiers[entity.key]
        let suggestion = view.estimates[entity.key]?.suggested
        let differs = showsDifference && suggestion != mine
        return CoverView(entity: entity, cornerRadius: 4)
            .frame(width: coverWidth)
            .overlay(alignment: .bottom) {
                if differs {
                    Text("\(mine?.rawValue ?? "–")→\(suggestion?.rawValue ?? "–")")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 4)
                        .padding(.vertical, 1)
                        .background(.black.opacity(0.65), in: .capsule)
                        .padding(.bottom, 3)
                        .dynamicTypeSize(.large)
                }
            }
            .overlay {
                if current == entity.key {
                    RoundedRectangle(cornerRadius: 5)
                        .strokeBorder(Color.accentColor, lineWidth: 2.5)
                        .padding(-3)
                }
            }
            .opacity(showsDifference && !differs ? 0.55 : 1)
            .contentShape(.rect)
            .onTapGesture { details = entity }
            .draggable(entity.key) {
                CoverView(entity: entity, cornerRadius: 4)
                    .frame(width: coverWidth * 1.2)
                    .environment(model)
            }
            .contextMenu {
                ItemActions(shelfID: view.id, entity: entity, tier: mine, details: $details)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(entity.name), \(mine.map { "tier \($0.rawValue)" } ?? "no tier")\(showsDifference ? ", suggested \(suggestion?.rawValue ?? "none")" : "")")
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("tier-tile")
            .accessibilityActions {
                ForEach(Tier.allCases) { option in
                    Button("Move to tier \(option.rawValue)") {
                        model.dispatch(view.id, .tier(keys: [entity.key], tier: option, before: nil))
                    }
                }
            }
    }
}

// MARK: - Review

/// The suggested-tier review: the current item, Use suggestion, a tier pad, previous and next.
private struct ReviewBar: View {
    var view: ShelfView
    var entity: Entity?
    @Binding var review: Review
    var differences: [EntityKey]
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(spacing: 14) {
            if let entity {
                let mine = view.tiers[entity.key]
                let suggestion = view.estimates[entity.key]?.suggested
                let large = typeSize.isAccessibilitySize
                HStack(alignment: large ? .top : .center, spacing: 12) {
                    CoverView(entity: entity, cornerRadius: 4)
                        .frame(width: large ? 48 : 40)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(entity.name)
                            .font(.headline)
                            .fontDesign(.serif)
                            .lineLimit(large ? 3 : 2)
                        Text("Yours \(mine?.rawValue ?? "–") · Suggested \(suggestion?.rawValue ?? "–")")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .lineLimit(large ? 2 : 1)
                    }
                    Spacer(minLength: 0)
                    if let suggestion, !large {
                        useButton(entity.key, suggestion, mine: mine)
                    }
                }
                // At the largest sizes the button gets a row of its own.
                if let suggestion, large {
                    useButton(entity.key, suggestion, mine: mine)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                // Six 44-point targets across the full width.
                HStack(spacing: 0) {
                    ForEach(Tier.allCases) { tier in
                        Button { decide(entity.key, tier) } label: {
                            Text(tier.rawValue)
                                .font(.system(.title3, design: .rounded, weight: .bold))
                                .foregroundStyle(Color.tierInk)
                                .frame(width: 44, height: 44)
                                .background(tier.color, in: .circle)
                                .overlay {
                                    Circle()
                                        .strokeBorder(Color.primary, lineWidth: mine == tier ? 2.5 : 0)
                                        .padding(-4)
                                }
                        }
                        .buttonStyle(.plain)
                        .frame(maxWidth: .infinity)
                        .accessibilityLabel("Tier \(tier.rawValue)")
                        .accessibilityAddTraits(mine == tier ? .isSelected : [])
                    }
                }
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                HStack {
                    Button { review.move(-1) } label: {
                        Label("Previous", systemImage: "chevron.left")
                            .frame(minHeight: 44)
                    }
                    .labelStyle(StepLabelStyle(iconOnly: large))
                    .disabled(review.index == 0)
                    .accessibilityLabel("Previous")
                    Spacer()
                    Text("\(review.index + 1) of \(review.keys.count)")
                        .font(.subheadline.monospacedDigit())
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button { review.move(1) } label: {
                        Label("Next", systemImage: "chevron.right")
                            .frame(minHeight: 44)
                    }
                    .labelStyle(StepLabelStyle(iconOnly: large, trailingIcon: true))
                    .disabled(review.index >= review.keys.count - 1)
                    .accessibilityLabel("Next")
                }
                .font(.subheadline.weight(.semibold))
                .buttonStyle(.borderless)
                .padding(.bottom, -6)
            } else {
                HStack {
                    Label(differences.isEmpty ? "Your tiers match the suggestions" : "Review complete", systemImage: "checkmark.circle.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Spacer()
                    if !differences.isEmpty {
                        Button("Review Again") { review = Review(keys: differences, index: 0) }
                            .buttonStyle(.bordered)
                            .buttonBorderShape(.capsule)
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 16)
        .glassEffect(.regular, in: .rect(cornerRadius: 28))
        .sensoryFeedback(.selection, trigger: review.index)
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    }

    private func useButton(_ key: EntityKey, _ suggestion: Tier, mine: Tier?) -> some View {
        Button { decide(key, suggestion) } label: {
            Text("Use \(suggestion.rawValue)")
                .font(.headline)
                .foregroundStyle(Color.onAccent)
                .frame(minHeight: 30)
        }
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(.capsule)
        .disabled(mine == suggestion)
        .accessibilityIdentifier("use-suggestion")
    }

    private func decide(_ key: EntityKey, _ tier: Tier) {
        model.dispatch(view.id, .tier(keys: [key], tier: tier, before: nil))
        withAnimation(.snappy) { review.move(1, decided: true) }
    }
}

/// Previous and Next: words and a chevron, or the chevron alone at the largest text sizes.
private struct StepLabelStyle: LabelStyle {
    var iconOnly = false
    var trailingIcon = false

    func makeBody(configuration: Configuration) -> some View {
        if iconOnly {
            configuration.icon
                .frame(minWidth: 44, minHeight: 44)
        } else {
            HStack(spacing: 6) {
                if trailingIcon {
                    configuration.title
                    configuration.icon
                } else {
                    configuration.icon
                    configuration.title
                }
            }
        }
    }
}
