import SwiftUI

struct LibraryView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var store = LibraryStore()
    @State private var searching = false
    @State private var selecting = false
    @State private var selected: Set<Int> = []
    @State private var detail: LibraryRow?
    @State private var filtering = false
    @State private var correction: LibraryCorrection?
    @State private var editor: WebDestination?
    @State private var visible = false
    var onConnection: (Provider) -> Void = { _ in }
    var onOpenPile: () -> Void = {}

    private var suppress: Bool { visible && (searching || selecting || editor != nil || detail != nil || filtering || correction != nil) }
    private var title: String {
        switch store.query.unit {
        case .book: "Books"
        case .movie: "Movies"
        case .show: "Shows"
        case .season: "Seasons"
        case .episode: "Episodes"
        case .item: store.page?.imports.first { $0.id == store.query.importId }?.name ?? "Imports"
        case .unknown: "Library"
        }
    }

    var body: some View {
        NavigationStack {
            Group {
                if store.fallback {
                    WebPage(path: "/library", title: "Library")
                } else {
                    collection
                        .searchable(text: $store.query.query, isPresented: $searching, prompt: "Search Library")
                        .searchToolbarBehavior(.minimize)
                        .toolbar { controls }
                        .safeAreaBar(edge: .bottom) { if selecting { selectionBar } }
                }
            }
            .navigationTitle("Library")
            .navigationBarTitleDisplayMode(.large)
        }
        .onAppear { visible = true }
        .onDisappear { visible = false; model.libraryHidesContinue = false }
        .onChange(of: suppress, initial: true) { _, value in model.libraryHidesContinue = value }
        .task(id: model.me?.account.id) { store.reset(owner: model.me?.account.id); finishSelection() }
        .task(id: RequestKey(owner: model.me?.account.id, query: store.query, revision: model.libraryRevision)) {
            guard model.me != nil else { return }
            await store.load(model.bridge, reset: true, debounce: true)
        }
        .sheet(item: $detail) { row in
            LibraryDetailView(unit: store.query.unit, importId: store.query.importId, row: row)
        }
        .sheet(isPresented: $filtering) {
            LibraryFilterSheet(filters: $store.query.filters, groups: store.page?.groups ?? [], canShowRemoved: store.query.unit != .item && (store.page?.removed ?? 0) > 0, books: store.query.unit == .book)
                .presentationDetents([.medium, .large])
        }
        .sheet(item: $correction) { mode in
            LibraryCorrectionSheet(mode: mode, ids: selected.sorted()) { finishSelection() }
        }
        .modifier(PileEditorSheet(item: $editor, onOpenPile: {
            finishSelection()
            onOpenPile()
        }))
    }

    private struct RequestKey: Equatable {
        var owner: String?
        var query: LibraryQuery
        var revision: Int
    }

    private var collection: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                if let page = store.page {
                    HStack(alignment: .firstTextBaseline) {
                        collectionMenu(page)
                        Spacer()
                        Text(page.matches == page.total ? "\(page.total)" : "\(page.matches) of \(page.total)")
                            .font(.subheadline.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .accessibilityLabel("\(page.matches) of \(page.total) items")
                    }
                    if let error = store.error { retry(error) }
                    if store.rows.isEmpty && !store.loading && store.error == nil {
                        if !store.query.query.isEmpty { ContentUnavailableView.search(text: store.query.query) }
                        else {
                            ContentUnavailableView(store.query.hasFilters ? "Nothing Matches" : "No \(title) Yet", systemImage: "books.vertical", description: Text(store.query.hasFilters ? "Try clearing a filter." : "Items appear here once they’re added to your library."))
                        }
                    }
                    LazyVGrid(columns: [GridItem(typeSize.isAccessibilitySize ? .flexible() : .adaptive(minimum: 96), spacing: 12, alignment: .top)], spacing: 16) {
                        ForEach(store.rows) { row in
                            tile(row)
                        }
                    }
                    if let next = page.next {
                        Button("Load More") { Task { await store.load(model.bridge, reset: false) } }
                            .buttonStyle(.glass)
                            .frame(maxWidth: .infinity)
                            .disabled(store.loading)
                            .task(id: next) { if store.error == nil { await store.load(model.bridge, reset: false) } }
                    }
                } else if let error = store.error {
                    retry(error)
                } else { ProgressView().frame(maxWidth: .infinity).padding(.vertical, 44) }
                if let me = model.me {
                    ForEach(Provider.allCases) { provider in
                        let connection = me.connections[provider]
                        if connection.state == .none || connection.state == .disconnected || connection.state == .reconnect {
                            Button(connection.state == .none ? "Connect \(provider.title)" : "Reconnect \(provider.title)", systemImage: "link") { onConnection(provider) }
                                .buttonStyle(.glass)
                                .disabled(!connection.available)
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
        .background(Color(.systemBackground))
        .refreshable { await store.load(model.bridge, reset: true) }
        .accessibilityIdentifier("native-library")
    }

    private func tile(_ row: LibraryRow) -> some View {
        Button {
            if selecting {
                if !selected.insert(row.id).inserted { selected.remove(row.id) }
            } else { detail = row }
        } label: {
            let layout = typeSize.isAccessibilitySize ? AnyLayout(HStackLayout(alignment: .top, spacing: 12)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 3))
            layout {
                CoverView(entity: row.entity, cornerRadius: 7)
                    .aspectRatio(2 / 3, contentMode: .fit)
                    .frame(width: typeSize.isAccessibilitySize ? 84 : nil)
                    .overlay(alignment: .topTrailing) {
                        if selecting {
                            Image(systemName: selected.contains(row.id) ? "checkmark.circle.fill" : "circle")
                                .font(.title3.weight(.semibold))
                                .foregroundStyle(.white)
                                .padding(6)
                                .background(.black.opacity(0.65), in: .circle)
                                .padding(5)
                        }
                    }
                VStack(alignment: .leading, spacing: 3) {
                    Text(row.entity.name).font(.subheadline.weight(.semibold)).lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                    Text(row.removed ? "Removed" : row.subtitle).font(.caption).foregroundStyle(.secondary).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel([row.entity.name, row.subtitle, row.removed ? "Removed" : ""].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(selected.contains(row.id) ? .isSelected : [])
        .accessibilityIdentifier("library-item-\(row.id)")
    }

    private func collectionMenu(_ page: LibraryPage) -> some View {
        Menu {
            if page.collections.contains("books") { collectionButton("Books", .book) }
            if page.collections.contains("movies") { collectionButton("Movies", .movie) }
            if page.collections.contains("tv") {
                Menu("TV", systemImage: "tv") {
                    collectionButton("Shows", .show)
                    collectionButton("Seasons", .season)
                    collectionButton("Episodes", .episode)
                }
            }
            if !page.imports.isEmpty {
                Menu("Imports", systemImage: "tray") {
                    ForEach(page.imports) { collectionButton($0.name, .item, importId: $0.id) }
                }
            }
        } label: {
            Label(title, systemImage: "chevron.up.chevron.down").font(.headline).lineLimit(1)
        }
        .buttonStyle(.glass)
        .accessibilityIdentifier("library-collection")
    }

    private func collectionButton(_ label: String, _ unit: Unit, importId: String? = nil) -> some View {
        Button {
            finishSelection()
            store.choose(unit, importId: importId)
        } label: {
            if store.query.unit == unit && store.query.importId == importId { Label(label, systemImage: "checkmark") }
            else { Text(label) }
        }
    }

    @ToolbarContentBuilder private var controls: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            if selecting { Button("Done", role: .confirm) { finishSelection() } }
            else { Button("Select", systemImage: "checkmark.circle") { selecting = true }.disabled(store.rows.isEmpty).accessibilityIdentifier("library-select") }
        }
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Button("Filters…", systemImage: "line.3.horizontal.decrease") { filtering = true }
                if let sorts = store.page?.sorts {
                    Menu("Sort", systemImage: "arrow.up.arrow.down") {
                        ForEach(sorts, id: \.key) { sort in
                            Button(sort.label) { store.query.sort = sort.key; store.query.direction = sort.dir }
                        }
                        Divider()
                        Button("Ascending", systemImage: "arrow.up") { store.query.direction = "asc" }
                        Button("Descending", systemImage: "arrow.down") { store.query.direction = "desc" }
                    }
                }
            } label: {
                Label("Sort and Filter", systemImage: store.query.hasFilters ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
            }
            .accessibilityIdentifier("library-controls")
        }
    }

    private var selectionBar: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                Menu {
                    Button("Clear Selection") { selected.removeAll() }
                    if store.query.unit == .book {
                        ForEach(LibraryCorrection.allCases) { mode in Button(mode.rawValue) { correction = mode } }
                    }
                } label: { Label("\(selected.count) Selected", systemImage: "ellipsis") }
                .buttonStyle(.glass)
                Spacer(minLength: 0)
                Button("Make Pile", systemImage: "plus") {
                    let unit = store.query.unit
                    var path = unit == .book ? "/new?template=blank&include=1" : "/new?type=\(unit.rawValue)&include=1"
                    if let importId = store.query.importId { path += "&import=\(importId)" }
                    editor = WebDestination(title: "New Pile", path: path, selection: selected.sorted())
                }
                .buttonStyle(.glassProminent)
                .disabled(selected.isEmpty)
                .accessibilityIdentifier("library-make-pile")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 6)
        }
    }

    private func retry(_ error: String) -> some View {
        ContentUnavailableView {
            Label("Library Unavailable", systemImage: "exclamationmark.circle")
        } description: { Text(error) } actions: {
            Button("Try Again") { Task { await store.load(model.bridge, reset: true) } }.buttonStyle(.glass)
        }
    }

    private func finishSelection() { selecting = false; selected.removeAll() }
}

