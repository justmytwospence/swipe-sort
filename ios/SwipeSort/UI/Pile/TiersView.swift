import SwiftUI

/// Tiers S to F, by hand (Mine) or as the ranking suggests (Suggested). Mine: one scrolling row per
/// tier, so the whole board fits on a phone, over a tray of the items with no tier. Tap a cover, then
/// a tier; or drag covers between rows; or long-press for "Move to Tier". Suggested: step through
/// the differences and accept a suggestion or pick a tier (the web's review, src/ui/tierReview.ts).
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
    /// The cover a tap picked up; the next tap on a tier (or the tray) puts it there.
    @State private var selected: EntityKey?

    private var byKey: [EntityKey: Entity] {
        Dictionary(view.entities.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
    }

    var body: some View {
        ScrollView {
            VStack(spacing: mode == .mine ? 6 : 10) {
                Picker("Tiers", selection: $mode) {
                    ForEach(Mode.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .padding(.bottom, 6)
                .accessibilityIdentifier("tier-mode")

                AsideBar(view: view)
                if mode == .mine {
                    if let tier = sortedTier {
                        SortedTierPanel(tier: tier, row: mine(tier), view: view)
                    }
                    Button {
                        model.startPlay(view.id, mode: .quick, from: "compare-\(view.id)")
                    } label: {
                        Label("Quick Tier", systemImage: "square.grid.3x2")
                            .font(.headline)
                            .foregroundStyle(Color.onAccent)
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.glassProminent)
                    .disabled(view.entities.isEmpty)
                    .padding(.bottom, 2)
                    .accessibilityIdentifier("quick-tier")
                    ForEach(Tier.allCases) { tier in
                        TierRow(tier: tier, entities: mine(tier), view: view, details: $details, compact: true, current: selected, onTap: tap, onCompare: compare, onPlace: placer)
                    }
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
        .safeAreaBar(edge: .bottom) {
            if mode == .mine, !mine(nil).isEmpty || selected != nil {
                tray
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            } else if mode == .suggested, !suggestedKeys.isEmpty {
                ReviewBar(view: view, entity: currentKey.flatMap { byKey[$0] }, review: $review, differences: differences)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 6)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.smooth, value: mode)
        .animation(.snappy, value: selected)
        .sensoryFeedback(.selection, trigger: selected)
        .onChange(of: mode, initial: true) { _, mode in
            if mode == .suggested, !reviewStarted {
                review = Review(keys: differences, index: 0)
                reviewStarted = true
            }
        }
        .onChange(of: mode) { _, _ in selected = nil }
        .onDisappear { if sortedTier != nil { model.sorted = nil } }
        .onChange(of: view.tiers) { _, _ in
            // Keep the review on its course as tiers change; decided items stay in the list.
            review.keys = review.keys.filter { view.estimates[$0]?.suggested != nil }
        }
        .onChange(of: view.entities.map(\.key)) { _, keys in
            if let selected, !keys.contains(selected) { self.selected = nil }
        }
    }

    /// The items with no tier, pinned under the board so both are on screen at once. With a cover
    /// picked up from a tier, a tap here takes its tier away. A held cover is ringed and the rows
    /// that can take it outlined, so no hint takes room from the board.
    private var tray: some View {
        TierRow(tier: nil, entities: mine(nil), view: view, details: $details, compact: true, current: selected, onTap: tap, onPlace: trayPlacer)
            // A bar is offered the whole height; the row takes only its own.
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 6)
            .background(Color(.systemGroupedBackground))
    }

    // MARK: Placing

    /// What a tap on a tier does while a cover is held.
    private var placer: ((Tier?) -> Void)? {
        guard selected != nil else { return nil }
        return { place($0) }
    }

    /// The tray only takes a cover that has a tier to lose.
    private var trayPlacer: ((Tier?) -> Void)? {
        guard let selected, view.tiers[selected] != nil else { return nil }
        return { place($0) }
    }

    /// A cover tap: pick it up, put it down, or, holding another cover, put that one in this row.
    private func tap(_ entity: Entity) {
        guard let held = selected else { selected = entity.key; return }
        if held == entity.key { selected = nil }
        else if view.tiers[held] != view.tiers[entity.key] { place(view.tiers[entity.key]) }
        else { selected = entity.key }
    }

    /// Puts the held cover in `tier`. From the tray, the next item there is picked up, so a run of
    /// taps on tiers works through the tray.
    private func place(_ tier: Tier?) {
        guard let held = selected else { return }
        let tray = mine(nil)
        var next: EntityKey?
        if view.tiers[held] == nil, tier != nil, let i = tray.firstIndex(where: { $0.key == held }) {
            next = tray.indices.contains(i + 1) ? tray[i + 1].key : i > 0 ? tray[i - 1].key : nil
        }
        if view.tiers[held] != tier {
            Haptics.play("select")
            model.dispatch(view.id, .tier(keys: [held], tier: tier, before: nil))
        }
        selected = next
    }

    private var sortedTier: Tier? { model.sorted?.shelfID == view.id ? model.sorted?.tier : nil }

    /// A round of pairs from one tier, over the pile.
    private func compare(_ tier: Tier) {
        guard mine(tier).count >= 2 else {
            model.notice = "Add at least two \(view.copy.plural) to \(tier.rawValue) to sort within it."
            return
        }
        model.sorted = nil
        model.startPlay(view.id, mode: .within(tier), from: "compare-\(view.id)")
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

/// After sorting within a tier: its order by your comparisons. Nothing moves until you say so.
private struct SortedTierPanel: View {
    var tier: Tier
    var row: [Entity]
    var view: ShelfView
    @Environment(AppModel.self) private var model

    var body: some View {
        let keys = row.map(\.key)
        let ranked = view.byEstimate(keys)
        let names = Dictionary(row.map { ($0.key, $0.name) }, uniquingKeysWith: { a, _ in a })
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(ranked == keys ? "Row \(tier.rawValue) matches your comparisons." : "\(tier.rawValue) by Your Comparisons")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity, alignment: .leading)
                // One tier change moves at most this many (the server's limit).
                if ranked != keys, ranked.count <= 1000 {
                    Button("Apply to Row") {
                        Haptics.play("select")
                        model.dispatch(view.id, .tier(keys: ranked, tier: tier, before: nil))
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                    .accessibilityIdentifier("sorted-apply")
                }
                Button("Close", systemImage: "xmark") { model.sorted = nil }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.circle)
                    .controlSize(.small)
                    .accessibilityLabel(ranked == keys ? "Done" : "Keep my order")
                    .accessibilityIdentifier("sorted-close")
            }
            if ranked != keys {
                ScrollView(.horizontal) {
                    LazyHStack(spacing: 14) {
                        ForEach(Array(ranked.enumerated()), id: \.element) { index, key in
                            Text("\(Text("\(index + 1)").foregroundStyle(.secondary)) \(names[key] ?? "")")
                                .font(.footnote)
                        }
                    }
                }
                .scrollIndicators(.hidden)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(10)
        .background(Color.accentColor.opacity(0.12), in: .rect(cornerRadius: 14))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("sorted-tier")
    }
}

// MARK: - Rows

/// One tier: its letter on the tier colour, then the covers in it, wrapping or (compact) in one
/// scrolling line. A drop target.
struct TierRow: View {
    var tier: Tier?
    var entities: [Entity]
    var view: ShelfView
    @Binding var details: Entity?
    var compact = false
    var showsDifference = false
    var current: EntityKey?
    /// A tap on a cover (My tiers: pick it up); details otherwise.
    var onTap: ((Entity) -> Void)?
    /// A tap on the letter: compare within this tier, once it holds two items.
    var onCompare: ((Tier) -> Void)?
    /// While a cover is picked up: a tap on the row puts it in this tier.
    var onPlace: ((Tier?) -> Void)?
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var targeted = false

    private var coverWidth: CGFloat {
        compact ? (typeSize.isAccessibilitySize ? 52 : 36) : (typeSize.isAccessibilitySize ? 64 : 50)
    }

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            label
            Group {
                if entities.isEmpty {
                    Text(emptyText)
                        .font(.subheadline)
                        .foregroundStyle(.tertiary)
                        .padding(.horizontal, 8)
                        .frame(maxWidth: .infinity, minHeight: coverWidth * 1.5 + 12, alignment: .leading)
                } else if compact {
                    ScrollView(.horizontal) {
                        LazyHStack(spacing: 6) {
                            ForEach(entities) { entity in
                                tile(entity)
                            }
                        }
                        .padding(6)
                    }
                    .scrollIndicators(.hidden)
                    .frame(height: coverWidth * 1.5 + 12)
                } else {
                    FlowLayout(spacing: 6, lineSpacing: 6) {
                        ForEach(entities) { entity in
                            tile(entity)
                        }
                    }
                    .padding(8)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
            .onTapGesture { onPlace?(tier) }
        }
        .background(Color(.secondarySystemGroupedBackground), in: .rect(cornerRadius: 14))
        .overlay {
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(Color.accentColor.opacity(targeted ? 1 : 0.45), lineWidth: targeted || onPlace != nil ? 2 : 0)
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

    private var emptyText: String {
        if showsDifference { return "None" }
        if tier == nil { return onPlace != nil ? "No tier" : "Everything has a tier" }
        return compact ? "Tap a cover, then here" : "Drop \(view.copy.plural) here"
    }

    @ViewBuilder
    private var label: some View {
        if let onPlace {
            Button { onPlace(tier) } label: { letter(comparable: false) }
                .buttonStyle(.plain)
                .accessibilityLabel(tier.map { "Move to tier \($0.rawValue)" } ?? "No tier")
                .accessibilityIdentifier("tier-\(tier?.rawValue ?? "none")")
        } else if let tier, let onCompare, !showsDifference {
            Button { onCompare(tier) } label: { letter(comparable: entities.count >= 2) }
                .buttonStyle(.plain)
                .accessibilityLabel("Sort within \(tier.rawValue), \(entities.count)")
                .accessibilityHint(entities.count < 2 ? "Add at least two \(view.copy.plural) first." : "")
                .accessibilityIdentifier("compare-tier-\(tier.rawValue)")
        } else {
            letter(comparable: false)
        }
    }

    private func letter(comparable: Bool) -> some View {
        VStack(spacing: 2) {
            Text(tier?.rawValue ?? "–")
                .font(.system(.title2, design: .rounded, weight: .bold))
            Text("\(entities.count)")
                .font(.caption2.monospacedDigit().weight(.medium))
                .opacity(0.6)
            if comparable {
                Image(systemName: "arrow.left.arrow.right")
                    .font(.caption2.weight(.semibold))
                    .opacity(0.6)
                    .padding(.top, 2)
            }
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
                        .padding(compact ? -2 : -3)
                }
            }
            .scaleEffect(compact && current == entity.key ? 1.06 : 1)
            .opacity(showsDifference && !differs ? 0.55 : 1)
            .contentShape(.rect)
            .onTapGesture {
                if let onTap, !showsDifference { onTap(entity) } else { details = entity }
            }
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
            .accessibilityAddTraits(current == entity.key ? [.isButton, .isSelected] : .isButton)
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
                GlassTierKeys(current: mine) { decide(entity.key, $0) }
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
                .buttonStyle(.glass)
            } else {
                HStack {
                    Label(differences.isEmpty ? "Your tiers match the suggestions" : "Review complete", systemImage: "checkmark.circle.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Spacer()
                    if !differences.isEmpty {
                        Button("Review Again") { review = Review(keys: differences, index: 0) }
                            .buttonStyle(.glass)
                            .buttonBorderShape(.capsule)
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 16)
        .background(Color(.systemGroupedBackground))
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
        .buttonStyle(.glassProminent)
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
