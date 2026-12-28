import Observation
import SwiftUI

/// What the app shows, fed by the bridge: the account, the pile list and the piles that are open,
/// plus the few things only the app decides (which pile is being played, appearance).
@Observable
final class AppModel {
    enum Phase: Equatable {
        /// Waiting for the bridge to say who is signed in.
        case launching
        case signedOut
        case signedIn
    }

    /// What Play is showing, presented full screen over everything.
    struct PlaySession: Identifiable, Equatable {
        enum Mode: Equatable { case compare, quick, within(Tier) }
        var shelfID: String
        var mode: Mode
        /// The control it zooms out of (`matchedTransitionSource` in `AppModel.transitions`).
        var sourceID: String
        var id: String { "\(shelfID)-\(mode)" }
    }

    let bridge: Bridge
    let isFixture: Bool
    private(set) var phase: Phase = .launching
    private(set) var connection: BridgeConnection = .connecting
    private(set) var me: Me?
    private(set) var shelves: [ShelfSummary] = []
    private(set) var shelvesLoaded = false
    private(set) var views: [String: ShelfView] = [:]
    private(set) var syncing: [Provider: SyncStatus] = [:]
    /// The page is up but could not reach the site to say who is signed in (`me` threw `offline`).
    private(set) var accountOffline = false
    var play: PlaySession?
    /// The pile and tier just sorted: its board offers the order your comparisons give it.
    var sorted: SortedTier?
    struct SortedTier: Equatable { var shelfID: String; var tier: Tier }
    private(set) var libraryRevision = 0
    var libraryHidesContinue = false
    var requestedConnection: Provider?
    var editorOpenedPile: String?
    var editorPresented = false

    /// The Piles tab's navigation path (pile ids), so links and launch options can open a pile.
    var pilesPath: [String] = []
    /// A message for the user (a failed call), shown as an alert.
    var notice: String?
    private var openCounts: [String: Int] = [:]

    init(bridge: Bridge, isFixture: Bool) {
        self.bridge = bridge
        self.isFixture = isFixture
        if !isFixture, let cached = Cache.load() {
            // Last session's account and piles, shown read-only until the bridge is up.
            me = cached.me
            shelves = cached.shelves
            shelvesLoaded = true
            phase = cached.me == nil ? .launching : .signedIn
        }
        bridge.onEvent = { [weak self] event in self?.receive(event) }
    }

    func start() {
        bridge.start()
    }

    /// "Try Again" at launch: reload the page if it is down, else ask who is signed in again.
    func retry() {
        if connection == .ready {
            Task { await connected() }
        } else {
            bridge.start()
        }
    }

    /// The most recently active pile with something to compare, for "Continue".
    var recentShelf: ShelfSummary? {
        shelves.filter { $0.size >= 2 }.max { $0.lastActiveAt < $1.lastActiveAt }
    }

    // MARK: Events

    private func receive(_ event: BridgeEvent) {
        switch event {
        case let .connection(state):
            connection = state
            if state == .ready { Task { await connected() } }
        case let .me(me):
            apply(me: me)
        case .libraryChanged:
            libraryRevision += 1
        case let .shelves(list):
            setShelves(list)
        case let .shelf(id, view):
            if openCounts[id, default: 0] > 0 || views[id] != nil { views[id] = view }
            mirror(view)
        case let .sync(provider, status):
            let finished = syncing[provider]?.running == true && !status.running
            syncing[provider] = status
            // An import that just finished can change the piles. Not every idle push: signing out
            // pushes one too, and the list would then fail as unauthorized.
            if finished, phase == .signedIn { Task { await refreshShelves() } }
        }
    }

