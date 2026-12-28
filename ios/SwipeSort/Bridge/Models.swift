import Foundation

// Codable mirrors of the shapes in docs/native-bridge.md ("Shapes"). Field names match the wire
// exactly; anything the app derives lives in extensions, never in the stored properties.

typealias EntityKey = String

enum Tier: String, Codable, CaseIterable, Identifiable, Sendable {
    case S, A, B, C, D, F
    var id: String { rawValue }
}

enum Provider: String, Codable, CaseIterable, Identifiable, Sendable {
    case hardcover, trakt
    var id: String { rawValue }
    var title: String { self == .hardcover ? "Hardcover" : "Trakt" }
}

// MARK: - Account

/// The hand that holds the phone: the close button in Compare and Quick Tier sits on that side.
enum Handedness: String, Codable, CaseIterable, Identifiable, Sendable {
    case left, right
    var id: String { rawValue }
    var title: String { self == .left ? "Left" : "Right" }
}

struct Me: Codable, Equatable, Sendable {
    struct Account: Codable, Equatable, Sendable {
        var id: String
        var username: String
        var displayName: String?
        /// Absent from older pages and caches: right.
        var handedness: Handedness?
        var recentAuth: Bool
    }
    struct Connections: Codable, Equatable, Sendable {
        var hardcover: Connection
        var trakt: Connection
        subscript(provider: Provider) -> Connection {
            provider == .hardcover ? hardcover : trakt
        }
    }
    struct Passkey: Codable, Equatable, Identifiable, Sendable {
        var id: String
        var createdAt: String
        var lastUsedAt: String?
    }
    var account: Account
    var connections: Connections
    var passkeys: [Passkey]
}

struct Connection: Codable, Equatable, Sendable {
    enum State: String, Codable, Sendable { case connected, reconnect, disconnected, none }
    var available: Bool
    var state: State
    var username: String?
    var lastSyncedAt: String?
}

// MARK: - Items

struct Cover: Codable, Hashable, Sendable {
    var url: String
    var color: String?
    var width: Double?
    var height: Double?
}

struct Entity: Codable, Hashable, Identifiable, Sendable {
    enum Kind: String, Codable, Sendable { case book, series, custom, item }
    var key: EntityKey
    var kind: Kind
    var name: String
    var authors: [String]
    var covers: [Cover?]

    var id: EntityKey { key }
    var cover: Cover? { covers.first ?? nil }
    var byline: String { authors.prefix(2).joined(separator: ", ") }
}

enum Unit: String, Codable, CaseIterable, Sendable {
    case book, movie, show, season, episode, item
    /// A unit newer than this build: one such pile must not cost the reader the whole list.
    case unknown

    /// What the app tells the page it can show (`shelves`).
    static let supported = allCases.filter { $0 != .unknown }

    init(from decoder: Decoder) throws {
        self = Unit(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }
}

struct ShelfSummary: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var unit: Unit
    var name: String
    var question: String
    var lastActiveAt: String
    var size: Int
    var placed: Int
    var unplaced: Int
    var judgments: Int
    var top: [Entity]
    var preview: Bool
    var shared: Bool
}

struct Estimate: Codable, Hashable, Sendable {
    var rank: Double
    var lo: Double
    var hi: Double
    var mean: Double
    var sd: Double
    var suggested: Tier?
    var boundary: Bool
}

struct Prompt: Codable, Hashable, Sendable {
    var a: EntityKey
    var b: EntityKey
}

struct Round: Codable, Hashable, Sendable {
    enum Goal: String, Codable, Sendable { case `continue`, top, focus, quick }
    var goal: Goal
    var prompt: Prompt?
    /// Prompts answered this session.
    var count: Int
    var choices: Int
    var skips: Int
    var quick: [EntityKey]
    var quickIndex: Int
    /// A Continue round within one tier; absent from older pages.
    var compareTier: Tier?
}

