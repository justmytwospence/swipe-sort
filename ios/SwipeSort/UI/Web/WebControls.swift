import SwiftUI
import WebKit

/// Only visible embedded pages may own controls. The hidden data bridge never receives these messages.
@MainActor @Observable
final class WebControls {
    struct State: Decodable {
        enum Surface: String, Decodable { case editor, insights }
        var surface: Surface
        var edit: Bool?
        var count: Int?
        var summary: String?
        var preview: Bool?
        var saving: Bool?
        var chart: String?
        var modal: Bool
    }

    private(set) var state: State?
    private var id = 0
    private var revision = 0
    private var sequence = 0
    private var sending = false
    private var completed = false
    weak var view: WKWebView?
    var completion: ((Bool, String) -> Void)?
    var selection: [Int] = []
    var selectionPath: String?
    private static let charts = ["history", "uncertainty", "top", "loops", "ranges"]

    func reset() {
        state = nil
        id = 0
        revision = 0
        sending = false
        completed = false
    }

    func receive(_ body: JSON, frame: WKFrameInfo, origin: URL) -> JSON? {
        guard let type = body["type"]?.string, type.hasPrefix("native") else { return nil }
        guard frame.isMainFrame, let url = frame.request.url, Self.sameOrigin(url, origin) else { return .bool(false) }
        let path = url.path
        let editing = path.hasPrefix("/s/") && path.hasSuffix("/edit") && path.split(separator: "/").count == 3
        let creating = path == "/new"
        let insights = path.hasPrefix("/s/") && path.split(separator: "/").count == 2 &&
            URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains(URLQueryItem(name: "view", value: "insights")) == true
        switch type {
        case "nativeEditorSelection":
            guard creating, let bound = selectionPath, let expected = URLComponents(string: bound),
                  let actual = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  expected.path == actual.path,
                  (expected.queryItems ?? []).allSatisfy({ actual.queryItems?.contains($0) == true }) else { return .array([]) }
            selectionPath = nil
            let ids = selection
            selection = []
            return .array(ids.map { .number(Double($0)) })
        case "nativeControls":
            guard !completed, let nextId = integer(body["id"]), let nextRevision = integer(body["revision"]),
                  nextId > 0, nextRevision > 0,
                  nextId > id || (nextId == id && nextRevision >= revision),
                  let proposed = try? body["state"]?.decode(State.self) else { return .bool(false) }
            switch proposed.surface {
            case .editor:
                guard completion != nil, creating || editing, proposed.edit == editing, let count = proposed.count,
                      count >= 0, proposed.summary?.count ?? 1000 < 160,
                      proposed.preview != nil, proposed.saving != nil else { return .bool(false) }
            case .insights:
                guard insights, Self.charts.contains(proposed.chart ?? "") else { return .bool(false) }
            }
            id = nextId
            revision = nextRevision
            state = proposed
            return .bool(true)
        case "nativeControlsEnd":
            if integer(body["id"]) == id { state = nil }
            return .bool(true)
        case "nativeEditorComplete":
            guard !completed, state?.surface == .editor, creating || editing,
                  let result = body["result"]?.string, result == "saved" || (editing && result == "deleted"),
                  let pile = body["id"]?.string, UUID(uuidString: pile) != nil,
                  let completion else { return .bool(false) }
            if result == "deleted", path.split(separator: "/").dropFirst().first != pile[...] { return .bool(false) }
            completed = true
            Task { completion(result == "deleted", pile) }
            return .bool(true)
        default: return .bool(false)
        }
    }

    func send(_ command: String, value: String? = nil) {
        guard let state, let view, !sending, !state.modal, state.saving != true else { return }
        switch state.surface {
        case .editor: guard ["save", "preview", "duplicate", "delete"].contains(command) else { return }
        case .insights: guard ["chart", "previous", "next", "about"].contains(command) else { return }
        }
        sequence += 1
        let seq = sequence
        sending = true
        let args: [String: Any] = ["id": id, "revision": revision, "sequence": seq, "command": command, "value": value as Any? ?? NSNull()]
        Task {
            defer { if sequence == seq { sending = false } }
            _ = try? await view.callAsyncJavaScript(
                "window.dispatchEvent(new CustomEvent('swipesort:native-control', { detail: { id, revision, sequence, command, value } }))",
                arguments: args, in: nil, contentWorld: .page
            )
        }
    }

    static func sameOrigin(_ left: URL, _ right: URL) -> Bool {
        let port: (URL) -> Int = { $0.port ?? ($0.scheme == "https" ? 443 : 80) }
        return left.scheme == right.scheme && left.host == right.host && port(left) == port(right)
    }

    private func integer(_ json: JSON?) -> Int? {
        guard case let .number(n) = json else { return nil }
        return Int(exactly: n)
    }
}
