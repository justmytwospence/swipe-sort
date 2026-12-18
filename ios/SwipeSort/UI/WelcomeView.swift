import SwiftUI

/// Signed out: what SwipeSort does, shown as a comparison in progress, and the ways in.
struct WelcomeView: View {
    @Environment(AppModel.self) private var model
    @State private var web: WebDestination?
    @State private var busy = false

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                Hero()
                    .frame(height: 270)
                    .padding(.top, 28)

                VStack(spacing: 12) {
                    Wordmark(size: 34)
                    Text("Rank everything you've read and watched, two at a time.")
                        .font(.title3)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 32)
                .padding(.top, 20)

                GlassEffectContainer(spacing: 12) {
                    VStack(spacing: 12) {
                        Button {
                            act { await model.passkey(.login) }
                        } label: {
                            Label("Sign In with a Passkey", systemImage: "person.badge.key.fill")
                                .font(.headline)
                                .foregroundStyle(Color.onAccent)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                        }
                        .buttonStyle(.glassProminent)
                        .accessibilityIdentifier("signin-passkey")

                        Button {
                            act { await model.passkey(.create) }
                        } label: {
                            Text("Create a Passkey")
                                .font(.headline)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                        }
                        .buttonStyle(.glass)

                        HStack(spacing: 12) {
                            ForEach(Provider.allCases) { provider in
                                Button {
                                    act { await model.signIn(provider) }
                                } label: {
                                    Text(provider.title)
                                        .font(.headline)
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 6)
                                }
                                .buttonStyle(.glass)
                                .accessibilityLabel("Continue with \(provider.title)")
                            }
                        }
                    }
                    .controlSize(.large)
                    .disabled(busy)
                }
                .padding(.horizontal, 24)
                .padding(.top, 32)

                Text("Hardcover and Trakt bring in what you've read and watched.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)
                    .padding(.top, 14)

                HStack(spacing: 20) {
                    Button("How It Works") { web = WebDestination(title: "How It Works", path: "/methodology") }
                    Button("Privacy") { web = WebDestination(title: "Privacy", path: "/privacy") }
                }
                .font(.footnote.weight(.medium))
                .padding(.top, 24)
                .padding(.bottom, 16)
            }
            .frame(maxWidth: 520)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Color(.systemBackground))
        .sheet(item: $web) { WebSheet(destination: $0) }
    }

    private func act(_ work: @escaping () async -> Void) {
        busy = true
        Task {
            await work()
            busy = false
        }
    }
}

/// Two covers mid-comparison: the left one chosen, ringed and checked, the right one turning away.
/// Public-domain first-edition art (The Great Gatsby, 1925; Pride and Prejudice, the 1894 Peacock
/// edition), bundled, so nothing here needs the network.
private struct Hero: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var lean: CGFloat = 0

    var body: some View {
        GeometryReader { proxy in
            let width = min(150, proxy.size.height * 0.84 / 1.5)
            ZStack {
                // Glow from the chosen side.
                Circle()
                    .fill(Color.accentColor.opacity(0.18))
                    .frame(width: width * 2.4)
                    .blur(radius: 50)
                    .offset(x: -width * 0.4)
                PlayCard(entity: sample("The Great Gatsby", "F. Scott Fitzgerald", art: "WelcomeGatsby"), width: width, pose: CardPose(scale: 1, lift: lean, ring: lean, badge: lean), caption: false)
                    .scaleEffect(1 + 0.08 * lean)
                    .offset(x: -width * 0.56 - 8 * lean)
                    .zIndex(1)
                PlayCard(entity: sample("Pride and Prejudice", "Jane Austen", art: "WelcomePride"), width: width, pose: CardPose(dim: 0.3 * lean), caption: false)
                    .scaleEffect(1 - 0.08 * lean)
                    .rotationEffect(.degrees(4 * lean), anchor: .bottom)
                    .offset(x: width * 0.56 - 8 * lean)
            }
            // The chosen card is the bigger one; nudge the pair so it sits optically centred.
            .offset(x: width * 0.08)
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .accessibilityHidden(true)
        .onAppear {
            if reduceMotion {
                lean = 1
            } else {
                withAnimation(.spring(duration: 0.9, bounce: 0.2).delay(0.35)) { lean = 1 }
            }
        }
    }

    private func sample(_ title: String, _ author: String, art: String) -> Entity {
        Entity(key: title, kind: .book, name: title, authors: [author], covers: [Cover(url: "asset:\(art)")])
    }
}
