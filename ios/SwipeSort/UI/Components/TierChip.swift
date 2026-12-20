import SwiftUI

/// A tier letter on its pastel fill; a dash in an outline when there is no tier.
struct TierChip: View {
    var tier: Tier?
    var size: CGFloat = 24

    var body: some View {
        Text(tier?.rawValue ?? "–")
            .font(.system(size: size * 0.58, weight: .bold, design: .rounded))
            .foregroundStyle(tier == nil ? Color.secondary : Color.tierInk)
            .frame(width: size, height: size)
            .background {
                if let tier {
                    RoundedRectangle(cornerRadius: size * 0.28).fill(tier.color)
                } else {
                    RoundedRectangle(cornerRadius: size * 0.28).strokeBorder(.tertiary, lineWidth: 1)
                }
            }
            .accessibilityLabel(tier.map { "Tier \($0.rawValue)" } ?? "No tier")
    }
}

/// Lays children out left to right, wrapping onto new lines (tier rows).
struct FlowLayout: Layout {
    var spacing: CGFloat = 8
    var lineSpacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                y += line + lineSpacing
                x = 0
                line = 0
            }
            x += size.width + spacing
            widest = max(widest, x - spacing)
            line = max(line, size.height)
        }
        return CGSize(width: proposal.width ?? widest, height: y + line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, line: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX {
                y += line + lineSpacing
                x = bounds.minX
                line = 0
            }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            line = max(line, size.height)
        }
    }
}

/// The ranked-list SwipeSort mark and the name beside it.
struct Wordmark: View {
    var size: CGFloat = 28

    var body: some View {
        HStack(spacing: size * 0.32) {
            SortMark()
                .frame(width: size * 0.95, height: size * 0.95)
            Text("SwipeSort")
                .font(.system(size: size, weight: .bold))
                .tracking(-0.5)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("SwipeSort")
        .accessibilityAddTraits(.isHeader)
    }
}

struct SortMark: View {
    var body: some View {
        Canvas { context, size in
            let unit = min(size.width, size.height) / 100
            for (y, width) in [(28.0, 49.0), (50, 34), (72, 19)] {
                context.fill(Path(ellipseIn: CGRect(x: 16 * unit, y: (y - 6) * unit, width: 12 * unit, height: 12 * unit)), with: .foreground)
                context.fill(Path(roundedRect: CGRect(x: 35 * unit, y: (y - 6) * unit, width: width * unit, height: 12 * unit), cornerRadius: 6 * unit), with: .foreground)
            }
        }
        .foregroundStyle(.tint)
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }
}
