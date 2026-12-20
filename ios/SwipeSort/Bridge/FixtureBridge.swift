import Foundation

/// Answers the bridge calls from the JSON in `Fixtures/` (docs/native-bridge.md, "Fixtures"), with
/// no network: launch with `-uiFixture`. It applies actions just enough for every screen to move
/// on: choices advance through a fixed list of pairs and end the round after ten; tiers, places,
/// exclusions and undo change the snapshot the way the real stores would.
final class FixtureBridge: Bridge {
    let origin: URL? = nil
    var onEvent: ((BridgeEvent) -> Void)?

    private var me: Me?
    private var signedIn: Bool
    private var summaries: [ShelfSummary] = []
    private var views: [String: ShelfView] = [:]
    private var history: [String: [ShelfView]] = [:]
    /// Where each pile is in its list of pairs.
    private var cursor: [String: Int] = [:]
    private var pairs: [String: [Prompt]] = [:]
    /// A round within a tier: its pairs and how far through them it is.
    private var scoped: [String: [Prompt]] = [:]
    private var scopedCursor: [String: Int] = [:]
    private var libraryVersion = 1
    private var libraryChanges: [Int: LibraryDetail.Book] = [:]

    init(signedIn: Bool = true) {
        self.signedIn = signedIn
        me = Self.load("me")
        if let hand = LaunchOptions.current.hand.flatMap(Handedness.init(rawValue:)) { me?.account.handedness = hand }
        // "Synced 2 hours ago", whenever the fixtures run.
        me?.connections.hardcover.lastSyncedAt = ISO8601DateFormatter().string(from: .now.addingTimeInterval(-2 * 3600))
        summaries = Self.load("shelves") ?? []
        for summary in summaries {
            guard let view: ShelfView = Self.load("shelf-\(summary.id)") else { continue }
            views[summary.id] = view
            pairs[summary.id] = Self.pairs(for: view)
            cursor[summary.id] = 0
        }
    }

    func start() {
        emit(.connection(.ready))
    }

