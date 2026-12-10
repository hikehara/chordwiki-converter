// ChordWiki 変換ツール：歌詞の書き起こし（ブラウザ版）
//  - 音源はこの端末の中だけで処理する（どこにも送らない）。通信するのは、初回に書き起こしの部品（音声認識モデル Whisper）を
//    取り込むときだけ。取り込んだ部品はブラウザに保存され、2 回目からは通信しない
//  - 画面を止めないよう、別スレッド（Worker）で動かす。画面側（index.html）とは、下の形の知らせでやり取りする
//      受け取る：{type:'run', pcm:Float32Array（モノラル）, sr:サンプリング周波数, lang:'ja-JP'|'en-US'}
//      知らせる：{type:'progress', stage:'download'|'load'|'run', p:0〜1}
//                {type:'done', tokens:[[文字, 始まりの秒, 終わりの秒], …]}　／　{type:'error', stage, message}
import { pipeline, env } from './vendor/transformers/transformers.min.js';

// 音声認識モデル：Whisper small（多言語・単語ごとの時刻つき）。8 ビットに量子化したもの（合計 約 250MB）。
// 中身が入れ替わっても動きが変わらないよう、版（リビジョン）を固定して取り込む
const MODEL = 'onnx-community/whisper-small_timestamped';
const REVISION = '65caa70f294b46e1c33ff820aae6b16d048ab818';
const MODEL_BYTES = 252e6;
const RATE = 16000, WINDOW_S = 30, STRIDE_S = 5;
const LANGS = { 'ja-JP': 'japanese', 'en-US': 'english' };

env.allowLocalModels = false;
// 認識の実行部品（WebAssembly）は、このアプリに同梱したものを使う（CDN からは読み込まない）
env.backends.onnx.wasm.wasmPaths = new URL('./vendor/transformers/', import.meta.url).href;

/** 低域通過（窓つき sinc）をかけながら、16 kHz に取り直す */
function resample(x, sr) {
  if (sr === RATE) return x;
  const ratio = sr / RATE, taps = 24, fc = Math.min(0.5, 0.5 / ratio) * 0.92;
  const n = Math.floor(x.length / ratio), y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const c = i * ratio, c0 = Math.floor(c);
    let s = 0, ws = 0;
    const a = Math.max(0, c0 - taps), b = Math.min(x.length - 1, c0 + taps);
    for (let k = a; k <= b; k++) {
      const d = k - c, w = 0.5 + 0.5 * Math.cos(Math.PI * d / (taps + 1));
      const h = (d === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * d) / (Math.PI * d)) * w;
      s += x[k] * h; ws += h;
    }
    y[i] = ws ? s / ws : 0;
  }
  return y;
}

const post = m => self.postMessage(m);

async function run(msg) {
  let stage = 'download';
  try {
    // 1) 部品を用意する（初回は取り込み。2 回目からはブラウザに保存したものを使う）
    const got = new Map();
    const asr = await pipeline('automatic-speech-recognition', MODEL, {
      revision: REVISION, dtype: 'q8', device: 'wasm',
      progress_callback: p => {
        if (!p || p.status !== 'progress' || !p.total) return;
        got.set(p.file, p.loaded);
        let sum = 0; for (const v of got.values()) sum += v;
        post({ type: 'progress', stage: 'download', p: Math.min(1, sum / MODEL_BYTES) });
      },
    });
    // 2) 16 kHz に取り直す
    stage = 'load';
    post({ type: 'progress', stage: 'load', p: 0 });
    const y = resample(msg.pcm, msg.sr);
    // 3) 書き起こす：30 秒ずつ（前後 5 秒を重ねて）読み、単語（日本語は 1〜数文字）ごとの時刻を付ける
    stage = 'run';
    const total = Math.max(1, Math.ceil((y.length / RATE - 2 * STRIDE_S) / (WINDOW_S - 2 * STRIDE_S)));
    let done = 0;
    const generate = asr.model.generate.bind(asr.model);
    asr.model.generate = async (...args) => {
      const r = await generate(...args);
      post({ type: 'progress', stage: 'run', p: Math.min(0.99, ++done / total) });
      return r;
    };
    post({ type: 'progress', stage: 'run', p: 0 });
    const out = await asr(y, {
      language: LANGS[msg.lang] || 'japanese', task: 'transcribe',
      return_timestamps: 'word', chunk_length_s: WINDOW_S, stride_length_s: STRIDE_S,
    });
    const tokens = [];
    for (const c of (out && out.chunks) || []) {
      const s = c.timestamp && c.timestamp[0], e = c.timestamp && c.timestamp[1];
      if (typeof s !== 'number' || !isFinite(s) || !c.text) continue;
      tokens.push([c.text, s, typeof e === 'number' && isFinite(e) && e >= s ? e : s]);
    }
    post({ type: 'done', tokens });
  } catch (err) {
    post({ type: 'error', stage, message: String((err && err.message) || err) });
  }
}

self.onmessage = e => { if (e.data && e.data.type === 'run') run(e.data); };
