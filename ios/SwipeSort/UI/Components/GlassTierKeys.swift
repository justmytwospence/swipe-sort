import SwiftUI

/// One set of native tier controls, shared by Quick Tier, assignment and suggested review.
struct GlassTierKeys: View {
    let current: Tier?
    var flash: Tier? = nil
    let choose: (Tier) -> Void

    var body: some View {
        GlassEffectContainer(spacing: 6) {
            ViewThatFits(in: .horizontal) {
                row(Tier.allCases[...])
                VStack(spacing: 8) {
                    row(Tier.allCases.prefix(3))
                    row(Tier.allCases.suffix(3))
                }
            }
        }
    }

    private func row(_ tiers: ArraySlice<Tier>) -> some View {
        HStack(spacing: 8) {
            ForEach(tiers) { tier in
                Button { choose(tier) } label: {
                    Text(tier.rawValue)
                        .font(.system(.title3, design: .rounded, weight: .bold))
                        .foregroundStyle(Color.tierInk)
                        .frame(minWidth: 44, maxWidth: .infinity, minHeight: 48)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.tint(tier.color.opacity(0.85)).interactive(), in: .rect(cornerRadius: 16))
                .overlay {
                    RoundedRectangle(cornerRadius: 16)
                        .strokeBorder(Color.primary.opacity(0.8), lineWidth: current == tier ? 2.5 : 0)
                        .allowsHitTesting(false)
                }
                .scaleEffect(flash == tier ? 1.1 : 1)
                .accessibilityLabel("Tier \(tier.rawValue)")
                .accessibilityAddTraits(current == tier ? .isSelected : [])
                .accessibilityIdentifier("tier-\(tier.rawValue)")
            }
        }
    }
}
