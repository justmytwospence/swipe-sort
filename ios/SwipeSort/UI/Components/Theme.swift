import SwiftUI

// Colours from the web's tokens (src/app/globals.css). The accent is the asset catalog's
// AccentColor (#244BEA light, #91AFFF dark); tier fills are pastels with dark ink in both themes.

extension Color {
    nonisolated init(hex: String) {
        var value: UInt64 = 0
        Scanner(string: hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))).scanHexInt64(&value)
        self.init(.sRGB, red: Double((value >> 16) & 0xff) / 255, green: Double((value >> 8) & 0xff) / 255, blue: Double(value & 0xff) / 255)
    }

    /// `--tier-ink`: text on a tier fill, whatever the theme.
    static let tierInk = Color(hex: "#15171b")
}

extension Tier {
    var color: Color {
        switch self {
        case .S: Color(hex: "#ffb7af")
        case .A: Color(hex: "#ffd09e")
        case .B: Color(hex: "#f7e28a")
        case .C: Color(hex: "#a2e6c5")
        case .D: Color(hex: "#a9d3ff")
        case .F: Color(hex: "#d6bdff")
        }
    }
}

/// The typeset fallback's background: one of eight dark colours picked by a hash of the title, the
/// same rule as `fallbackColor` in src/ui/Cover.tsx, so a cover without art looks alike everywhere.
enum CoverPalette {
    static let colors = ["#1f2a44", "#3a2430", "#1d3b34", "#3b2f1d", "#2b2b3d", "#173246", "#40261f", "#26332a"].map { Color(hex: $0) }

    static func color(for title: String) -> Color {
        var h: Int32 = 0
        for unit in title.utf16 { h = h &* 31 &+ Int32(unit) }
        // Math.abs on the 32-bit value; Int32.min has no positive twin, so widen first.
        return colors[Int(abs(Int64(h)) % Int64(colors.count))]
    }
}

extension Unit {
    var symbol: String {
        switch self {
        case .book: "book.closed"
        case .movie: "film"
        case .show, .season, .episode: "tv"
        case .item, .unknown: "square.stack"
        }
    }

    var plural: String {
        switch self {
        case .book: "books"
        case .movie: "movies"
        case .show: "shows"
        case .season: "seasons"
        case .episode: "episodes"
        case .item, .unknown: "items"
        }
    }

    func count(_ n: Int) -> String {
        let one = String(plural.dropLast())
        return "\(n.formatted()) \(n == 1 ? one : plural)"
    }
}
