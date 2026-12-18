import SwiftUI

/// The end of a round: what you did, the top five as they stand (number one large), which items
/// moved and by how much, and another round or back to the pile.
struct RecapView: View {
    var view: ShelfView
    var recap: Round.Recap
    /// The ranking when the round began (`AppModel.roundStartOrder`), to tell what moved.
    var baseline: [EntityKey]?
    var onAnother: () -> Void
    var onDone: () -> Void
    @State private var shown = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    private var byKey: [EntityKey: Entity] {
        Dictionary(view.entities.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
    }

    private var top: [Entity] {
        let entities = byKey
        return view.order.prefix(5).compactMap { entities[$0] }
    }

    /// How each item moved, by key, counted as the web counts the recap's "moved"
    /// (`movedCount`, src/domain/round.ts): places gained or lost among the items ranked both before
    /// and after, so a newly placed item does not make everything below it "move"; new placements
    /// are listed as such.
    private var changes: [EntityKey: Move] {
        guard let baseline else { return [:] }
        let order = view.order
        let ranked = Set(order)
        let before = Set(baseline)
        let startCommon = baseline.filter { ranked.contains($0) }
        let startPos = Dictionary(startCommon.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        let endCommon = order.filter { startPos[$0] != nil }
        let rank = Dictionary(order.enumerated().map { ($1, $0 + 1) }, uniquingKeysWith: { a, _ in a })
        var out: [EntityKey: Move] = [:]
        for (index, key) in endCommon.enumerated() {
            if let was = startPos[key], was != index { out[key] = Move(rank: rank[key] ?? 0, change: was - index) }
        }
        for key in order where !before.contains(key) {
            out[key] = Move(rank: rank[key] ?? 0, change: nil)
        }
        return out
    }

    /// The items that moved, biggest moves first.
    private var movers: [(Entity, Move)] {
        let entities = byKey
        return changes.compactMap { key, move in entities[key].map { ($0, move) } }
            .sorted { lhs, rhs in
                lhs.1.size != rhs.1.size ? lhs.1.size > rhs.1.size : lhs.1.rank < rhs.1.rank
            }
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(spacing: 16) {
                    header
                    if !top.isEmpty { topFive }
                    if !movers.isEmpty { moved }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 16)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicators(.hidden)

            // Side by side, so the round's results keep the room; stacked when the text is big.
            GlassEffectContainer(spacing: 12) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { buttons }
                    VStack(spacing: 12) { buttons }
                }
                .controlSize(.large)
                .dynamicTypeSize(...DynamicTypeSize.accessibility2)
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 12)
        }
        .onAppear { shown = true }
    }

    @ViewBuilder
    private var buttons: some View {
        Button(action: onDone) {
            Text("See Pile")
                .font(.headline)
                .lineLimit(1)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
        }
        .buttonStyle(.glass)
        .accessibilityIdentifier("recap-done")
        Button(action: onAnother) {
            Text("Another 10")
                .font(.headline)
                .lineLimit(1)
                .foregroundStyle(Color.onAccent)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
        }
        .buttonStyle(.glassProminent)
        .accessibilityIdentifier("recap-another")
    }

    // MARK: Sections

    private var header: some View {
        VStack(spacing: 6) {
            Text("Round complete")
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.tint)
                .textCase(.uppercase)
                .tracking(0.6)
            Text(headline)
                .font(.title.bold())
                .multilineTextAlignment(.center)
            Text(detail)
                .font(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    }

    @ViewBuilder
    private var topFive: some View {
        VStack(alignment: .leading, spacing: 10) {
            sectionTitle("Your top \(top.count)")
            if typeSize.isAccessibilitySize {
                VStack(spacing: 10) {
                    ForEach(Array(top.enumerated()), id: \.element.key) { index, entity in
                        row(entity, rank: index + 1, move: changes[entity.key], ranked: true)
                    }
                }
            } else {
                // Number one large, two to five in a grid beside it, the whole block a little
                // narrower than the screen so what moved fits beneath.
                HStack(alignment: .top, spacing: 12) {
                    cell(top[0], rank: 1)
                        .containerRelativeFrame(.horizontal) { length, _ in (length * 0.8 - 32 - 22) * 0.53 }
                    if top.count > 1 {
                        let rest = Array(top.dropFirst())
                        Grid(horizontalSpacing: 10, verticalSpacing: 10) {
                            ForEach(Array(stride(from: 0, to: rest.count, by: 2)), id: \.self) { start in
                                GridRow(alignment: .top) {
                                    ForEach(start..<min(start + 2, rest.count), id: \.self) { index in
                                        cell(rest[index], rank: index + 2)
                                    }
                                }
                            }
                        }
                        .containerRelativeFrame(.horizontal) { length, _ in (length * 0.8 - 32 - 22) * 0.47 + 10 }
                    }
                }
                .frame(maxWidth: .infinity)
            }
        }
    }

    private var moved: some View {
        let list = movers
        return VStack(alignment: .leading, spacing: 10) {
            sectionTitle("Moved this round")
            VStack(spacing: 0) {
                ForEach(Array(list.prefix(6).enumerated()), id: \.element.0.key) { index, item in
                    row(item.0, rank: item.1.rank, move: item.1)
                        .padding(.vertical, 5)
                    if index < min(list.count, 6) - 1 {
                        Divider().padding(.leading, 90)
                    }
                }
                if list.count > 6 {
                    Text("and \(list.count - 6) more")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.leading, 90)
                        .padding(.vertical, 6)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
            .background(Color(.secondarySystemBackground).opacity(0.7), in: .rect(cornerRadius: 16))
        }
    }

    // MARK: Pieces

    private func sectionTitle(_ text: String) -> some View {
        Text(text)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.secondary)
            .textCase(.uppercase)
            .tracking(0.4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }

    /// A cover in the top five with its rank and how it moved.
    private func cell(_ entity: Entity, rank: Int) -> some View {
        VStack(spacing: 6) {
            CoverView(entity: entity, cornerRadius: rank == 1 ? 10 : 6)
                .shadow(color: .black.opacity(rank == 1 ? 0.22 : 0.16), radius: rank == 1 ? 10 : 5, y: rank == 1 ? 6 : 3)
            HStack(spacing: 6) {
                Text("\(rank)")
                    .font((rank == 1 ? Font.title3 : .subheadline).monospacedDigit().weight(.bold))
                    .foregroundStyle(rank == 1 ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
                if let move = changes[entity.key] {
                    MoveBadge(move: move, compact: rank != 1)
                }
            }
        }
        .offset(y: shown || reduceMotion ? 0 : 24)
        .opacity(shown ? 1 : 0)
        .animation(.spring(duration: 0.5, bounce: 0.2).delay(Double(rank - 1) * 0.06), value: shown)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(rank). \(entity.name)\(changes[entity.key].map { ", \($0.spoken)" } ?? "")")
    }

    /// A list row. Moved: how it moved, the cover, the title and where it is now. Ranked (the top
    /// five at the largest text sizes): the rank, the cover, the title and how it moved.
    private func row(_ entity: Entity, rank: Int, move: Move?, ranked: Bool = false) -> some View {
        HStack(spacing: 12) {
            Group {
                if ranked || move == nil {
                    Text("\(rank)").font(.headline.monospacedDigit())
                } else if let move {
                    MoveBadge(move: move, compact: false)
                }
            }
            .frame(minWidth: ranked ? 28 : 52, alignment: .leading)
            CoverView(entity: entity, cornerRadius: 3)
                .frame(width: typeSize.isAccessibilitySize ? 44 : 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(entity.name)
                    .font(.subheadline.weight(.semibold))
                    .fontDesign(.serif)
                    .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                if ranked {
                    if let move { MoveBadge(move: move, compact: true) }
                } else {
                    Text(move?.isNew == true ? "Now #\(rank), newly placed" : "Now #\(rank)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(entity.name), number \(rank)\(move.map { ", \($0.spoken)" } ?? "")")
    }

    private var headline: String {
        let choices = "\(recap.choices) choice\(recap.choices == 1 ? "" : "s")"
        return recap.moved > 0 ? "\(choices), \(recap.moved) moved" : choices
    }

    private var detail: String {
        var parts: [String] = []
        if recap.skips > 0 { parts.append("\(recap.skips) skipped") }
        parts.append(view.unplaced.isEmpty ? "\(view.order.count) ranked" : "\(view.unplaced.count) still to place")
        return parts.joined(separator: " · ")
    }
}

/// How one item moved in a round: where it is now, and the places it gained (positive) or lost, or
/// `nil` when it was placed this round.
struct Move: Equatable {
    var rank: Int
    var change: Int?

    var isNew: Bool { change == nil }
    /// For sorting: new placements first, then the biggest moves.
    var size: Int { change.map(abs) ?? Int.max }

    var spoken: String {
        guard let change else { return "newly placed" }
        return change > 0 ? "up \(change)" : "down \(-change)"
    }
}

/// ↑3 in green, ↓2 in orange, or New.
struct MoveBadge: View {
    var move: Move
    var compact: Bool

    var body: some View {
        Group {
            if let change = move.change {
                Label("\(abs(change))", systemImage: change > 0 ? "arrow.up" : "arrow.down")
                    .labelStyle(BadgeLabelStyle())
                    .foregroundStyle(change > 0 ? Color.green : Color.orange)
            } else {
                Text("New")
                    .foregroundStyle(.tint)
            }
        }
        .font((compact ? Font.caption : .subheadline).weight(.bold).monospacedDigit())
        .padding(.horizontal, compact ? 5 : 8)
        .padding(.vertical, compact ? 1 : 3)
        .background(.quaternary.opacity(0.6), in: .capsule)
        .accessibilityHidden(true)
    }
}

private struct BadgeLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 2) {
            configuration.icon.imageScale(.small)
            configuration.title
        }
    }
}