    private func apply(me: Me?) {
        // From the welcome screen; at launch `connected()` loads the piles itself.
        let signedIn = me != nil && phase == .signedOut
        // Another account than the one on screen: its piles are not this one's, and the page has
        // stopped pushing the piles it had open (docs/native-bridge.md).
        let switched = me != nil && self.me != nil && me?.account.id != self.me?.account.id
        self.me = me
        accountOffline = false
        phase = me == nil ? .signedOut : .signedIn
        if me == nil || switched {
            libraryRevision += 1
            libraryHidesContinue = false
            requestedConnection = nil
            editorOpenedPile = nil
            editorPresented = false
            shelves = me == nil ? [] : shelves
            views = [:]
            play = nil
            pilesPath = []
        }
        if signedIn || switched {
            // Just signed in (passkey or provider), or as someone else: load their piles.
            Task { await refreshShelves() }
        }
        persist()
    }

    private func setShelves(_ list: [ShelfSummary]) {
        shelves = list
        shelvesLoaded = true
        persist()
    }

    /// Keeps the pile list's counts in step with an open pile.
    private func mirror(_ view: ShelfView) {
        guard let index = shelves.firstIndex(where: { $0.id == view.id }) else { return }
        shelves[index].placed = view.order.count
        shelves[index].unplaced = view.unplaced.count
        shelves[index].size = view.order.count + view.unplaced.count
        shelves[index].name = view.name
        let byKey = Dictionary(view.entities.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        let top = view.order.prefix(4).compactMap { byKey[$0] }
        if !top.isEmpty { shelves[index].top = top }
    }

    private func persist() {
        guard !isFixture else { return }
        Cache.save(me: me, shelves: shelves)
    }

    /// The page is up (at launch, or again after a reload): who is signed in, the pile list, and
    /// the piles screens have open, whose pushes the new page has not started.
    private func connected() async {
        do {
            apply(me: try await bridge.me())
        } catch let error as BridgeError where error.code == "offline" {
            // Offline with no account loaded: launch says so and offers Try Again. With the cached
            // account on screen, carry on read-only.
            accountOffline = me == nil
            if me == nil {
                // Keep trying, as the launch screen promises.
                Task {
                    try? await Task.sleep(for: .seconds(5))
                    if self.accountOffline, self.connection == .ready { await self.connected() }
                }
                return
            }
        } catch {
            notice = error.localizedDescription
            return
        }
        guard phase == .signedIn else { return }
        // Quietly: a cold start offline still shows the cached piles.
        do {
            setShelves(try await bridge.shelves())
        } catch {
            if shelves.isEmpty { await run { throw error } }
        }
        for (id, count) in openCounts where count > 0 {
            await run {
                let view = try await self.bridge.openShelf(id)
                self.views[id] = view
            }
        }
    }

    // MARK: Account

    func refreshAccount() async {
        await run {
            let me = try await self.bridge.me()
            self.apply(me: me)
        }
    }

    func refreshShelves() async {
        guard phase == .signedIn else { return }
        await run {
            let list = try await self.bridge.shelves()
            self.setShelves(list)
        }
    }

    /// `signedIn` arrives after the page has loaded the account and pushed it (`me`), which moves
    /// the app on; a cancelled sheet stays on the welcome screen.
    func signIn(_ provider: Provider) async {
        await run {
            let outcome = try await self.bridge.signIn(provider)
            if outcome == .failed { self.notice = "Couldn't sign in with \(provider.title). Try again." }
        }
    }

    func passkey(_ purpose: PasskeyPurpose) async {
        await run {
            let result = try await self.bridge.passkey(purpose)
            switch result {
            case "ok": await self.refreshAccount()
            case "cancelled": break
            default: self.notice = purpose == .login ? "That passkey didn't work. Try again, or continue with Hardcover or Trakt." : "Couldn't create a passkey (\(result))."
            }
        }
    }

    func link(_ provider: Provider) async {
        do {
            let outcome = try await bridge.link(provider)
            if outcome == .failed { notice = "Couldn't connect \(provider.title)." }
        } catch let error as BridgeError where error.code == "reauth" {
            // The server wants a fresh sign-in first (`recentAuth` false); the web page has the flow.
            notice = "To connect \(provider.title), sign in again first in Sign-In Methods and Data. This proves it's still you."
        } catch {
            await run { throw error }
        }
        await refreshAccount()
    }

    func sync(_ provider: Provider) async {
        syncing[provider] = SyncStatus(running: true, fetched: nil, error: nil)
        await run { try await self.bridge.sync(provider, start: true) }
    }

    func setDisplayName(_ name: String) async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        await run { try await self.bridge.setDisplayName(trimmed.isEmpty ? nil : trimmed) }
    }

