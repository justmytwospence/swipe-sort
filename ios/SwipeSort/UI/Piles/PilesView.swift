import SwiftUI

/// The list of piles: a card per pile with its top covers and how much of it is ranked.
struct PilesView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.transitions) private var transitions
    @State private var web: WebDestination?

    var body: some View {
        @Bindable var model = model
        return NavigationStack(path: $model.pilesPath) {
            content
                .navigationTitle("Piles")
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            web = WebDestination(title: "New Pile", path: "/new")
                        } label: {
                            Label("New Pile", systemImage: "plus")
                        }
                        .accessibilityIdentifier("new-pile")
                    }
                }
                .navigationDestination(for: String.self) { id in
                    if model.editorOpenedPile == id {
                        PileView(id: id)
                    } else {
                        PileView(id: id)
                            .navigationTransition(.zoom(sourceID: "pile-\(id)", in: transitions ?? namespaceFallback))
                    }
                }
                .refreshable { await model.refreshShelves() }
        }
        .modifier(PileEditorSheet(item: $web))
    }

    @Namespace private var namespaceFallback

    @ViewBuilder
    private var content: some View {
        if model.shelves.isEmpty && model.shelvesLoaded {
            ContentUnavailableView {
                Label("No Piles Yet", systemImage: "square.stack")
            } description: {
                Text("A pile is a set of books or movies you rank against each other, two at a time.")
            } actions: {
                Button { web = WebDestination(title: "New Pile", path: "/new") } label: {
                    Text("New Pile").foregroundStyle(Color.onAccent)
                }
                .buttonStyle(.glassProminent)
            }
        } else if model.shelves.isEmpty {
            ProgressView()
        } else {
            List {
                ForEach(model.shelves) { shelf in
                    Section {
                        NavigationLink(value: shelf.id) {
                            PileCard(shelf: shelf)
                        }
                        .navigationLinkIndicatorVisibility(.hidden)
                        .transitionSource("pile-\(shelf.id)", in: transitions)
                        .listRowInsets(EdgeInsets(top: 14, leading: 16, bottom: 16, trailing: 12))
                        .swipeActions(edge: .trailing) {
                            Button {
                                model.startPlay(shelf.id, from: "pile-\(shelf.id)")
                            } label: {
                                Label("Compare", systemImage: "rectangle.on.rectangle.angled")
                            }
                            .tint(.accentColor)
                            Button {
                                web = WebDestination(title: "Edit Pile", path: "/s/\(shelf.id)/edit")
                            } label: {
                                Label("Edit", systemImage: "slider.horizontal.3")
                            }
                            .tint(.gray)
                        }
                        .contextMenu {
                            Button("Compare", systemImage: "rectangle.on.rectangle.angled") {
                                model.startPlay(shelf.id, from: "pile-\(shelf.id)")
                            }
                            Button("Quick Tier", systemImage: "square.grid.3x2") {
                                model.startPlay(shelf.id, mode: .quick, from: "pile-\(shelf.id)")
                            }
                            Button("Edit Pile", systemImage: "slider.horizontal.3") {
                                web = WebDestination(title: "Edit Pile", path: "/s/\(shelf.id)/edit")
                            }
                        }
                        .accessibilityIdentifier("pile-\(shelf.id)")
                    }
                }
            }
            .listStyle(.insetGrouped)
            .listSectionSpacing(14)
        }
    }
}

/// One pile: its top covers along the top, then the name and how far ranking has got.
struct PileCard: View {
    var shelf: ShelfSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            CoverStrip(entities: shelf.top, unit: shelf.unit)
            VStack(alignment: .leading, spacing: 4) {
                Text(shelf.name)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(progressText)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ProgressView(value: Double(shelf.placed), total: Double(max(shelf.size, 1)))
                .tint(.accentColor)
                .accessibilityHidden(true)
        }
        .accessibilityElement(children: .combine)
    }

    private var progressText: String {
        if shelf.placed == 0 { return "\(shelf.unit.count(shelf.size)), none ranked yet" }
        if shelf.unplaced == 0 { return "All \(shelf.unit.count(shelf.size)) ranked" }
        return "\(shelf.placed) of \(shelf.unit.count(shelf.size)) ranked"
    }
}

/// Up to four covers side by side; empty slots keep the strip's height steady.
private struct CoverStrip: View {
    var entities: [Entity]
    var unit: Unit

    var body: some View {
        HStack(spacing: 8) {
            ForEach(0..<4, id: \.self) { index in
                if index < entities.count {
                    CoverView(entity: entities[index], cornerRadius: 5)
                        .shadow(color: .black.opacity(0.12), radius: 3, y: 2)
                } else {
                    RoundedRectangle(cornerRadius: 5)
                        .fill(.quaternary)
                        .aspectRatio(2.0 / 3.0, contentMode: .fit)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
