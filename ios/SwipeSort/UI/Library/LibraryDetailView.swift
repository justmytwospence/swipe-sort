import SwiftUI

struct LibraryDetailView: View {
    var unit: Unit
    var importId: String?
    var row: LibraryRow
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var detail: LibraryDetail?
    @State private var error: String?
    @State private var correction: LibraryCorrection?
    @State private var saving = false

    var body: some View {
        NavigationStack {
            List {
                HStack(alignment: .top, spacing: 16) {
                    CoverView(entity: row.entity, cornerRadius: 8).frame(width: 96)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(row.entity.name).font(.title2.bold()).fontDesign(.serif)
                        Text(row.subtitle).foregroundStyle(.secondary)
                        if row.removed { Text("Removed").font(.caption).foregroundStyle(.secondary) }
                    }
                }
                if let detail {
                    Section("Details") {
                        ForEach(detail.fields, id: \.label) { field in LabeledContent(field.label, value: field.value) }
                    }
                    if let book = detail.book {
                        Section("Book Metadata") {
                            metadataRow("Form", value: book.forms.first { $0.key == book.form }?.label ?? book.form, source: book.formSource)
                            metadataRow("Classification", value: book.classes.first { $0.key == book.classification }?.label ?? book.classification, source: book.classificationSource)
                            if book.labels.isEmpty { LabeledContent("Labels", value: "None") }
                            ForEach(book.labels, id: \.self) { label in
                                LabeledContent("Label", value: label)
                                    .swipeActions {
                                        Button("Remove", role: .destructive) { Task { await remove(label, from: book.labels) } }
                                            .disabled(saving)
                                    }
                            }
                            if let error { Text(error).foregroundStyle(.red) }
                        }
                    }
                } else if let error {
                    Text(error).foregroundStyle(.secondary)
                    Button("Try Again") { Task { await load() } }.buttonStyle(.glass)
                } else { ProgressView() }
            }
            .navigationTitle("Item Details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(role: .close) { dismiss() } }
                if detail?.book != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu("Correct Metadata", systemImage: "ellipsis") {
                            ForEach(LibraryCorrection.allCases) { mode in Button(mode.rawValue) { correction = mode } }
                        }
                    }
                }
            }
        }
        .task(id: model.libraryRevision) { await load() }
        .sheet(item: $correction) { LibraryCorrectionSheet(mode: $0, ids: [row.id]) {} }
    }

    private func metadataRow(_ name: String, value: String, source: String?) -> some View {
        LabeledContent {
            VStack(alignment: .trailing) {
                Text(value)
                if let source {
                    let label = switch source {
                    case "override": "Your correction"
                    case "tag": "Inferred from a Hardcover tag"
                    case "hardcover": "From Hardcover"
                    default: "Not known yet"
                    }
                    Text(label).font(.caption).foregroundStyle(.secondary)
                }
            }
        } label: { Text(name) }
    }

    private func remove(_ label: String, from labels: [String]) async {
        saving = true
        defer { saving = false }
        do {
            let remaining = labels.filter { $0 != label }
            try await model.bridge.updateBooks([row.id], BookChange(kind: "labels", value: nil, labels: remaining.isEmpty ? nil : remaining))
            await load()
        } catch { self.error = error.localizedDescription }
    }

    private func load() async {
        error = nil
        do { detail = try await model.bridge.libraryDetail(unit: unit, importId: importId, id: row.id) }
        catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}

enum LibraryCorrection: String, CaseIterable, Identifiable {
    case form = "Correct Form", classification = "Fiction or Nonfiction", label = "Add a Label"
    var id: String { rawValue }
    var kind: String { switch self { case .form: "form"; case .classification: "classification"; case .label: "label" } }
}

struct LibraryCorrectionSheet: View {
    var mode: LibraryCorrection
    var ids: [Int]
    var onSave: () -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var choices: [LibraryDetail.Book.Choice] = []
    @State private var value = ""
    @State private var loading = false
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if mode == .label {
                    TextField("Label", text: $value)
                } else if loading { ProgressView() }
                else {
                    Picker(mode.rawValue, selection: $value) {
                        Text("Automatic").tag("")
                        ForEach(choices, id: \.key) { Text($0.label).tag($0.key) }
                    }
                    .pickerStyle(.inline)
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .navigationTitle(mode.rawValue)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", role: .confirm) { Task { await save() } }
                        .disabled(ids.isEmpty || saving || loading || (mode == .label ? value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || value.count > 40 : choices.isEmpty))
                }
            }
        }
        .task {
            if let first = ids.first, mode != .label {
                loading = true
                defer { loading = false }
                do {
                    let book = try await model.bridge.libraryDetail(unit: .book, importId: nil, id: first).book
                    choices = (mode == .form ? book?.forms : book?.classes) ?? []
                } catch { self.error = error.localizedDescription }
            }
        }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        error = nil
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            try await model.bridge.updateBooks(ids, BookChange(kind: mode.kind, value: trimmed.isEmpty ? nil : trimmed))
            onSave()
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
