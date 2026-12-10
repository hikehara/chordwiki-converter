# 同梱しているライブラリとデータ

文字の読み取り（OCR）・PDF の読み取り・歌詞の書き起こしに使う部品です。
画像や PDF、音源を外部に送らずに端末の中だけで処理するため、CDN ではなくこのリポジトリに置いています。
どれも、初めて使うときにだけ読み込みます（スクショ・スキャンした PDF を読むとき＝Tesseract、PDF を選んだとき＝PDF.js、Web 版で歌詞を書き起こすとき＝Transformers.js）。

| ファイル | 由来 | 版 | ライセンス |
|---|---|---|---|
| `tesseract/tesseract.min.js`・`tesseract/worker.min.js` | [tesseract.js](https://github.com/naptha/tesseract.js) | 7.0.0 | Apache-2.0 |
| `tesseract/tesseract-core-simd-lstm.wasm.js`・`tesseract/tesseract-core-lstm.wasm.js` | [tesseract.js-core](https://github.com/naptha/tesseract.js-core) | 7.0.0 | Apache-2.0 |
| `tessdata/jpn.traineddata.gz`・`tessdata/eng.traineddata.gz` | [tessdata_best](https://github.com/tesseract-ocr/tessdata_best)（整数版 4.0.0_best_int、npm `@tesseract.js-data/jpn`・`@tesseract.js-data/eng` 1.0.0 経由） | 4.0.0 | Apache-2.0 |
| `pdfjs/pdf.min.js`・`pdfjs/pdf.worker.min.js` | [PDF.js](https://github.com/mozilla/pdf.js)（npm `pdfjs-dist` の `legacy/build/pdf.min.mjs`・`pdf.worker.min.mjs`。中身はそのままで、拡張子だけ `.js` に変えている） | 6.5.438 | Apache-2.0 |
| `pdfjs/cmaps/*.bcmap` | 同上（`cmaps/`）。フォントを埋め込んでいない日本語などの PDF の文字を読むための文字コード表（Adobe CMap） | 6.5.438 | BSD-3-Clause（`pdfjs/cmaps/LICENSE`） |
| `pdfjs/wasm/openjpeg.wasm`・`jbig2.wasm`・`qcms_bg.wasm`・`*_nowasm_fallback.js` | 同上（`wasm/`）。スキャンした PDF の画像（JPEG 2000・JBIG2）と色の変換に使う | 6.5.438 | `pdfjs/wasm/LICENSE_*` |
| `transformers/transformers.min.js` | [Transformers.js](https://github.com/huggingface/transformers.js)（npm `@huggingface/transformers` の `dist/transformers.min.js`） | 3.8.1 | Apache-2.0 |
| `transformers/ort-wasm-simd-threaded.jsep.mjs`・`ort-wasm-simd-threaded.jsep.wasm` | 同上（`dist/`）。中身は [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) の実行部品（WebAssembly） | 3.8.1 同梱分（onnxruntime-web 1.22.0-dev） | MIT |

歌詞の書き起こしのモデル（[onnx-community/whisper-small_timestamped](https://huggingface.co/onnx-community/whisper-small_timestamped)、OpenAI の Whisper small を ONNX にしたもの。元の Whisper は MIT ライセンス。8 ビット量子化で約 250MB）は、
大きいためここには置いていません。初めて書き起こすときに、利用者に確かめたうえで Hugging Face から取り込み、ブラウザに保存します（版は `stt-worker.js` の `REVISION` で固定）。
取り込むのはモデルだけで、音源はどこにも送りません。

ライセンス本文は `tesseract/LICENSE-*`・`pdfjs/LICENSE`・`pdfjs/cmaps/LICENSE`・`pdfjs/wasm/LICENSE_*`・`transformers/LICENSE`・`transformers/LICENSE-onnxruntime` を参照してください。
