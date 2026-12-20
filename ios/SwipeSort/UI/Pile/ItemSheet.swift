import SwiftUI

/// One item's details at a medium detent: cover, where it ranks and how sure that is, its tier and
/// the suggested one, and what you can do with it.
struct ItemSheet: View {
    var shelfID: String
    var entity: Entity
    /// Off in a round within a tier: changing the tier there would retire the question.
    var allowsTierEditing = true
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    private var view: ShelfView? { model.views[shelfID] }

    var body: some View {
        let estimate = view?.estimates[entity.key]
        let tier = view?.tiers[entity.key]
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    HStack(alignment: .top, spacing: 16) {
                        CoverView(entity: entity, cornerRadius: 6)
                            .frame(width: 104)
                            .shadow(color: .black.opacity(0.18), radius: 8, y: 4)
                        VStack(alignment: .leading, spacing: 6) {
                            Text(entity.name)
                                .font(.title2.weight(.semibold))
                                .fontDesign(.serif)
                                .fixedSize(horizontal: false, vertical: true)
                            if !entity.authors.isEmpty {
                                Text(entity.authors.joined(separator: ", "))
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }

                    HStack(spacing: 10) {
                        Button {
                            dismiss()
                            Task {
                                await model.startRound(shelfID, .focus(entity.key))
                                model.startPlay(shelfID, from: "compare-\(shelfID)")
                            }
                        } label: {
                            Label("Compare", systemImage: "rectangle.on.rectangle.angled")
                                .foregroundStyle(Color.onAccent)
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.glassProminent)

                        if allowsTierEditing {
                            Menu {
                                ForEach(Tier.allCases) { option in
                                    Button(option.rawValue) {
                                        Haptics.play("select")
                                        model.dispatch(shelfID, .tier(keys: [entity.key], tier: option, before: nil))
                                    }
                                }
                                if tier != nil {
                                    Button("No Tier") { model.dispatch(shelfID, .tier(keys: [entity.key], tier: nil, before: nil)) }
                                }
                            } label: {
                                Label("Tier", systemImage: "square.3.layers.3d")
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.glass)
                        }
                    }
                    .controlSize(.large)

                    Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 12) {
                        GridRow {
                            Text("Rank").foregroundStyle(.secondary)
                            if let estimate {
                                VStack(alignment: .leading, spacing: 6) {
                                    Text("#\(Int(estimate.rank)) of \(view?.order.count ?? 0)")
                                        .font(.body.monospacedDigit().weight(.semibold))
                                    if estimate.hi > estimate.lo {
                                        Text("Likely \(Int(estimate.lo))–\(Int(estimate.hi))")
                                            .font(.subheadline.monospacedDigit())
                                            .foregroundStyle(.secondary)
                                    }
                                    RangeBar(estimate: estimate, count: view?.order.count ?? 1)
                                }
                            } else {
                                Text("Not placed yet").foregroundStyle(.secondary)
                            }
                        }
                        Divider()
                        GridRow {
                            Text("Your tier").foregroundStyle(.secondary)
                            TierChip(tier: tier, size: 28)
                        }
                        if let suggested = estimate?.suggested {
                            Divider()
                            GridRow {
                                Text("Suggested").foregroundStyle(.secondary)
                                HStack(spacing: 8) {
                                    TierChip(tier: suggested, size: 28)
                                    if estimate?.boundary == true {
                                        Text("Close to the line")
                                            .font(.footnote)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                    }
                    .padding(16)
                    .background(.fill.quinary, in: .rect(cornerRadius: 16))
                }
                .padding(20)
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(role: .close) { dismiss() }
                }
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Button("Exclude from Pile", systemImage: "eye.slash", role: .destructive) {
                            model.dispatch(shelfID, .exclude(keys: [entity.key]))
                            dismiss()
                        }
                    } label: {
                        Label("More", systemImage: "ellipsis")
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