private struct LibraryFilterSheet: View {
    @Binding var filters: LibraryFilters
    var groups: [LibraryPage.Filter]
    var canShowRemoved: Bool
    var books: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""

    var body: some View {
        NavigationStack {
            List {
                if search.isEmpty {
                    if books { Toggle("Unknown Form", isOn: $filters.unknownForm) }
                    if canShowRemoved { Toggle("Show Removed", isOn: $filters.showRemoved) }
                }
                ForEach(groups, id: \.key) { group in
                    let options = group.options.filter { search.isEmpty || $0.label.localizedCaseInsensitiveContains(search) }
                    if !options.isEmpty {
                        Section(group.label) {
                            ForEach(options, id: \.key) { option in
                                Toggle(isOn: Binding(get: { filters[group.key].contains(option.key) }, set: { include in
                                    var values = filters[group.key].filter { $0 != option.key }
                                    if include { values.append(option.key) }
                                    filters[group.key] = values
                                })) {
                                    HStack { Text(option.label); Spacer(); Text("\(option.count)").foregroundStyle(.secondary) }
                                }
                            }
                        }
                    }
                }
            }
            .searchable(text: $search, prompt: "Find a Filter")
            .navigationTitle("Filters")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Clear") { filters = LibraryFilters() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done", role: .confirm) { dismiss() } }
            }
        }
    }
}