struct ShelfView: Codable, Equatable, Sendable {
    enum Status: String, Codable, Sendable { case loading, saved, saving, offline, conflict, error }
    struct Copy: Codable, Equatable, Sendable {
        var singular: String
        var plural: String
    }
    var id: String
    var name: String
    var question: String
    var unit: Unit
    var copy: Copy
    var status: Status
    var message: String?
    var loadError: String?
    var staleCount: Int
    var thinking: Bool
    var canUndo: Bool
    var entities: [Entity]
    var order: [EntityKey]
    var unplaced: [EntityKey]
    var estimates: [EntityKey: Estimate]
    var tiers: [EntityKey: Tier]
    var tierOrder: [EntityKey]
    var excluded: [EntityKey]
    var round: Round?
    /// Undo inside a session within a tier; absent from older pages.
    var canUndoSession: Bool?
    /// Comparisons a conflict set aside that can still be saved; absent from older pages.
    var keepable: Int?

    /// `keys` (a tier's row, in its order) as your comparisons rank them, with those never compared
    /// last (`src/domain/tierOrder.ts`).
    func byEstimate(_ keys: [EntityKey]) -> [EntityKey] {
        let unplaced = Set(unplaced)
        let ranked = keys.filter { !unplaced.contains($0) && estimates[$0] != nil }
        let known = Set(ranked)
        let sorted = ranked.enumerated().sorted { a, b in
            let (x, y) = (estimates[a.element]!.mean, estimates[b.element]!.mean)
            return x == y ? a.offset < b.offset : x > y
        }
        return sorted.map(\.element) + keys.filter { !known.contains($0) }
    }
}

// MARK: - Requests (encoding only)

/// The web `Action` union (`src/domain/types.ts`), tagged by `t`.
enum Action: Encodable, Sendable {
    enum Result: String, Encodable, Sendable { case a, b, tie }

    case judge(a: EntityKey, b: EntityKey, r: Result)
    case skip(a: EntityKey, b: EntityKey)
    case skipSide(key: EntityKey, other: EntityKey)
    case exclude(keys: [EntityKey])
    case restore(keys: [EntityKey])
    case tier(keys: [EntityKey], tier: Tier?, before: EntityKey?)
    /// `position` is 1-based.
    case place(keys: [EntityKey], position: Int)

    private enum CodingKeys: String, CodingKey { case t, a, b, r, key, other, keys, tier, before, position }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .judge(a, b, r):
            try c.encode("judge", forKey: .t); try c.encode(a, forKey: .a); try c.encode(b, forKey: .b); try c.encode(r, forKey: .r)
        case let .skip(a, b):
            try c.encode("skip", forKey: .t); try c.encode(a, forKey: .a); try c.encode(b, forKey: .b)
        case let .skipSide(key, other):
            try c.encode("skipSide", forKey: .t); try c.encode(key, forKey: .key); try c.encode(other, forKey: .other)
        case let .exclude(keys):
            try c.encode("exclude", forKey: .t); try c.encode(keys, forKey: .keys)
        case let .restore(keys):
            try c.encode("restore", forKey: .t); try c.encode(keys, forKey: .keys)
        case let .tier(keys, tier, before):
            try c.encode("tier", forKey: .t); try c.encode(keys, forKey: .keys)
            // Both are explicit nulls on the wire, never missing.
            if let tier { try c.encode(tier, forKey: .tier) } else { try c.encodeNil(forKey: .tier) }
            if let before { try c.encode(before, forKey: .before) } else { try c.encodeNil(forKey: .before) }
        case let .place(keys, position):
            try c.encode("place", forKey: .t); try c.encode(keys, forKey: .keys); try c.encode(position, forKey: .position)
        }
    }
}

struct RoundRequest: Codable, Hashable, Sendable {
    var goal: Round.Goal
    var focus: EntityKey?
    var topN: Int?
    var fresh: Bool?
    /// Continue only: compare just the items in this tier.
    var compareTier: Tier?

    static let `continue` = RoundRequest(goal: .continue, fresh: true)
    /// A fresh round of pairs from one tier.
    static func within(_ tier: Tier) -> RoundRequest { RoundRequest(goal: .continue, fresh: true, compareTier: tier) }
    static let quick = RoundRequest(goal: .quick)
    static func top(_ n: Int) -> RoundRequest { RoundRequest(goal: .top, topN: n) }
    static func focus(_ key: EntityKey) -> RoundRequest { RoundRequest(goal: .focus, focus: key) }
}

enum PasskeyPurpose: String, Codable, Sendable { case login, create, add }

/// Results of `signIn` and `link`.
enum AuthOutcome: String, Codable, Sendable { case signedIn, linked, cancelled, failed }

struct SyncStatus: Equatable, Sendable {
    var running: Bool
    var fetched: Int?
    var error: String?
}
