# ChordWiki 変換ツール：iPhone・iPad 用アプリ

Web 版（リポジトリ直下の `index.html` など）をそのまま中に入れて表示するアプリです。
Web からは使えない **「ミュージックの曲を選んで取り込む」** をアプリ側で受け持ちます。

- 取り込めるのは、**iTunes Store で購入した曲・CD から取り込んだ曲のうち、端末にダウンロード済みのもの**です
- Apple Music（定額）の曲は保護されているため、選ぶ画面に出ません
- 取り込んだ曲は端末の中だけで処理し、どこにも送信しません
- 変換の中身は Web 版と同じです（アプリを作った時点のファイルを使います。Web 版を更新したら、作り直すと反映されます）

## 必要なもの

- Mac と Xcode（App Store から入れる。無料）
- Apple ID
  - 無料の範囲：アプリの有効期限は 7 日。切れたら、下の「4. 入れる」をもう一度行う
  - Apple Developer Program（年額あり）：有効期限は 1 年。TestFlight での配布もできる

## 入れ方（かんたん：コマンド 1 つ）

iPhone（iPad）を Mac につないで、ターミナルで次を実行します。

```bash
bash chordwiki-converter/ios/install.sh
```

Xcode・Apple ID・つないである iPhone を確かめ、アプリを作って入れるところまで自動で行います。
足りないものがあれば、何をすればよいかを表示して止まります（直してから、もう一度実行します）。

SSH（Termius など）経由で実行して「キーチェーンがロックされています」と出たときは、表示されたコマンドでロックを外してください。

## 入れ方（Xcode の画面から）

### 1. 取ってくる

```bash
git clone https://github.com/hikehara/chordwiki-converter.git
```

すでにある場合は、そのフォルダで

```bash
git pull
```

### 2. 開く

```bash
open chordwiki-converter/ios/ChordWikiConverter.xcodeproj
```

### 3. 署名を設定する（初回だけ）

1. Xcode の左の一覧で、いちばん上の「ChordWikiConverter」を選ぶ
2. 「TARGETS」の「ChordWikiConverter」→「Signing & Capabilities」を開く
3. 「Team」で自分の Apple ID を選ぶ（なければ「Add an Account…」でサインイン）
4. 「Bundle Identifier」が他の人と重なってエラーになるときは、末尾に好きな文字を足す

### 4. 入れる

1. iPhone（iPad）を Mac につなぐ。初回は、iPhone 側で「このコンピュータを信頼」を選ぶ
2. iPhone の「設定」→「プライバシーとセキュリティ」→「デベロッパモード」をオンにする（初回だけ。再起動が入る）
3. Xcode の上部で、つないだ iPhone を選び、▶ を押す
4. 初回は、iPhone の「設定」→「一般」→「VPN とデバイス管理」で、自分の Apple ID の App を信頼する

## 使い方

1. 「ミュージックから選ぶ」を押す（初回は、ミュージックへのアクセスを許可する）
2. プレイリストなどから曲を選ぶ
3. あとは Web 版と同じ（テキスト・PDF やスクショを選んで「ChordWiki に変換」）

「音源を選ぶ」（「ファイル」アプリから選ぶ）も、これまでどおり使えます。

## 仕組み

| ファイル | 役割 |
|---|---|
| `ChordWikiConverterApp.swift` | アプリの入口 |
| `WebViewController.swift` | 変換ツールのページを表示し、ページからの依頼（曲を選ぶ・共有・コピー）に応える |
| `BundleSchemeHandler.swift` | アプリに入れたファイルを `cwapp://app/…` でページに渡す |
| `MusicImporter.swift` | 選んだ曲を、変換ツールが読める音声ファイル（一時ファイル）として取り出す |
| `SelfTest.swift` | 自動の動作確認（シミュレータ用。`-cwSelfTest` を付けて起動したときだけ動く） |

ページ側（`index.html`）は、アプリの中で動いているときだけ「ミュージックから選ぶ」を表示します。

## 自動の確認

GitHub Actions（`.github/workflows/ios-app.yml`）で、ビルドと、シミュレータでの動作確認
（テキスト・音源の受け渡し・PDF・画像の読み取り）を行います。
ミュージックの曲を選ぶ画面と、購入曲の取り出しは、実機でしか確かめられません。
