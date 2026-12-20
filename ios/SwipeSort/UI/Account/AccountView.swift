import SwiftUI

/// Your name, the Hardcover and Trakt connections, appearance, and the web screens for sign-in
/// methods and data.
struct AccountView: View {
    @Environment(AppModel.self) private var model
    @AppStorage(Appearance.storageKey) private var appearance: Appearance = .system
    @State private var editingName = false
    @State private var name = ""
    @State private var confirmSignOut = false
    @State private var web: WebDestination?
    @State private var pendingHand: Handedness?

    var body: some View {
        NavigationStack {
            ScrollViewReader { scroll in
                List {
                    if let me = model.me {
                        Section {
                            HStack(spacing: 14) {
                                Avatar(name: me.account.displayName ?? me.account.username)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(me.account.displayName ?? me.account.username)
                                        .font(.title3.weight(.semibold))
                                    Text("@\(me.account.username)")
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                            }
                            .padding(.vertical, 4)
                            Button("Change Display Name") {
                                name = me.account.displayName ?? ""
                                editingName = true
                            }
                        }

                        Section {
                            ForEach(Provider.allCases) { provider in
                                ConnectionRow(provider: provider, connection: me.connections[provider], status: model.syncing[provider])
                                    .id(provider)
                            }
                        } header: {
                            Text("Connections")
                        } footer: {
                            Text("SwipeSort reads what you've finished on Hardcover and watched on Trakt, and never posts to them.")
                        }
                    }

                    Section("Appearance") {
                        Picker("Appearance", selection: $appearance) {
                            ForEach(Appearance.allCases) { Text($0.title).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets())
                    }

                    if model.me != nil {
                        Section {
                            Picker("Dominant Hand", selection: Binding(get: { pendingHand ?? model.handedness }, set: { hand in
                                pendingHand = hand
                                Task { await model.setHandedness(hand); pendingHand = nil }
                            })) {
                                ForEach(Handedness.allCases) { Text($0.title).tag($0) }
                            }
                            .pickerStyle(.segmented)
                            .accessibilityIdentifier("handedness")
                        } header: {
                            Text("Dominant Hand")
                        } footer: {
                            Text("Puts the close button on that side in Compare and Quick Tier.")
                        }
                    }

                    Section {
                        NavigationLink {
                            WebPage(path: "/account", title: "Sign-In Methods and Data")
                                .navigationTitle("Sign-In Methods and Data")
                                .navigationBarTitleDisplayMode(.inline)
                        } label: {
                            Label {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Sign-In Methods and Data")
                                    if let count = model.me?.passkeys.count {
                                        Text("\(count) passkey\(count == 1 ? "" : "s")")
                                            .font(.footnote)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                            } icon: {
                                Image(systemName: "person.badge.key")
                            }
                        }
                        Button {
                            web = WebDestination(title: "How It Works", path: "/methodology")
                        } label: {
                            Label("How It Works", systemImage: "function")
                        }
                        Button {
                            web = WebDestination(title: "Privacy", path: "/privacy")
                        } label: {
                            Label("Privacy", systemImage: "hand.raised")
                        }
                    }

                    Section {
                        Button("Sign Out", role: .destructive) { confirmSignOut = true }
                            .frame(maxWidth: .infinity)
                            .accessibilityIdentifier("sign-out")
                    } footer: {
                        Text("SwipeSort \(WebConfiguration.version)")
                            .frame(maxWidth: .infinity)
                            .padding(.top, 8)
                    }
                }
                .task(id: model.requestedConnection) {
                    if let provider = model.requestedConnection {
                        withAnimation { scroll.scrollTo(provider, anchor: .center) }
                        model.requestedConnection = nil
                    }
                }
            }
            .navigationTitle("Account")
            .alert("Display Name", isPresented: $editingName) {
                TextField("Name", text: $name)
                    .textContentType(.name)
                Button("Cancel", role: .cancel) {}
                Button("Save") { Task { await model.setDisplayName(name) } }
            } message: {
                Text("Shown on piles you share. Leave it empty to use @\(model.me?.account.username ?? "").")
            }
            .confirmationDialog("Sign out of SwipeSort?", isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button("Sign Out", role: .destructive) { Task { await model.signOut() } }
            }
            .sheet(item: $web) { WebSheet(destination: $0) }
        }
    }
}

private struct Avatar: View {
    var name: String

    var body: some View {
        let initials = name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined().uppercased()
        Text(initials.isEmpty ? "?" : initials)
            .font(.title3.weight(.semibold))
            .foregroundStyle(Color.onAccent)
            .frame(width: 56, height: 56)
            .background(Color.accentColor.gradient, in: .circle)
            .accessibilityHidden(true)
    }
}

/// Hardcover or Trakt: who you're connected as and when it last synced, with Sync or Connect.
private struct ConnectionRow: View {
    var provider: Provider
    var connection: Connection
    var status: SyncStatus?
    @Environment(AppModel.self) private var model

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: provider == .hardcover ? "book.closed.fill" : "film.fill")
                .font(.body.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: 32, height: 32)
                .background(provider == .hardcover ? Color(hex: "#6366f1") : Color(hex: "#ed1c24"), in: .rect(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 2) {
                Text(provider.title)
                Text(detail)
                    .font(.footnote)
                    .foregroundStyle(connection.state == .reconnect ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
                    .contentTransition(.opacity)
            }
            Spacer()
            action
        }
        .padding(.vertical, 2)
        .animation(.smooth, value: status)
    }

    @ViewBuilder
    private var action: some View {
        switch connection.state {
        case .connected:
            if status?.running == true {
                ProgressView()
            } else {
                Button("Sync") { Task { await model.sync(provider) } }
                    .buttonStyle(.glass)
                    .buttonBorderShape(.capsule)
                    .accessibilityLabel("Sync \(provider.title)")
            }
        case .reconnect, .disconnected:
            Button("Reconnect") { Task { await model.link(provider) } }
                .buttonStyle(.glass)
                .buttonBorderShape(.capsule)
                .accessibilityLabel("Reconnect \(provider.title)")
        case .none:
            Button("Connect") { Task { await model.link(provider) } }
                .buttonStyle(.glass)
                .buttonBorderShape(.capsule)
                .disabled(!connection.available)
                .accessibilityLabel("Connect \(provider.title)")
        }
    }

    private var detail: String {
        if let status, status.running { return "Syncing…" }
        if let status, let error = status.error { return error }
        switch connection.state {
        case .connected:
            let who = connection.username.map { "@\($0)" } ?? "Connected"
            if let fetched = status?.fetched { return "\(who) · \(fetched) new" }
            if let synced = connection.lastSyncedAt.flatMap(Self.date) {
                return "\(who) · synced \(synced.formatted(.relative(presentation: .named)))"
            }
            return who
        case .reconnect: return "Needs reconnecting"
        case .disconnected: return "Disconnected"
        case .none: return connection.available ? "Not connected" : "Unavailable"
        }
    }

    private static func date(_ raw: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: raw) ?? ISO8601DateFormatter().date(from: raw)
    }
}
