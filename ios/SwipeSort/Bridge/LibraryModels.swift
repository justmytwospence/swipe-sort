import Foundation

struct LibraryQuery: Codable, Equatable {
    var unit: Unit = .book
    var importId: String?
    var query = ""
    var sort: String?
    var direction: String?
    var filters = LibraryFilters()
    var offset = 0
    var limit = 60

    var hasFilters: Bool { filters != LibraryFilters() }
}

struct LibraryFilters: Codable, Equatable {
    var statuses: [String] = []
    var forms: [String] = []
    var classes: [String] = []
    var genres: [String] = []
    var unknownForm = false
    var showRemoved = false

    subscript(group: String) -> [String] {
        get {
            switch group {
            case "statuses": statuses
            case "forms": forms
            case "classes": classes
            case "genres": genres
            default: []
            }
        }
        set {
            switch group {
            case "statuses": statuses = newValue
            case "forms": forms = newValue
            case "classes": classes = newValue
            case "genres": genres = newValue
            default: break
            }
        }
    }
}

struct LibraryPage: Codable {
    struct Import: Codable, Identifiable { var id: String; var name: String }
    struct Sort: Codable { var key: String; var label: String; var dir: String }
    struct Filter: Codable {
        struct Option: Codable { var key: String; var label: String; var count: Int }
        var key: String; var label: String; var options: [Option]
    }
    var revision: Int
    var collections: [String]
    var imports: [Import]
    var sorts: [Sort]
    var groups: [Filter]
    var total: Int
    var matches: Int
    var removed: Int
    var next: Int?
    var rows: [LibraryRow]
}

struct LibraryRow: Codable, Identifiable {
    var id: Int
    var removed: Bool
    var subtitle: String
    var entity: Entity
}

struct LibraryDetail: Codable {
    struct Field: Codable { var label: String; var value: String }
    struct Book: Codable {
        struct Choice: Codable { var key: String; var label: String }
        var form: String
        var classification: String
        var formSource: String?
        var classificationSource: String?
        var labels: [String]
        var forms: [Choice]
        var classes: [Choice]
    }
    var row: LibraryRow
    var fields: [Field]
    var book: Book?
}

struct BookChange: Encodable {
    var kind: String
    var value: String?
    var labels: [String]? = nil

    private enum CodingKeys: String, CodingKey { case kind, value }
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(kind, forKey: .kind)
        if let labels { try container.encode(labels, forKey: .value) }
        else if let value { try container.encode(value, forKey: .value) }
        else { try container.encodeNil(forKey: .value) }
    }
}