    func setHandedness(_ hand: Handedness) async {
        await run { try await self.bridge.setHandedness(hand) }
    }

    /// The account's hand, right until it says otherwise.
    var handedness: Handedness { me?.account.handedness ?? .right }

    func signOut() async {
        await run { try await self.bridge.signOut() }
        apply(me: nil)
    }

    // MARK: Piles

    /// Opens a pile for a screen; balanced by `close`. The page keeps pushing its snapshot while
    /// any screen has it open.
    func open(_ id: String) async {
        openCounts[id, default: 0] += 1
        guard openCounts[id] == 1 || views[id] == nil else { return }
        await run {
            let view = try await self.bridge.openShelf(id)
            self.views[id] = view
            self.mirror(view)
        }
    }

    func close(_ id: String) {
        openCounts[id, default: 1] -= 1
        guard openCounts[id, default: 0] <= 0 else { return }
        openCounts[id] = nil
        Task { try? await bridge.closeShelf(id) }
    }

    func dispatch(_ id: String, _ action: Action) {
        Task { await send(id, action) }
    }

    /// Like `dispatch`, but awaited: whether the page accepted the action.
    @discardableResult
    func send(_ id: String, _ action: Action) async -> Bool {
        var accepted = false
        await run {
            accepted = try await self.bridge.dispatch(id, action)
            if !accepted { self.notice = "That change couldn't be saved." }
        }
        return accepted
    }

    /// Whether the round started; a failure is in `notice`.
    @discardableResult
    func startRound(_ id: String, _ request: RoundRequest) async -> Bool {
        return await run { try await self.bridge.startRound(id, request) }
    }

    /// Whether the page moved past the current item; a failure is in `notice`.
    @discardableResult
    func quickSkip(_ id: String) async -> Bool {
        await run { try await self.bridge.quickSkip(id) }
    }

    func undo(_ id: String, within tier: Tier? = nil) {
        Task { await run { _ = try await self.bridge.undo(id, within: tier) } }
    }

    func settleAside(_ id: String, keep: Bool) {
        Task { await run { try await self.bridge.settleAside(id, keep: keep) } }
    }

    func reload(_ id: String) async {
        await run { try await self.bridge.reloadShelf(id) }
    }

    /// Starts Play on a pile, zooming from `sourceID`.
    func startPlay(_ id: String, mode: PlaySession.Mode = .compare, from sourceID: String) {
        play = PlaySession(shelfID: id, mode: mode, sourceID: sourceID)
    }

    @discardableResult
    private func run(_ work: () async throws -> Void) async -> Bool {
        do {
            try await work()
            return true
        } catch let error as BridgeError where error.code == BridgeError.notReady.code || error.code == "offline" {
            notice = connection == .offline || error.code == "offline" ? "You're offline. Changes will sync when you're back." : error.message
        } catch let error as BridgeError where error.code == "unauthorized" {
            // Signed out elsewhere or expired: the page reports it instead of navigating. `me` is
            // null then, which takes the app back to the welcome screen.
            do { apply(me: try await bridge.me()) } catch {}
        } catch {
            notice = error.localizedDescription
        }
        return false
    }
}

/// The last signed-in account and pile list, so a cold start shows them before the bridge is up.
private enum Cache {
    struct Snapshot: Codable {
        var me: Me?
        var shelves: [ShelfSummary]
    }

    static var url: URL {
        URL.cachesDirectory.appending(path: "swipesort-launch.json")
    }

    static func load() -> Snapshot? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Snapshot.self, from: data)
    }

    static func save(me: Me?, shelves: [ShelfSummary]) {
        guard let data = try? JSONEncoder().encode(Snapshot(me: me, shelves: me == nil ? [] : shelves)) else { return }
        try? data.write(to: url, options: .atomic)
    }
}
