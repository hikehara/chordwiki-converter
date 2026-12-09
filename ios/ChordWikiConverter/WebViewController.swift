import MediaPlayer
import UIKit
import WebKit

/// 変換ツールのページを表示し、ページからの依頼（ミュージックの曲を選ぶ・共有する・コピーする）に応える
final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, MPMediaPickerControllerDelegate {
    private var webView: WKWebView!
    private let files = BundleSchemeHandler()
    private let importer = MusicImporter()

    /// ページ側の `window.webkit.messageHandlers.cwNative` の受け口（WKWebView がこのオブジェクトを強く持つので、間に 1 つ挟む）
    private final class Bridge: NSObject, WKScriptMessageHandler {
        weak var owner: WebViewController?
        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            owner?.handle(message.body)
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let bridge = Bridge()
        bridge.owner = self
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(files, forURLScheme: BundleSchemeHandler.scheme)
        config.userContentController.add(bridge, name: "cwNative")
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.allowsBackForwardNavigationGestures = false
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        view.addSubview(webView)
        webView.load(URLRequest(url: BundleSchemeHandler.home))
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-cwSelfTest") { selfTestWatchPageLoad() }
        #endif
    }

    // MARK: ページとのやり取り

    private func handle(_ body: Any) {
        guard let msg = body as? [String: Any], let type = msg["type"] as? String else { return }
        switch type {
        case "pickMusic":
            pickMusic()
        case "copy":
            UIPasteboard.general.string = msg["text"] as? String ?? ""
        case "share":
            share(name: msg["name"] as? String ?? "ChordWiki.txt", text: msg["text"] as? String ?? "")
        #if DEBUG
        case "selftest": // 自動の動作確認の途中経過
            print("CWSELFTEST-PROGRESS " + (msg["step"] as? String ?? "")); fflush(stdout)
        #endif
        default:
            break
        }
    }

    /// ページに知らせる（`window.cwNativeEvent(…)`）
    private func send(_ event: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: event), let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.cwNativeEvent && window.cwNativeEvent(\(json));", completionHandler: nil)
    }

    // MARK: ミュージックの曲を選ぶ

    private func pickMusic() {
        MPMediaLibrary.requestAuthorization { [weak self] status in
            DispatchQueue.main.async {
                guard let self else { return }
                guard status == .authorized else {
                    self.send(["type": "music", "ok": false, "error": "ミュージックの曲を読む許可がありません。「設定」→ このアプリ →「メディアと Apple Music」をオンにしてください"])
                    return
                }
                let picker = MPMediaPickerController(mediaTypes: .music)
                picker.delegate = self
                picker.allowsPickingMultipleItems = false
                picker.showsCloudItems = false                  // 端末にダウンロード済みの曲だけ
                picker.showsItemsWithProtectedAssets = false    // 保護された曲（Apple Music の曲）は出さない
                picker.prompt = "iTunes Store で購入した曲を選んでください"
                self.present(picker, animated: true)
            }
        }
    }

    func mediaPicker(_ mediaPicker: MPMediaPickerController, didPickMediaItems mediaItemCollection: MPMediaItemCollection) {
        mediaPicker.dismiss(animated: true)
        guard let item = mediaItemCollection.items.first else {
            send(["type": "music", "ok": false, "cancelled": true]); return
        }
        let song = PickedSong(item)
        send(["type": "music", "state": "loading", "name": song.title])
        Task { [weak self] in
            guard let self else { return }
            do {
                let url = try await self.importer.export(song)
                let path = self.files.register(music: url)
                self.send(["type": "music", "ok": true, "url": path, "name": song.displayName(ext: url.pathExtension)])
            } catch {
                self.send(["type": "music", "ok": false, "error": error.localizedDescription])
            }
        }
    }

    func mediaPickerDidCancel(_ mediaPicker: MPMediaPickerController) {
        mediaPicker.dismiss(animated: true)
        send(["type": "music", "ok": false, "cancelled": true])
    }

    // MARK: 共有（「"ファイル"に保存」など）

    private func share(name: String, text: String) {
        let safe = name.components(separatedBy: CharacterSet(charactersIn: "\\/:*?\"<>|\n\r")).joined(separator: "_")
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("share", isDirectory: true)
        try? FileManager.default.removeItem(at: dir)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent(safe.isEmpty ? "ChordWiki.txt" : safe)
        guard (try? Data(text.utf8).write(to: url)) != nil else { return }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let pop = sheet.popoverPresentationController { // iPad では、出どころの位置が要る
            pop.sourceView = view
            pop.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.maxY - 120, width: 1, height: 1)
        }
        present(sheet, animated: true)
    }

    // MARK: ページの移動

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // アプリの中のページ以外（外部へのリンク）は、Safari などで開く
        if let url = navigationAction.request.url, let scheme = url.scheme?.lowercased(),
           scheme == "http" || scheme == "https" || scheme == "mailto", navigationAction.targetFrame?.isMainFrame != false {
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-cwSelfTest") { runSelfTest() }
        #endif
    }

    #if DEBUG
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { selfTestLoadFailed(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { selfTestLoadFailed(error) }
    #endif

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.load(URLRequest(url: BundleSchemeHandler.home)) // 重い処理でページが落ちたら開き直す
    }

    #if DEBUG
    // 自動の動作確認（SelfTest.swift）から使う入口
    func selfTestRegister(_ url: URL) -> String { files.register(music: url) }
    func webView_callAsync(_ body: String, arguments: [String: Any], completion: @escaping (Result<Any, Error>) -> Void) {
        webView.callAsyncJavaScript(body, arguments: arguments, in: nil, in: .page, completionHandler: completion)
    }
    #endif
}
