import SwiftUI

@MainActor @Observable
final class LibraryStore {
    var query = LibraryQuery()
    private(set) var page: LibraryPage?
    private(set) var rows: [LibraryRow] = []
    private(set) var loading = false
    private(set) var fallback = false
    private(set) var error: String?
    private var generation = 0
    private var owner: String?
    private var loadedQuery: LibraryQuery?

    func reset(owner: String?) {
        guard owner != self.owner else { return }
        self.owner = owner
        generation += 1
        loading = false
        query = LibraryQuery()
        page = nil
        rows = []
        loadedQuery = nil
        fallback = false
        error = nil
    }

    func choose(_ unit: Unit, importId: String?) {
        guard query.unit != unit || query.importId != importId else { return }
        generation += 1
        loading = true
        rows = []
        page = nil
        error = nil
        loadedQuery = nil
        query = LibraryQuery(unit: unit, importId: importId)
    }

    func load(_ bridge: Bridge, reset: Bool, debounce: Bool = false) async {
        if !reset && (loading || page?.next == nil || loadedQuery != query) { return }
        let ticket = generation + 1
        generation = ticket
        var requested = query
        requested.offset = reset ? 0 : page?.next ?? 0
        if reset { error = nil }
        loading = true
        defer { if generation == ticket { loading = false } }
        do {
            if debounce { try await Task.sleep(for: .milliseconds(200)) }
            let result = try await bridge.libraryPage(requested)
            try Task.checkCancellation()
            guard generation == ticket else { return }
            if !reset && result.revision != page?.revision {
                await load(bridge, reset: true)
                return
            }
            if reset {
                rows = result.rows
                loadedQuery = query
            }
            else {
                let existing = Set(rows.map(\.id))
                rows.append(contentsOf: result.rows.filter { !existing.contains($0.id) })
            }
            page = result
        } catch is CancellationError {
            // A newer query or account has taken over.
        } catch {
            guard generation == ticket, !Task.isCancelled else { return }
            if (error as? BridgeError)?.code == "unknown_call" { fallback = true }
            else { self.error = error.localizedDescription }
        }
    }
}
