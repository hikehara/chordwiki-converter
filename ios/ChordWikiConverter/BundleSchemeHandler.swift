import Foundation
import WebKit

/// アプリの中に入れた変換ツールのファイルを、`cwapp://app/…` という独自の URL でページに渡す。
/// （file:// で開くと、ページからの読み込み（fetch）や Web Worker が使えないため）
/// ミュージックから取り込んだ曲の一時ファイルも、`/__music/<合い言葉>` で渡す。
final class BundleSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "cwapp"
    static let home = URL(string: "cwapp://app/index.html")!

    /// アプリに入れてよいファイル（リポジトリ直下のうち、変換ツールが使うもの）
    private static let rootFiles: Set<String> = [
        "index.html", "fuwari.js", "sheet.js", "listen.js", "lookup.js", "manifest.json",
        "icon-192.png", "icon-512.png", "apple-touch-icon.png",
    ]
    private static let mime: [String: String] = [
        "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "mjs": "text/javascript; charset=utf-8",
        "json": "application/json; charset=utf-8", "png": "image/png", "wasm": "application/wasm",
        "gz": "application/gzip", "bcmap": "application/octet-stream", "txt": "text/plain; charset=utf-8",
        "m4a": "audio/mp4", "wav": "audio/wav", "mp3": "audio/mpeg",
    ]

    private let lock = NSLock()
    private var music: [String: URL] = [:]

    /// 取り込んだ曲の一時ファイルを登録し、ページから読むためのパスを返す（前の曲の登録は外す）
    func register(music url: URL) -> String {
        let token = UUID().uuidString
        lock.lock(); music = [token: url]; lock.unlock()
        return "/__music/" + token
    }

    private func fileURL(for path: String) -> URL? {
        var p = path
        if p.isEmpty || p == "/" { p = "/index.html" }
        if p.hasPrefix("/__music/") {
            lock.lock(); defer { lock.unlock() }
            return music[String(p.dropFirst("/__music/".count))]
        }
        let rel = String(p.dropFirst())
        let parts = rel.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard !parts.isEmpty, !parts.contains(""), !parts.contains(".."), !parts.contains(".") else { return nil }
        guard let root = Bundle.main.resourceURL else { return nil }
        if parts.count == 1 { return Self.rootFiles.contains(rel) ? root.appendingPathComponent(rel) : nil }
        return parts[0] == "vendor" ? root.appendingPathComponent(rel) : nil
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL)); return
        }
        var isDir: ObjCBool = false
        guard let file = fileURL(for: url.path),
              FileManager.default.fileExists(atPath: file.path, isDirectory: &isDir), !isDir.boolValue,
              let data = try? Data(contentsOf: file, options: .mappedIfSafe) else {
            let res = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain; charset=utf-8", "Content-Length": "0"])!
            urlSchemeTask.didReceive(res); urlSchemeTask.didFinish(); return
        }
        let type = Self.mime[file.pathExtension.lowercased()] ?? "application/octet-stream"
        let res = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
            "Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-store",
        ])!
        urlSchemeTask.didReceive(res)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}
