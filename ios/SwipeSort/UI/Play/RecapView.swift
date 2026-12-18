import SwiftUI

/// The end of a round: what you did, the top five as they stand, and another round or back to the
/// pile.
struct RecapView: View {
    var view: ShelfView
    var recap: Round.Recap
    var onAnother: () -> Void
    var onDone: () -> Void
    @State private var shown = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var top: [Entity] {
        let byKey = Dictionary(view.entities.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        return view.order.prefix(5).compactMap { byKey[$0] }
    }

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 12)
            VStack(spacing: 10) {
                Text("Round complete")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.tint)
                    .textCase(.uppercase)
                    .tracking(0.6)
                Text(headline)
                    .font(.largeTitle.bold())
                    .multilineTextAlignment(.center)
                Text(detail)
                    .font(.body)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .padding(.horizontal, 24)

            if !top.isEmpty {
                VStack(spacing: 12) {
                    Text("Your top \(top.count)")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    HStack(alignment: .bottom, spacing: 10) {
                        ForEach(Array(top.enumerated()), id: \.element.key) { index, entity in
                            VStack(spacing: 6) {
                                CoverView(entity: entity, cornerRadius: 5)
                                    .containerRelativeFrame(.horizontal) { length, _ in
                                        // Number one a size up from the rest.
                                        let unit = (length - 44 - 10 * CGFloat(top.count - 1)) / (CGFloat(top.count - 1) + 1.3)
                                        return index == 0 ? unit * 1.3 : unit
                                    }
                                    .shadow(color: .black.opacity(0.18), radius: 5, y: 3)
                                Text("\(index + 1)")
                                    .font(.subheadline.monospacedDigit().weight(.bold))
                                    .foregroundStyle(index == 0 ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
                            }
                            .offset(y: shown || reduceMotion ? 0 : 24)
                            .opacity(shown ? 1 : 0)
                            .animation(.spring(duration: 0.5, bounce: 0.2).delay(Double(index) * 0.06), value: shown)
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel("\(index + 1). \(entity.name)")
                        }
                    }
                }
                .padding(.horizontal, 22)
                .padding(.top, 36)
            }

            Spacer(minLength: 24)

            GlassEffectContainer(spacing: 12) {
                VStack(spacing: 12) {
                    Button(action: onAnother) {
                        Text("Another 10")
                            .font(.headline)
                            .foregroundStyle(Color.onAccent)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    }
                    .buttonStyle(.glassProminent)
                    .accessibilityIdentifier("recap-another")
                    Button(action: onDone) {
                        Text("See Pile")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    }
                    .buttonStyle(.glass)
                    .accessibilityIdentifier("recap-done")
                }
                .controlSize(.large)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 12)
        }
        .onAppear { shown = true }
    }

    private var headline: String {
        let choices = "\(recap.choices) choice\(recap.choices == 1 ? "" : "s")"
        return recap.moved > 0 ? "\(choices), \(recap.moved) moved" : choices
    }

    private var detail: String {
        var parts: [String] = []
        if recap.skips > 0 { parts.append("\(recap.skips) skipped") }
        parts.append(view.unplaced.isEmpty ? "\(view.order.count) ranked" : "\(view.unplaced.count) still to place")
        return parts.joined(separator: " · ")
    }
}
