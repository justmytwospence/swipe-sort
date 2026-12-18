import ImageIO
import SwiftUI
import UIKit
import WebKit

/// One cover (book, poster or imported image) at 2:3 with a typeset fallback, as on the web
/// (src/ui/Cover.tsx). Remote art is downsampled to the size it is drawn at and cached; artwork
/// served by the site (`/api/artwork/…`) is fetched with the web view's session cookie.
struct CoverView: View {
    var cover: Cover?
    var title: String
    var author: String?
    var cornerRadius: CGFloat = 6

    @Environment(AppModel.self) private var model
    @Environment(\.displayScale) private var scale
    @State private var image: UIImage?
    @State private var failed = false

    init(entity: Entity, cornerRadius: CGFloat = 6) {
        self.cover = entity.cover
        self.title = entity.name
        self.author = entity.authors.first
        self.cornerRadius = cornerRadius
    }

    init(cover: Cover?, title: String, author: String? = nil, cornerRadius: CGFloat = 6) {
        self.cover = cover
        self.title = title
        self.author = author
        self.cornerRadius = cornerRadius
    }

    var body: some View {
        Color.clear
            .aspectRatio(2.0 / 3.0, contentMode: .fit)
            .overlay {
                GeometryReader { proxy in
                    ZStack {
                        if let shown = image ?? bundled ?? ImageLoader.anyCached(resolvedURL) {
                            Image(uiImage: shown)
                                .resizable()
                                .aspectRatio(contentMode: .fill)
                                .frame(width: proxy.size.width, height: proxy.size.height)
                                .transition(.opacity)
                        } else if resolvedURL != nil && !failed {
                            // Loading: a quiet fill, so art fades in rather than replacing type.
                            Rectangle().fill(.quaternary)
                        } else {
                            Typeset(title: title, author: author, width: proxy.size.width)
                        }
                    }
                    .task(id: TaskKey(url: cover?.url, width: proxy.size.width)) {
                        await load(width: proxy.size.width)
                    }
                }
            }
            .clipShape(.rect(cornerRadius: cornerRadius))
            .overlay {
                RoundedRectangle(cornerRadius: cornerRadius)
                    .strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5)
            }
            .accessibilityHidden(true)
    }

    private struct TaskKey: Equatable {
        var url: String?
        var width: CGFloat
    }

    /// The art's absolute URL: site-relative artwork resolves against the bridge's origin.
    private var resolvedURL: URL? {
        ImageLoader.resolve(cover?.url, origin: model.bridge.origin)
    }

    /// Art that ships in the app: `asset:<name>` (the welcome screen's covers) and, on fixtures,
    /// which have no site, the site's `/api/artwork/<id>` as the bundled `poster-<id>`.
    private var bundled: UIImage? {
        guard let raw = cover?.url else { return nil }
        if raw.hasPrefix("asset:") { return UIImage(named: String(raw.dropFirst("asset:".count))) }
        if model.bridge.origin == nil, raw.hasPrefix("/api/artwork/") {
            return UIImage(named: "poster-\(raw.dropFirst("/api/artwork/".count))")
        }
        return nil
    }

    private func load(width: CGFloat) async {
        guard width > 1, let url = resolvedURL else { return }
        let pixels = Int(width * scale)
        if let hit = ImageLoader.cached(url, pixels: pixels) {
            image = hit
            return
        }
        let loaded = await ImageLoader.load(url, pixels: pixels)
        withAnimation(.easeOut(duration: 0.2)) {
            image = loaded
            failed = loaded == nil
        }
    }
}

/// The fallback: the title set in the serif on a dark colour from the title, author beneath.
private struct Typeset: View {
    var title: String
    var author: String?
    var width: CGFloat

    var body: some View {
        // Big enough to read, small enough that the longest word never breaks mid-word.
        let longest = CGFloat(title.split(separator: " ").map(\.count).max() ?? 1)
        let size = max(6, min(width * 0.11, width * 0.8 / (longest * 0.56)))
        ZStack(alignment: .topLeading) {
            CoverPalette.color(for: title)
            LinearGradient(colors: [.white.opacity(0.08), .clear], startPoint: .top, endPoint: .center)
            VStack(alignment: .leading, spacing: size * 0.5) {
                Text(title)
                    .font(.system(size: size, weight: .semibold, design: .serif))
                    .lineLimit(5)
                    .minimumScaleFactor(0.7)
                if let author, width > 60 {
                    Text(author)
                        .font(.system(size: size * 0.72, design: .serif).italic())
                        .opacity(0.75)
                        .lineLimit(2)
                }
            }
            .foregroundStyle(.white)
            .padding(width * 0.1)
        }
        // Typeset text is drawn at a fixed size relative to the cover, like printed art.
        .dynamicTypeSize(.large)
    }
}

// MARK: - Loading