    func call(_ name: String, _ args: JSON) async throws -> JSON {
        let id = args["id"]?.string ?? ""
        switch name {
        case "me":
            return signedIn ? try JSON.encode(me) : .null
        case "shelves":
            return try JSON.encode(summaries)
        case "libraryPage":
            let request = try args.decode(LibraryQuery.self)
            let rows = libraryRows(request.unit)
            var matching = rows.filter { row in
                (!row.removed || request.filters.showRemoved) &&
                    (request.query.isEmpty || [row.entity.name, row.subtitle].contains { $0.localizedCaseInsensitiveContains(request.query) }) &&
                    (request.filters.genres.isEmpty || request.filters.genres.contains(row.id.isMultiple(of: 2) ? "Fiction" : "History")) &&
                    (!request.filters.unknownForm || row.id.isMultiple(of: 3))
            }
            if request.direction == "desc" { matching.reverse() }
            let offset = min(max(0, request.offset), matching.count)
            let page = Array(matching.dropFirst(offset).prefix(max(1, min(60, request.limit))))
            return try JSON.encode(LibraryPage(revision: libraryVersion, collections: ["books", "movies", "tv", "imports"],
                imports: [.init(id: "11111111-2222-3333-4444-555555555555", name: "Fixture Import")],
                sorts: [.init(key: "title", label: "Title", dir: "asc")],
                groups: [.init(key: "genres", label: "Genre", options: [.init(key: "Fiction", label: "Fiction", count: rows.count / 2), .init(key: "History", label: "History", count: rows.count / 2)])],
                total: rows.filter { !$0.removed }.count, matches: matching.count, removed: rows.filter(\.removed).count,
                next: offset + page.count < matching.count ? offset + page.count : nil, rows: page))
        case "libraryDetail":
            let unit = Unit(rawValue: args["unit"]?.string ?? "") ?? .book
            guard case let .number(number) = args["id"], let key = Int(exactly: number),
                  let row = libraryRows(unit).first(where: { $0.id == key }) else {
                throw BridgeError(code: "not_found", message: "Item unavailable.")
            }
            return try JSON.encode(LibraryDetail(row: row, fields: [.init(label: "Source", value: unit == .book ? "Hardcover" : "Trakt")],
                book: unit == .book ? fixtureBook(key) : nil))
        case "updateBooks":
            let ids = try args["ids"]?.decode([Int].self) ?? []
            let kind = args["change"]?["kind"]?.string
            let value = args["change"]?["value"]?.string
            for id in ids {
                var book = fixtureBook(id)
                if kind == "label", let value, !book.labels.contains(value) { book.labels.append(value) }
                if kind == "form" { book.form = value ?? "unknown"; book.formSource = value == nil ? "unknown" : "override" }
                if kind == "classification" { book.classification = value ?? "unknown"; book.classificationSource = value == nil ? "unknown" : "override" }
                libraryChanges[id] = book
            }
            libraryVersion += 1
            emit(.libraryChanged)
            return .null
        case "openShelf":
            // A missing pile is a view in the error state, as the page answers.
            return try JSON.encode(views[id] ?? Self.missing(id))
        case "closeShelf", "reloadShelf":
            if let view = views[id], name == "reloadShelf" { emit(.shelf(id: id, view: view)) }
            return .null
        case "dispatch":
            guard let action = args["action"] else { return false }
            return .bool(apply(id, action))
        case "startRound":
            let goal = Round.Goal(rawValue: args["request"]?["goal"]?.string ?? "continue") ?? .continue
            if let tier = args["request"]?["compareTier"]?.string.flatMap(Tier.init(rawValue:)) {
                guard let view = views[id] else { return .null }
                let members = (view.order + view.unplaced).filter { view.tiers[$0] == tier }
                guard members.count >= 2 else { throw BridgeError(code: "invalid", message: "Assign at least two items to this tier to compare.") }
                // Every pair of the tier's members, in a fixed order.
                var list: [Prompt] = []
                for i in members.indices { for j in members.indices where j > i { list.append(Prompt(a: members[i], b: members[j])) } }
                scoped[id] = list
                scopedCursor[id] = 0
                mutate(id, record: false) { view in
                    view.round = Round(goal: .continue, prompt: nil, count: 0, choices: 0, skips: 0, recap: nil, quick: [], quickIndex: 0, compareTier: tier)
                    view.round?.prompt = self.nextPair(id)
                }
                return .null
            }
            scoped[id] = nil
            mutate(id, record: false) { view in
                if goal == .quick {
                    let untiered = (view.unplaced + view.order).filter { view.tiers[$0] == nil }
                    let quick = Array((untiered + view.order.filter { view.tiers[$0] != nil }).prefix(12))
                    view.round = Round(goal: .quick, prompt: nil, count: 0, choices: 0, skips: 0, recap: nil, quick: quick, quickIndex: 0)
                } else {
                    view.round = Round(goal: goal, prompt: nil, count: 0, choices: 0, skips: 0, recap: nil, quick: [], quickIndex: 0)
                    view.round?.prompt = self.nextPair(id)
                }
            }
            return .null
        case "quickSkip":
            mutate(id, record: false) { $0.round?.quickIndex += 1 }
            return .null
        case "undo":
            guard var stack = history[id], let previous = stack.popLast() else { return false }
            history[id] = stack
            var view = previous
            view.canUndo = !stack.isEmpty
            views[id] = view
            emit(.shelf(id: id, view: view))
            return true
        case "sync":
            guard let provider = Provider(rawValue: args["provider"]?.string ?? "") else { return .null }
            emit(.sync(provider, SyncStatus(running: true, fetched: nil, error: nil)))
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1.5))
                self.emit(.sync(provider, SyncStatus(running: false, fetched: 3, error: nil)))
            }
            return .null
        case "signIn":
            // `signedIn` comes after the account has been pushed.
            signedIn = true
            onEvent?(.me(me))
            return "signedIn"
        case "passkey":
            if args["purpose"]?.string != "add" {
                signedIn = true
                onEvent?(.me(me))
            }
            return "ok"
        case "link":
            guard let provider = Provider(rawValue: args["provider"]?.string ?? "") else { return "failed" }
            let connected = Connection(available: true, state: .connected, username: me?.account.username, lastSyncedAt: nil)
            if provider == .hardcover { me?.connections.hardcover = connected } else { me?.connections.trakt = connected }
            emit(.me(me))
            return "linked"
        case "signOut":
            signedIn = false
            emit(.me(nil))
            return .null
        case "setDisplayName":
            me?.account.displayName = args["name"]?.string
            emit(.me(me))
            return .null
        case "setHandedness":
            me?.account.handedness = args["handedness"]?.string.flatMap(Handedness.init(rawValue:))
            emit(.me(me))
            return .null
        default:
            throw BridgeError(code: "unknown_call", message: "Unknown call \(name)")
        }
    }

    private func fixtureBook(_ id: Int) -> LibraryDetail.Book {
        libraryChanges[id] ?? .init(form: id.isMultiple(of: 3) ? "unknown" : "novel", classification: "fiction", formSource: "hardcover", classificationSource: "hardcover", labels: [],
            forms: [.init(key: "novel", label: "Novel"), .init(key: "novella", label: "Novella"), .init(key: "unknown", label: "Unknown")],
            classes: [.init(key: "fiction", label: "Fiction"), .init(key: "nonfiction", label: "Nonfiction")])
    }

    private func libraryRows(_ unit: Unit) -> [LibraryRow] {
        let key = unit == .book ? "fiction" : "films"
        let source = views[key]?.entities ?? []
        guard !source.isEmpty else { return [] }
        let count = ProcessInfo.processInfo.arguments.contains("-uiLargeLibrary") ? 525 : source.count
        return (0..<count).map { index in
            var entity = source[index % source.count]
            entity.key = (unit == .book ? "b:" : "m:") + String(index + 1)
            if index >= source.count { entity.name += " · \(index + 1)" }
            return LibraryRow(id: index + 1, removed: index == count - 1, subtitle: entity.byline, entity: entity)
        }
    }

    // MARK: Actions

    private func apply(_ id: String, _ action: JSON) -> Bool {
        guard views[id] != nil, let t = action["t"]?.string else { return false }
        let keys: [EntityKey] = (try? (action["keys"] ?? .array([])).decode()) ?? []
        mutate(id, record: true) { view in
            switch t {
            case "judge", "skip", "skipSide":
                guard var round = view.round else { return }
                round.count += 1
                if t == "judge" {
                    round.choices += 1
                    if action["r"]?.string != "tie", let a = action["a"]?.string, let b = action["b"]?.string {
                        let (winner, loser) = action["r"]?.string == "a" ? (a, b) : (b, a)
                        Self.promote(winner, over: loser, in: &view)
                    }
                } else {
                    round.skips += 1
                }
                if round.count >= view.roundLength {
                    round.prompt = nil
                    round.recap = Round.Recap(choices: round.choices, skips: round.skips, moved: min(round.choices, 4))
                } else {
                    round.prompt = self.nextPair(id)
                }
                view.round = round
            case "tier":
                let tier = action["tier"]?.string.flatMap(Tier.init(rawValue:))
                view.tierOrder.removeAll { keys.contains($0) }
                for key in keys { view.tiers[key] = tier }
                if tier != nil {
                    if let before = action["before"]?.string, let index = view.tierOrder.firstIndex(of: before) {
                        view.tierOrder.insert(contentsOf: keys, at: index)
                    } else {
                        view.tierOrder.append(contentsOf: keys)
                    }
                }
                if view.round?.goal == .quick, let round = view.round, round.quick.indices.contains(round.quickIndex), keys.contains(round.quick[round.quickIndex]) {
                    view.round?.quickIndex += 1
                }
            case "place":
                guard case let .number(position) = action["position"] else { return }
                view.order.removeAll { keys.contains($0) }
                view.unplaced.removeAll { keys.contains($0) }
                let index = max(0, min(view.order.count, Int(position) - 1))
                view.order.insert(contentsOf: keys, at: index)
                Self.renumber(&view)
            case "exclude":
                view.order.removeAll { keys.contains($0) }
                view.unplaced.removeAll { keys.contains($0) }
                view.excluded.append(contentsOf: keys)
                Self.renumber(&view)
            case "restore":
                view.excluded.removeAll { keys.contains($0) }
                view.unplaced.append(contentsOf: keys)
            default:
                break
            }
        }
        return true
    }

    /// Records the snapshot for undo, changes it and pushes it, as the page does after each action.
    private func mutate(_ id: String, record: Bool, _ change: (inout ShelfView) -> Void) {
        guard var view = views[id] else { return }
        if record { history[id, default: []].append(view) }
        change(&view)
        view.canUndo = !(history[id] ?? []).isEmpty
        views[id] = view
        if let index = summaries.firstIndex(where: { $0.id == id }) {
            summaries[index].placed = view.order.count
            summaries[index].unplaced = view.unplaced.count
        }
        emit(.shelf(id: id, view: view))
    }

    /// A winner ranked below its loser moves just above it; an unplaced winner or loser is placed.
    private static func promote(_ winner: EntityKey, over loser: EntityKey, in view: inout ShelfView) {
        if !view.order.contains(loser) {
            view.unplaced.removeAll { $0 == loser }
            view.order.append(loser)
        }
        if let w = view.order.firstIndex(of: winner), let l = view.order.firstIndex(of: loser) {
            if w > l {
                view.order.remove(at: w)
                view.order.insert(winner, at: l)
            }
        } else if let l = view.order.firstIndex(of: loser) {
            view.unplaced.removeAll { $0 == winner }
            view.order.insert(winner, at: l)
        }
        renumber(&view)
    }

    private static func renumber(_ view: inout ShelfView) {
        for (index, key) in view.order.enumerated() {
            if var estimate = view.estimates[key] {
                let shift = Double(index + 1) - estimate.rank
                estimate.rank += shift
                estimate.lo = max(1, estimate.lo + shift)
                estimate.hi = min(Double(view.order.count), estimate.hi + shift)
                view.estimates[key] = estimate
            } else {
                let rank = Double(index + 1)
                view.estimates[key] = Estimate(rank: rank, lo: max(1, rank - 6), hi: min(Double(view.order.count), rank + 6), mean: 0, sd: 0.6, suggested: nil, boundary: true)
            }
        }
    }

    // MARK: Pairs

    private func nextPair(_ id: String) -> Prompt? {
        if let list = scoped[id] {
            // Within a tier: each pair once, then none (the round ends early).
            let index = scopedCursor[id, default: 0]
            scopedCursor[id] = index + 1
            return index < list.count ? list[index] : nil
        }
        guard let list = pairs[id], !list.isEmpty else { return nil }
        let index = cursor[id, default: 0]
        cursor[id] = index + 1
        return list[index % list.count]
    }

    /// The pile's opening prompt, then neighbours in the ranking and unplaced items against the
    /// middle, the way the real scheduler mixes refinement and placement.
    private static func pairs(for view: ShelfView) -> [Prompt] {
        var list: [Prompt] = []
        let order = view.order
        let curated: [(String, String)] = [
            ("Station Eleven", "Never Let Me Go"), ("Middlemarch", "Wolf Hall"), ("Circe", "The Left Hand of Darkness"),
            ("Pachinko", "East of Eden"), ("Hamnet", "Gilead"), ("Beloved", "Lincoln in the Bardo"),
            ("Normal People", "Atonement"), ("The Overstory", "Cloud Atlas"), ("Demon Copperhead", "The Goldfinch"),
            ("Rebecca", "Jane Eyre"), ("Project Hail Mary", "Dune"), ("Klara and the Sun", "The Remains of the Day"),
        ]
        let byName = Dictionary(view.entities.map { ($0.name, $0.key) }, uniquingKeysWith: { a, _ in a })
        for (a, b) in curated {
            if let ka = byName[a], let kb = byName[b] { list.append(Prompt(a: ka, b: kb)) }
        }
        if list.count < 12 {
            for (index, key) in view.unplaced.enumerated() where !order.isEmpty {
                list.append(Prompt(a: key, b: order[(order.count / 2 + index) % order.count]))
            }
            for index in stride(from: 0, to: max(0, order.count - 1), by: 2) {
                list.append(Prompt(a: order[index + 1], b: order[index]))
            }
        }
        if let first = view.round?.prompt {
            list.removeAll { $0 == first }
        }
        return list
    }

    // MARK: Loading

    private static func missing(_ id: String) -> ShelfView {
        ShelfView(id: id, name: "", question: "", unit: .book, copy: .init(singular: "book", plural: "books"), status: .error, message: nil, loadError: "This pile doesn't exist or isn't yours.", staleCount: 0, thinking: false, canUndo: false, entities: [], order: [], unplaced: [], estimates: [:], tiers: [:], tierOrder: [], excluded: [], round: nil, roundLength: 10)
    }

    private func emit(_ event: BridgeEvent) {
        // Pushes arrive after the call that caused them returns, as they do from the page.
        Task { @MainActor in self.onEvent?(event) }
    }

    private static func load<T: Decodable>(_ name: String) -> T? {
        let url = Bundle.main.url(forResource: name, withExtension: "json")
            ?? Bundle.main.url(forResource: name, withExtension: "json", subdirectory: "Fixtures")
        guard let url, let data = try? Data(contentsOf: url) else { return nil }
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            assertionFailure("Fixture \(name): \(error)")
            return nil
        }
    }
}
