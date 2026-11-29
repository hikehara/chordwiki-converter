# ChordWiki 変換ツール

コード行＋歌詞行の譜面（U-フレット等でよく見る形式）を、ChordWiki の書式（`[C]歌詞`）に変換するWebアプリです。
2026-11-12 に claude.ai の Artifact として作ったものを、iPhone のホーム画面から使える PWA として GitHub に移しました（変換ロジックは Artifact 版と同一）。

## 機能

- コード行のすぐ下の歌詞行に、コードを文字位置（全角=2・半角=1）に合わせて差し込む
- 曲名・アーティスト・キー・カポを `{title:}` `{subtitle:}` `{key:}` `{comment:Capo n}` として先頭に出力
- 「原曲キーで出力する」：カポの数だけ半音上げて移調し、カポ表記を外す（フラット表記で出力）
- 結果をワンタップでコピー
- 処理はページ内だけで完結し、入力した譜面はどこにも送信しない
- オフライン動作（Service Worker）

## iPhoneのホーム画面に追加する

1. Safariで https://hikehara.github.io/chordwiki-converter/ を開く
2. 共有ボタン →「ホーム画面に追加」

## ファイル

- `index.html`：アプリ本体（外部ライブラリ・外部フォント不要、1ファイル完結）
- `manifest.json`／`sw.js`：PWA設定とオフライン用キャッシュ
- `icon-*.png`／`apple-touch-icon.png`：アイコン