/// Downloads, downsamples and caches cover art. Decoded images are kept in memory by URL and
/// size; the downloads in URLCache on disk.
actor ImageLoader {
    static let shared = ImageLoader()

    // NSCache is thread-safe.
    private nonisolated(unsafe) static let memory: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.totalCostLimit = 120 * 1024 * 1024
        return cache
    }()

    private let session: URLSession = {
        let config = URLSessionConfiguration.default
        config.urlCache = URLCache(memoryCapacity: 16 * 1024 * 1024, diskCapacity: 300 * 1024 * 1024)
        config.requestCachePolicy = .returnCacheDataElseLoad
        // Only the web views' session cookie, passed explicitly, never cookies of its own.
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpMaximumConnectionsPerHost = 6
        return URLSession(configuration: config)
    }()

    private var inflight: [String: Task<UIImage?, Never>] = [:]

    nonisolated static func key(_ url: URL, _ pixels: Int) -> NSString {
        // Sizes are bucketed so neighbouring widths share one decode.
        "\(url.absoluteString)#\((pixels + 63) / 64)" as NSString
    }

    nonisolated static func cached(_ url: URL, pixels: Int) -> UIImage? {
        memory.object(forKey: key(url, pixels))
    }

    /// The last decode of this URL at any size, for a first frame before the right size is ready.
    nonisolated static func anyCached(_ url: URL?) -> UIImage? {
        guard let url else { return nil }
        return memory.object(forKey: url.absoluteString as NSString)
    }

    static func resolve(_ raw: String?, origin: URL?) -> URL? {
        guard let raw, let url = URL(string: raw, relativeTo: raw.hasPrefix("/") ? origin : nil)?.absoluteURL,
              url.scheme == "https" || url.scheme == "http", url.host != nil else { return nil }
        return url
    }

    /// Loads with the session cookie when the art is the site's own.
    static func load(_ url: URL, pixels: Int) async -> UIImage? {
        let headers = url.host == AppConfig.origin.host ? await SessionCookies.header(for: url) : [:]
        return await shared.image(url, pixels: pixels, headers: headers)
    }

    /// Warms the cache for covers about to be shown (Play's whole pile).
    static func prefetch(_ raws: [String], origin: URL?, width: CGFloat) {
        let pixels = Int(width * 3)
        let urls = raws.compactMap { resolve($0, origin: origin) }
        Task(priority: .utility) {
            for url in urls where cached(url, pixels: pixels) == nil {
                _ = await load(url, pixels: pixels)
            }
        }
    }

    func image(_ url: URL, pixels: Int, headers: [String: String]) async -> UIImage? {
        let key = Self.key(url, pixels) as String
        if let hit = Self.memory.object(forKey: key as NSString) { return hit }
        if let running = inflight[key] { return await running.value }
        let session = self.session
        let task = Task<UIImage?, Never>.detached(priority: .userInitiated) {
            var request = URLRequest(url: url)
            for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
            guard let (data, response) = try? await session.data(for: request),
                  (response as? HTTPURLResponse).map({ (200..<300).contains($0.statusCode) }) ?? true else { return nil }
            return Self.downsample(data, pixels: pixels)
        }
        inflight[key] = task
        let image = await task.value
        inflight[key] = nil
        if let image {
            let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
            Self.memory.setObject(image, forKey: key as NSString, cost: cost)
            Self.memory.setObject(image, forKey: url.absoluteString as NSString, cost: cost)
        }
        return image
    }

    /// Decodes straight to the drawn size; Open Library's "-L" covers are far larger than a row.
    nonisolated static func downsample(_ data: Data, pixels: Int) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        // A cover is 2:3, so the longest side is 1.5 times the width.
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(64, Int(Double(pixels) * 1.6)),
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        // Open Library answers a missing cover with a 1×1 placeholder.
        guard cgImage.width > 8, cgImage.height > 8 else { return nil }
        return UIImage(cgImage: cgImage)
    }
}

/// The site's session cookie, read from the web views' store, for artwork that needs it. Kept
/// until the store changes: signing in or out and linking a service all replace the session, and
/// a stale cookie is a 401 for every poster.
enum SessionCookies {
    private static var cached: [String: String]?
    private static let observer = Observer()

    static func header(for url: URL) async -> [String: String] {
        observer.start()
        if let cached { return cached }
        let cookies = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
        let matching = cookies.filter { url.host?.hasSuffix($0.domain.trimmingCharacters(in: CharacterSet(charactersIn: "."))) ?? false }
        let header = HTTPCookie.requestHeaderFields(with: matching)
        cached = header
        return header
    }

    private final class Observer: NSObject, WKHTTPCookieStoreObserver {
        private var started = false

        func start() {
            guard !started else { return }
            started = true
            WKWebsiteDataStore.default().httpCookieStore.add(self)
        }

        func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
            SessionCookies.cached = nil
        }
    }
}
