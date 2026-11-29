# 同梱しているライブラリとデータ

文字の読み取り（OCR）と PDF の読み取りに使う部品です。
画像や PDF を外部に送らずに iPhone の中だけで読み取るため、CDN ではなくこのリポジトリに置いています。
どれも、初めて使うときにだけ読み込みます（スクショ・スキャンした PDF を読むとき＝Tesseract、PDF を選んだとき＝PDF.js）。

| ファイル | 由来 | 版 | ライセンス |
|---|---|---|---|
| `tesseract/tesseract.min.js`・`tesseract/worker.min.js` | [tesseract.js](https://github.com/naptha/tesseract.js) | 7.0.0 | Apache-2.0 |
| `tesseract/tesseract-core-simd-lstm.wasm.js`・`tesseract/tesseract-core-lstm.wasm.js` | [tesseract.js-core](https://github.com/naptha/tesseract.js-core) | 7.0.0 | Apache-2.0 |
| `tessdata/jpn.traineddata.gz`・`tessdata/eng.traineddata.gz` | [tessdata_best](https://github.com/tesseract-ocr/tessdata_best)（整数版 4.0.0_best_int、npm `@tesseract.js-data/jpn`・`@tesseract.js-data/eng` 1.0.0 経由） | 4.0.0 | Apache-2.0 |
| `pdfjs/pdf.min.js`・`pdfjs/pdf.worker.min.js` | [PDF.js](https://github.com/mozilla/pdf.js)（npm `pdfjs-dist` の `legacy/build/pdf.min.mjs`・`pdf.worker.min.mjs`。中身はそのままで、拡張子だけ `.js` に変えている） | 6.5.438 | Apache-2.0 |
| `pdfjs/cmaps/*.bcmap` | 同上（`cmaps/`）。フォントを埋め込んでいない日本語などの PDF の文字を読むための文字コード表（Adobe CMap） | 6.5.438 | BSD-3-Clause（`pdfjs/cmaps/LICENSE`） |
| `pdfjs/wasm/openjpeg.wasm`・`jbig2.wasm`・`qcms_bg.wasm`・`*_nowasm_fallback.js` | 同上（`wasm/`）。スキャンした PDF の画像（JPEG 2000・JBIG2）と色の変換に使う | 6.5.438 | `pdfjs/wasm/LICENSE_*` |

ライセンス本文は `tesseract/LICENSE-*`・`pdfjs/LICENSE`・`pdfjs/cmaps/LICENSE`・`pdfjs/wasm/LICENSE_*` を参照してください。
