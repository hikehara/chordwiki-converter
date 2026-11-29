# 同梱しているライブラリとデータ

「スクショから作成」タブの文字読み取り（OCR）に使う部品です。
画像を外部に送らずに iPhone の中だけで読み取るため、CDN ではなくこのリポジトリに置いています。

| ファイル | 由来 | 版 | ライセンス |
|---|---|---|---|
| `tesseract/tesseract.min.js`・`tesseract/worker.min.js` | [tesseract.js](https://github.com/naptha/tesseract.js) | 7.0.0 | Apache-2.0 |
| `tesseract/tesseract-core-simd-lstm.wasm.js`・`tesseract/tesseract-core-lstm.wasm.js` | [tesseract.js-core](https://github.com/naptha/tesseract.js-core) | 7.0.0 | Apache-2.0 |
| `tessdata/jpn.traineddata.gz`・`tessdata/eng.traineddata.gz` | [tessdata_best](https://github.com/tesseract-ocr/tessdata_best)（整数版 4.0.0_best_int、npm `@tesseract.js-data/jpn`・`@tesseract.js-data/eng` 1.0.0 経由） | 4.0.0 | Apache-2.0 |

ライセンス本文は `tesseract/LICENSE-*` を参照してください。
