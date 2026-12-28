import SwiftUI

/// The ranking: every placed item in order with its likely range of ranks, then the ones not yet
/// placed. Drag to reorder (Edit), long-press for tier, compare, exclude and details.
struct RankingView: View {
    var view: ShelfView
    @Binding var search: String
    @Binding var searching: Bool
    @Binding var details: Entity?
    @Environment(AppModel.self) private var model
    /// The item being given a place by number.
    @State private var placing: Entity?
    @State private var position = ""

    private var byKey: [EntityKey: Entity] {
        Dictionary(view.entities.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
    }

    private func matches(_ entity: Entity) -> Bool {
        search.isEmpty || entity.name.localizedCaseInsensitiveContains(search) || entity.authors.contains { $0.localizedCaseInsensitiveContains(search) }
    }

    var body: some View {
        let entities = byKey
        let ranked = view.order.compactMap { entities[$0] }.filter(matches)
        let unplaced = view.unplaced.compactMap { entities[$0] }.filter(matches)
        List {
            if !ranked.isEmpty {
                Section {
                    heading(view.unplaced.isEmpty ? "All \(view.order.count) ranked" : "\(view.order.count) of \(view.order.count + view.unplaced.count) ranked")
                    ForEach(ranked) { entity in
                        RankRow(entity: entity, estimate: view.estimates[entity.key], tier: view.tiers[entity.key], count: view.order.count)
                            .contentShape(.rect)
                            .onTapGesture { details = entity }
                            .contextMenu { menu(for: entity) }
                    }
                    .onMove { from, to in move(from: from, to: to, in: ranked) }
                    .moveDisabled(!search.isEmpty)
                }
            }
            if !unplaced.isEmpty {
                Section {
                    heading("Not yet placed")
                    ForEach(unplaced) { entity in
                        RankRow(entity: entity, estimate: nil, tier: view.tiers[entity.key], count: view.order.count)
                            .contentShape(.rect)
                            .onTapGesture { details = entity }
                            .contextMenu { menu(for: entity) }
                    }
                } footer: {
                    Text("Compare to place these \(view.copy.plural).")
                }
            }
        }
        .listStyle(.plain)
        .searchable(text: $search, isPresented: $searching, placement: .automatic, prompt: "Search \(view.copy.plural)")
        .searchToolbarBehavior(.minimize)
        .overlay {
            if ranked.isEmpty && unplaced.isEmpty && !search.isEmpty {
                ContentUnavailableView.search(text: search)
            }
        }
        .alert("Move to Position", isPresented: Binding(get: { placing != nil }, set: { if !$0 { placing = nil } }), presenting: placing) { entity in
            TextField("1 to \(places(for: entity))", text: $position)
                .keyboardType(.numberPad)
            Button("Cancel", role: .cancel) {}
            Button("Move") {
                guard let number = Int(position.trimmingCharacters(in: .whitespaces)) else { return }
                place(entity, at: number)
            }
        } message: { entity in
            Text("Where \(entity.name) belongs. Comparisons can still adjust it.")
        }
    }

    /// How many places there are for `entity`: an item not placed yet adds one.
    private func places(for entity: Entity) -> Int {
        view.order.count + (view.order.contains(entity.key) ? 0 : 1)
    }

    private func place(_ entity: Entity, at position: Int) {
        Haptics.play("select")
        model.dispatch(view.id, .place(keys: [entity.key], position: min(max(1, position), places(for: entity))))
    }

    private func heading(_ title: String) -> some View {
        Text(title)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
            .accessibilityAddTraits(.isHeader)
            .listRowSeparator(.hidden)
            .moveDisabled(true)
    }

    private func move(from source: IndexSet, to destination: Int, in rows: [Entity]) {
        guard let index = source.first else { return }
        let key = rows[index].key
        // `onMove` counts the gap before the moved row; positions are 1-based.
        let position = destination > index ? destination : destination + 1
        Haptics.play("select")
        model.dispatch(view.id, .place(keys: [key], position: position))
    }

    @ViewBuilder
    private func menu(for entity: Entity) -> some View {
        let last = places(for: entity)
        let now = view.order.firstIndex(of: entity.key).map { $0 + 1 }
        Menu("Move in Ranking", systemImage: "arrow.up.arrow.down") {
            Button("To Top", systemImage: "arrow.up.to.line") { place(entity, at: 1) }
                .disabled(now == 1)
            Button("To Bottom", systemImage: "arrow.down.to.line") { place(entity, at: last) }
                .disabled(now == last)
            Button("To Position…", systemImage: "number") {
                position = now.map(String.init) ?? ""
                placing = entity
            }
        }
        ItemActions(shelfID: view.id, entity: entity, tier: view.tiers[entity.key], details: $details)
    }
}

/// The actions every item has, in context menus and the details sheet.
struct ItemActions: View {
    var shelfID: String
    var entity: Entity
    var tier: Tier?
    @Binding var details: Entity?
    @Environment(AppModel.self) private var model
    var showDetails = true

