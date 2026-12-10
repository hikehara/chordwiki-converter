import SwiftUI

/// ChordWiki 変換ツールの iPhone・iPad 用アプリ。
/// 変換ツール本体（リポジトリ直下の index.html・fuwari.js・sheet.js・vendor/）をアプリの中に入れて表示し、
/// Web からは使えない「ミュージックの曲を選んで取り込む」機能をアプリ側で受け持つ。
@main
struct ChordWikiConverterApp: App {
    var body: some Scene {
        WindowGroup {
            WebContainer()
                .ignoresSafeArea() // 画面の端まで使う。ノッチなどの余白は、ページ側（CSS の safe-area-inset）で取る
        }
    }
}

struct WebContainer: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> WebViewController { WebViewController() }
    func updateUIViewController(_ uiViewController: WebViewController, context: Context) {}
}
