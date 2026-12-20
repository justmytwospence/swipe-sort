import SwiftUI

/// One pile: Ranking, Tiers or Insights, with Compare as the screen's primary action.
struct PileView: View {
    let id: String
    @Environment(AppModel.self) private var model
    @Environment(\.transitions) private var transitions
    @State private var section: Section = .ranking
    @State private var tierMode: TiersView.Mode = .mine
    @State private var search = ""
    @State private var searching = false
    @State private var details: Entity?
    @State private var web: WebDestination?
    @State private var editMode: EditMode = .inactive
    @State private var insightControls = WebControls()
    @Environment(\.dynamicTypeSize) private var typeSize

    enum Section: String, CaseIterable, Identifiable {
        case ranking = "Ranking", tiers = "Tiers", insights = "Insights"
        var id: String { rawValue }
    }

    private var view: ShelfView? { model.views[id] }
    private var summary: ShelfSummary? { model.shelves.first { $0.id == id } }

    var body: some View {
        content
            // Below the navigation bar, not in it, so the search button never sits on top of it.
            .safeAreaBar(edge: .top, spacing: 0) { sectionPicker }
            .navigationTitle(view?.name ?? summary?.name ?? "")
            .navigationBarTitleDisplayMode(.inline)
            .onChange(of: section) { _, _ in
                searching = false
                search = ""
                insightControls.reset()
                editMode = .inactive
            }
            .environment(\.editMode, $editMode)
            .toolbar {
                if section == .insights, let state = insightControls.state, state.surface == .insights {
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu("Chart", systemImage: "chart.bar.xaxis") {
                            ForEach([["history", "History"], ["uncertainty", "Uncertainty"], ["top", "Top N"], ["loops", "Loops"], ["ranges", "Ranges"]], id: \.self) { chart in
                                Button {
                                    insightControls.send("chart", value: chart[0])
                                } label: {
                                    if state.chart == chart[0] { Label(chart[1], systemImage: "checkmark") }
                                    else { Text(chart[1]) }
                                }
                            }
                            Divider()
                            Button("Previous Chart", systemImage: "chevron.left") { insightControls.send("previous") }
                            Button("Next Chart", systemImage: "chevron.right") { insightControls.send("next") }
                            Button("About This Chart", systemImage: "info.circle") { insightControls.send("about") }
                        }
                        .disabled(state.modal)
                        .accessibilityIdentifier("insights-chart")
                    }
                }
                if editMode.isEditing {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Done", role: .confirm) { withAnimation { editMode = .inactive } }
                    }
                }
                ToolbarItem(placement: .bottomBar) {
                    moreMenu
                }
                if !editMode.isEditing {
                    ToolbarSpacer(.flexible, placement: .bottomBar)
                    ToolbarItem(placement: .bottomBar) {
                        Button {
                            model.startPlay(id, from: "compare-\(id)")
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "rectangle.on.rectangle.angled")
                                if !typeSize.isAccessibilitySize { Text("Compare") }
                            }
                            .font(.headline)
                            .foregroundStyle(Color.onAccent)
                            .padding(.horizontal, 8)
                        }
                        .buttonStyle(.glassProminent)
                        .disabled((view?.entities.count ?? summary?.size ?? 0) < 2)
                        .accessibilityLabel("Compare")
                        .accessibilityIdentifier("compare")
                    }
                    .matchedTransitionSource(id: "compare-\(id)", in: transitions ?? fallback)
                }
            }
            .toolbar(.hidden, for: .tabBar)
            .sheet(item: $details) { entity in
                ItemSheet(shelfID: id, entity: entity)
            }
            .modifier(PileEditorSheet(item: $web))
            .task {
                await model.open(id)
                switch LaunchOptions.current.screen {
                case "tiers": section = .tiers
                case "suggested": section = .tiers; tierMode = .suggested
                default: break
                }
            }
            .onDisappear { model.close(id) }
    }

    @Namespace private var fallback

    /// Ranking, Tiers or Insights: segments across the width, or a menu at the largest text sizes.
    private var sectionPicker: some View {
        Group {
            if typeSize.isAccessibilitySize {
                Picker("View", selection: $section) {
                    ForEach(Section.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.menu)
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                Picker("View", selection: $section) {
                    ForEach(Section.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
            }
        }
        .accessibilityIdentifier("pile-section")
        .frame(maxWidth: 520)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder
    private var content: some View {
        if let error = view?.loadError {
            // `openShelf` answers a pile that is missing or would not load with its error.
            ContentUnavailableView {
                Label("Couldn't Load This Pile", systemImage: "exclamationmark.triangle")
            } description: {
                Text(error)
            } actions: {
                Button("Try Again") { Task { await model.reload(id) } }
                    .buttonStyle(.glass)
            }
        } else if let view {
            switch section {
            case .ranking:
                RankingView(view: view, search: $search, searching: $searching, details: $details)
            case .tiers:
                TiersView(view: view, mode: $tierMode, details: $details)
            case .insights:
                WebPage(path: "/s/\(id)?view=insights", title: "Insights", controls: insightControls)
            }
        } else {
            // An empty list while loading, so the large title binds to a scroll view from the start.
            List {}
                .listStyle(.plain)
                .overlay { ProgressView() }
        }
    }

    private var moreMenu: some View {
        Menu {
            Button("Quick Tier", systemImage: "square.grid.3x2") {
                model.startPlay(id, mode: .quick, from: "compare-\(id)")
            }
            Menu("Find Top", systemImage: "trophy") {
                ForEach([3, 5, 10], id: \.self) { n in
                    Button("Top \(n)") {
                        Task {
                            await model.startRound(id, .top(n))
                            model.startPlay(id, from: "compare-\(id)")
                        }
                    }
                }
            }
            if section == .ranking {
                Button("Reorder", systemImage: "arrow.up.arrow.down") {
                    withAnimation { editMode = .active }
                }
            }
            Divider()
            Button("Share", systemImage: "square.and.arrow.up") {
                web = WebDestination(title: "Share", path: "/s/\(id)?share=1")
            }
            Button("Edit Pile", systemImage: "slider.horizontal.3") {
                web = WebDestination(title: "Edit Pile", path: "/s/\(id)/edit")
            }
            Divider()
            Button("Undo", systemImage: "arrow.uturn.backward") {
                model.undo(id)
            }
            .disabled(!(view?.canUndo ?? false))
        } label: {
            Label("More", systemImage: "ellipsis")
        }
        .accessibilityIdentifier("pile-more")
    }
}