    var body: some View {
        Button("Compare", systemImage: "rectangle.on.rectangle.angled") {
            Task {
                await model.startRound(shelfID, .focus(entity.key))
                model.startPlay(shelfID, from: "compare-\(shelfID)")
            }
        }
        Menu("Move to Tier", systemImage: "square.3.layers.3d") {
            ForEach(Tier.allCases) { option in
                Button {
                    Haptics.play("select")
                    model.dispatch(shelfID, .tier(keys: [entity.key], tier: option, before: nil))
                } label: {
                    if option == tier { Label(option.rawValue, systemImage: "checkmark") } else { Text(option.rawValue) }
                }
            }
            if tier != nil {
                Divider()
                Button("No Tier") { model.dispatch(shelfID, .tier(keys: [entity.key], tier: nil, before: nil)) }
            }
        }
        if showDetails {
            Button("Details", systemImage: "info.circle") { details = entity }
        }
        Divider()
        Button("Exclude from Pile", systemImage: "eye.slash", role: .destructive) {
            model.dispatch(shelfID, .exclude(keys: [entity.key]))
        }
    }
}

/// Rank, cover, title and author, the likely range, and the tier.
struct RankRow: View {
    var entity: Entity
    var estimate: Estimate?
    var tier: Tier?
    var count: Int
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                stacked
            } else {
                row
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityHint("Shows details")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("rank-row")
    }

    /// At accessibility sizes: rank, cover and tier on one line, the words beneath at full width.
    private var stacked: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Text(estimate.map { "\(Int($0.rank))" } ?? "–")
                    .font(.callout.monospacedDigit().weight(.semibold))
                    .foregroundStyle(.secondary)
                CoverView(entity: entity, cornerRadius: 4)
                    .frame(width: 64)
                Spacer(minLength: 4)
                TierChip(tier: tier, size: 40)
            }
            Text(entity.name)
                .font(.body.weight(.medium))
                .fontDesign(.serif)
                .fixedSize(horizontal: false, vertical: true)
            if !entity.byline.isEmpty {
                Text(entity.byline)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let estimate, count > 1 {
                RangeBar(estimate: estimate, count: count)
            }
        }
    }

    private var row: some View {
        HStack(spacing: 12) {
            Text(estimate.map { "\(Int($0.rank))" } ?? "–")
                .font(.callout.monospacedDigit().weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(minWidth: typeSize.isAccessibilitySize ? 44 : 26, alignment: .trailing)
            CoverView(entity: entity, cornerRadius: 4)
                .frame(width: typeSize.isAccessibilitySize ? 56 : 42)
                .shadow(color: .black.opacity(0.1), radius: 2, y: 1)
            VStack(alignment: .leading, spacing: 3) {
                Text(entity.name)
                    .font(.body.weight(.medium))
                    .fontDesign(.serif)
                    .lineLimit(2)
                if !entity.byline.isEmpty {
                    Text(entity.byline)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                if let estimate, count > 1 {
                    RangeBar(estimate: estimate, count: count)
                        .padding(.top, 3)
                }
            }
            Spacer(minLength: 4)
            TierChip(tier: tier, size: 26)
        }
    }

    private var label: String {
        var parts: [String] = []
        if let estimate { parts.append("Number \(Int(estimate.rank))") }
        parts.append(entity.name)
        if !entity.byline.isEmpty { parts.append("by \(entity.byline)") }
        if let estimate, estimate.hi > estimate.lo { parts.append("likely \(Int(estimate.lo)) to \(Int(estimate.hi))") }
        parts.append(tier.map { "tier \($0.rawValue)" } ?? "no tier")
        return parts.joined(separator: ", ")
    }
}

/// Where an item could be: a band over its 90% range of ranks, with a dot at its rank. Narrow
/// means settled.
struct RangeBar: View {
    var estimate: Estimate
    var count: Int

    var body: some View {
        GeometryReader { proxy in
            let width = proxy.size.width
            let scale = { (rank: Double) in (rank - 1) / Double(max(count - 1, 1)) * width }
            ZStack(alignment: .leading) {
                Capsule().fill(.quaternary)
                Capsule()
                    .fill(Color.accentColor.opacity(0.35))
                    .frame(width: max(6, scale(estimate.hi) - scale(estimate.lo) + 6))
                    .offset(x: max(0, scale(estimate.lo) - 3))
                Circle()
                    .fill(Color.accentColor)
                    .frame(width: 6, height: 6)
                    .offset(x: min(width - 6, max(0, scale(estimate.rank) - 3)))
            }
        }
        .frame(height: 6)
        .frame(maxWidth: 140)
        .accessibilityHidden(true)
    }
}
