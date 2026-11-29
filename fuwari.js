/* 譜割りエンジン：音源（PCM）とコード付きテキストから、小節単位のコード譜を作る。
 * ブラウザ（iPhone の Safari を含む）と Node の両方で動く。外部ライブラリなし。
 *
 * 流れ
 *  1. 音源を約 11 kHz のモノラルに落とす
 *  2. 立ち上がりの強さ（オンセット）からテンポを推定し、動的計画法で拍の位置を追う
 *  3. 拍ごとに 12 音の響き（クロマ）と低音のクロマを集計する
 *  4. テキストのコード列を、順番と時刻の目安（{comment:m:ss}）を守ったまま拍に割り付ける
 *  5. 小節の頭（1 拍目）の位置を、コードの変わり目がそろう位置として選ぶ
 */
(function (G) {
  'use strict';
  const FW = {};

  // ---------------------------------------------------------------- コード名の解析
  const NOTE_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  function norm(s) { return s.normalize('NFKC').replace(/♯/g, '#').replace(/♭/g, 'b'); }
  function parseRoot(s) {
    const m = /^([A-G])([#b]?)/.exec(s);
    if (!m) return null;
    let pc = NOTE_PC[m[1]];
    if (m[2] === '#') pc++; else if (m[2] === 'b') pc--;
    return { pc: (pc + 12) % 12, len: m[0].length };
  }

  /** コード名 → 構成音（ルートからの半音数と重み）、ルート、ベース */
  function chordInfo(name) {
    let s = norm(name).replace(/\s+/g, '');
    let bass = null;
    const sl = /\/([A-G][#b]?)$/.exec(s);
    if (sl) { bass = parseRoot(sl[1]).pc; s = s.slice(0, -sl[0].length); }
    const r = parseRoot(s);
    if (!r) return null;
    let q = s.slice(r.len).replace(/[()]/g, '');
    const tones = new Map();
    const add = (iv, w) => { iv = ((iv % 12) + 12) % 12; tones.set(iv, Math.max(tones.get(iv) || 0, w)); };
    let third = 4, fifth = 7, seventh = null, sixth = false;
    if (/^5$/.test(q)) { third = null; q = ''; }
    if (/^(min|m)(?!aj)/.test(q)) { third = 3; q = q.replace(/^(min|m)/, ''); }
    if (/^(dim|°|o)/.test(q)) { third = 3; fifth = 6; if (/^(dim|°|o)7/.test(q)) seventh = 9; q = q.replace(/^(dim|°|o)7?/, ''); }
    if (/^ø/.test(q)) { third = 3; fifth = 6; seventh = 10; q = q.replace(/^ø7?/, ''); }
    if (/^(aug|\+)(?!\d*[59])/.test(q) || /^aug/.test(q)) { fifth = 8; q = q.replace(/^(aug|\+)/, ''); }
    if (/sus2/.test(q)) third = 2; else if (/sus4?/.test(q)) third = 5;
    q = q.replace(/sus[24]?/, '');
    if (/(M|maj|△)7/.test(q) || /^(M|maj|△)(9|11|13)/.test(q)) seventh = 11;
    else if (/(^|[^#b+\-\d])7/.test(q)) seventh = seventh === null ? 10 : seventh;
    if (/(b5|-5)/.test(q)) fifth = 6;
    if (/(#5|\+5)/.test(q)) fifth = 8;
    if (/(^|[^1\d#b])6/.test(q)) sixth = true;
    // テンション（add なしの 9/11/13 は 7th を含む）
    const ten = q.replace(/(b5|-5|#5|\+5)/g, '');
    const re = /(add)?([#b+\-]?)(9|11|13)/g; let m;
    while ((m = re.exec(ten))) {
      const acc = m[2] === '#' || m[2] === '+' ? 1 : (m[2] === 'b' || m[2] === '-' ? -1 : 0);
      const base = { 9: 2, 11: 5, 13: 9 }[m[3]];
      add(base + acc, 0.35);
      if (!m[1] && acc === 0 && seventh === null && !/(M|maj|△)/.test(q)) seventh = 10;
    }
    add(0, 1);
    if (third !== null) add(third, 0.9);
    if (fifth !== null) add(fifth, 0.6);
    if (seventh !== null) add(seventh, 0.6);
    if (sixth) add(9, 0.5);
    return { root: r.pc, bass: bass === null ? r.pc : bass, tones };
  }
  FW.chordInfo = chordInfo;

  function chordTemplates(name) {
    const ci = chordInfo(name);
    const tr = new Float64Array(12), bs = new Float64Array(12);
    if (!ci) return null;
    for (const [iv, w] of ci.tones) tr[(ci.root + iv) % 12] = w;
    bs[ci.bass] = 1; bs[(ci.bass + 7) % 12] = 0.25;
    return { tr, bs };
  }

  // ---------------------------------------------------------------- テキストの解析
  /** コード付きテキスト（ChordWiki 形式）→ メタ情報と、時刻つきのコード列 */
  FW.parseChordText = function (text) {
    const out = { title: '', subtitle: '', key: '', bpmHint: null, blocks: [], hasTimes: false };
    let cur = null;
    const lines = text.replace(/\r/g, '').split('\n');
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      const dir = /^\{\s*([a-z_]+)\s*:\s*(.*?)\s*\}$/i.exec(line);
      if (dir) {
        const k = dir[1].toLowerCase(), v = dir[2];
        if (k === 'title' || k === 't') out.title = v;
        else if (k === 'subtitle' || k === 'st') out.subtitle = v;
        else if (k === 'key') out.key = v;
        else if (k === 'comment' || k === 'c') {
          const tm = /^(\d{1,2}):(\d{2})(?:\.(\d+))?$/.exec(v);
          if (tm) {
            cur = { time: (+tm[1]) * 60 + (+tm[2]) + (tm[3] ? +('0.' + tm[3]) : 0), chords: [] };
            out.blocks.push(cur); out.hasTimes = true;
          } else {
            const b = /BPM\s*[約≒~〜]?\s*(\d+(?:\.\d+)?)/i.exec(norm(v));
            if (b && out.bpmHint === null) out.bpmHint = +b[1];
          }
        }
        continue;
      }
      const re = /\[([^\]]+)\]([^\[]*)/g; let m;
      while ((m = re.exec(raw))) {
        const name = norm(m[1]).trim();
        if (!parseRoot(name)) continue; // N.C. などは飛ばす
        if (!cur) { cur = { time: null, chords: [] }; out.blocks.push(cur); }
        // コードの後ろの空白の長さを、長さの目安にする（全角=1、半角=0.5）
        let w = 0;
        for (const ch of m[2]) { if (ch === '　') w += 1; else if (ch === ' ' || ch === '\t') w += 0.5; else w += 0.5; }
        cur.chords.push({ name, weight: Math.max(1, w) });
      }
    }
    out.blocks = out.blocks.filter(b => b.chords.length);
    return out;
  };

  // ---------------------------------------------------------------- 信号処理の部品
  function makeFFT(n) {
    const levels = Math.log2(n) | 0;
    const rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) { let x = i, y = 0; for (let b = 0; b < levels; b++) { y = (y << 1) | (x & 1); x >>= 1; } rev[i] = y; }
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
    const win = new Float64Array(n);
    for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
    const re = new Float64Array(n), im = new Float64Array(n);
    /** x[off..off+n) に窓をかけて FFT し、振幅スペクトル（0..n/2）を mag に書く */
    return function (x, off, mag) {
      for (let i = 0; i < n; i++) { const j = rev[i]; const k = off + j; re[i] = (k >= 0 && k < x.length ? x[k] : 0) * win[j]; im[i] = 0; }
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1, step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = i, k = 0; j < i + half; j++, k += step) {
            const l = j + half;
            const tr = re[l] * cos[k] + im[l] * sin[k];
            const ti = -re[l] * sin[k] + im[l] * cos[k];
            re[l] = re[j] - tr; im[l] = im[j] - ti; re[j] += tr; im[j] += ti;
          }
        }
      }
      for (let i = 0; i <= n / 2; i++) mag[i] = Math.hypot(re[i], im[i]);
    };
  }

  /** 低域通過フィルタをかけてから間引く */
  function downsample(x, sr, target) {
    const d = Math.max(1, Math.round(sr / target));
    if (d === 1) return { y: x, sr };
    const taps = 8 * d + 1, h = new Float64Array(taps), fc = 0.45 / d; let sum = 0;
    for (let i = 0; i < taps; i++) {
      const t = i - (taps - 1) / 2;
      const s = t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t);
      h[i] = s * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (taps - 1))); sum += h[i];
    }
    for (let i = 0; i < taps; i++) h[i] /= sum;
    const n = Math.floor(x.length / d), y = new Float32Array(n), c = (taps - 1) / 2;
    for (let o = 0; o < n; o++) {
      const ctr = o * d; let acc = 0;
      const a = Math.max(0, c - ctr), b = Math.min(taps, x.length - ctr + c);
      for (let i = a; i < b; i++) acc += h[i] * x[ctr - c + i];
      y[o] = acc;
    }
    return { y, sr: sr / d };
  }

  const tick = () => new Promise(r => setTimeout(r, 0));

  // ---------------------------------------------------------------- 音源の解析
  /**
   * @param {Float32Array} x モノラル PCM
   * @param {number} sr サンプリング周波数
   * @param {{bpm?:number, bpmHint?:number}} opts bpm を指定するとテンポ推定を省く
   * @param {(p:number, msg:string)=>void} [progress]
   */
  FW.analyze = async function (x, sr, opts, progress) {
    opts = opts || {}; progress = progress || (() => {});
    const ds = downsample(x, sr, 11025); const y = ds.y, fs = ds.sr;
    const duration = y.length / fs;
    progress(0.05, '音源を準備しました');
    await tick();

    // --- オンセット（スペクトルの増え方）
    const N1 = 1024, H1 = 256, fft1 = makeFFT(N1), mag1 = new Float64Array(N1 / 2 + 1);
    const nf1 = Math.floor((y.length - N1) / H1) + 1;
    const env = new Float64Array(nf1), rmsF = new Float64Array(nf1);
    let prev = new Float64Array(N1 / 2 + 1), cur = new Float64Array(N1 / 2 + 1);
    for (let f = 0; f < nf1; f++) {
      fft1(y, f * H1, mag1);
      let flux = 0, e = 0;
      for (let k = 1; k <= N1 / 2; k++) { cur[k] = Math.log1p(100 * mag1[k]); const d = cur[k] - prev[k]; if (d > 0) flux += d; e += mag1[k] * mag1[k]; }
      env[f] = f ? flux : 0; rmsF[f] = Math.sqrt(e);
      const t = prev; prev = cur; cur = t;
      if ((f & 1023) === 0) { progress(0.05 + 0.3 * f / nf1, '拍を探しています'); await tick(); }
    }
    const fr = fs / H1; // オンセットのフレームレート
    // 局所平均を引いて正規化
    const W = Math.round(fr * 0.5), ma = new Float64Array(nf1);
    { let s = 0; for (let i = 0; i < nf1 + W; i++) { if (i < nf1) s += env[i]; if (i - 2 * W - 1 >= 0) s -= env[i - 2 * W - 1]; const c = i - W; if (c >= 0 && c < nf1) ma[c] = s / (Math.min(nf1 - 1, c + W) - Math.max(0, c - W) + 1); } }
    let sd = 0;
    for (let i = 0; i < nf1; i++) { env[i] = Math.max(0, env[i] - ma[i]); sd += env[i] * env[i]; }
    sd = Math.sqrt(sd / nf1) || 1;
    for (let i = 0; i < nf1; i++) env[i] /= sd;

    // --- テンポ（自己相関＋テンポの事前分布）
    let bpm = opts.bpm || null, tempoCands = [];
    if (!bpm) {
      const center = opts.bpmHint || 110, sig = opts.bpmHint ? 0.35 : 0.9;
      const lmin = Math.floor(fr * 60 / 220), lmax = Math.ceil(fr * 60 / 45);
      const ac = new Float64Array(lmax * 2 + 2);
      for (let l = 1; l < ac.length; l++) { let s = 0; for (let i = l; i < nf1; i++) s += env[i] * env[i - l]; ac[l] = s / (nf1 - l); }
      let best = -1, bl = 0;
      const sc = new Float64Array(lmax + 1);
      for (let l = lmin; l <= lmax; l++) {
        const b = 60 * fr / l, pr = Math.exp(-0.5 * Math.pow(Math.log2(b / center) / sig, 2));
        sc[l] = (ac[l] + 0.5 * ac[2 * l]) * pr;
        if (sc[l] > best) { best = sc[l]; bl = l; }
      }
      // 放物線補間で小数のラグに
      let lag = bl;
      if (bl > lmin && bl < lmax) { const a = sc[bl - 1], b = sc[bl], c = sc[bl + 1]; const den = a - 2 * b + c; if (den < 0) lag = bl + 0.5 * (a - c) / den; }
      bpm = 60 * fr / lag;
      for (let l = lmin + 1; l < lmax; l++) if (sc[l] > sc[l - 1] && sc[l] >= sc[l + 1]) tempoCands.push({ bpm: 60 * fr / l, s: sc[l] / best });
      tempoCands.sort((a, b) => b.s - a.s); tempoCands = tempoCands.slice(0, 4);
    }
    progress(0.4, 'テンポ ' + bpm.toFixed(1));
    await tick();

    // --- 拍の追跡（Ellis の動的計画法）
    const P = 60 * fr / bpm, tight = 100;
    const score = new Float64Array(nf1), back = new Int32Array(nf1).fill(-1);
    const lo = Math.round(2 * P), hi = Math.max(1, Math.round(P / 2));
    for (let t = 0; t < nf1; t++) {
      let bestv = -Infinity, bi = -1;
      for (let tau = t - lo; tau <= t - hi; tau++) {
        if (tau < 0) continue;
        const v = score[tau] - tight * Math.pow(Math.log((t - tau) / P), 2);
        if (v > bestv) { bestv = v; bi = tau; }
      }
      score[t] = env[t] + (bi >= 0 ? Math.max(0, bestv) : 0);
      back[t] = bestv > 0 ? bi : -1;
    }
    let last = nf1 - 1, lb = -Infinity;
    for (let t = Math.max(0, nf1 - Math.round(2 * P)); t < nf1; t++) if (score[t] > lb) { lb = score[t]; last = t; }
    const bf = [];
    for (let t = last; t >= 0; t = back[t]) bf.push(t);
    bf.reverse();
    // 先頭の空白部分にも拍を延長しておく（無音なら後で「休み」になる）
    const pf = P;
    while (bf.length && bf[0] - pf >= 0) bf.unshift(Math.round(bf[0] - pf));
    while (bf.length && bf[bf.length - 1] + pf < nf1) bf.push(Math.round(bf[bf.length - 1] + pf));
    const hop1 = H1 / fs;
    const beats = bf.map(f => (f * H1 + N1 / 2) / fs);
    progress(0.5, '拍 ' + beats.length + ' 個');
    await tick();

    // --- クロマ（12 音の響き）
    const N2 = 4096, H2 = 512, fft2 = makeFFT(N2), mag2 = new Float64Array(N2 / 2 + 1);
    const nf2 = Math.max(1, Math.floor((y.length - N2) / H2) + 1);
    const binPc = new Int8Array(N2 / 2 + 1).fill(-1), binW = new Float64Array(N2 / 2 + 1), binBass = new Uint8Array(N2 / 2 + 1);
    for (let k = 1; k <= N2 / 2; k++) {
      const f = k * fs / N2;
      if (f < 40 || f > 2500) continue;
      const midi = 69 + 12 * Math.log2(f / 440), r = Math.round(midi), dv = midi - r;
      binPc[k] = ((r % 12) + 12) % 12; binW[k] = Math.exp(-dv * dv / (2 * 0.2 * 0.2));
      binBass[k] = f < 200 ? 1 : (f >= 100 ? 2 : 0); // 1=低音のみ、2=上声のみ
      if (f >= 100 && f < 200) binBass[k] = 3; // 両方に入れる
    }
    const M = beats.length;
    const btr = Array.from({ length: M }, () => new Float64Array(12));
    const bbs = Array.from({ length: M }, () => new Float64Array(12));
    const bcnt = new Float64Array(M), brms = new Float64Array(M);
    const bEnd = j => (j + 1 < M ? beats[j + 1] : beats[j] + 60 / bpm);
    let j = 0;
    const ftr = new Float64Array(12), fbs = new Float64Array(12);
    for (let f = 0; f < nf2; f++) {
      const tc = (f * H2 + N2 / 2) / fs;
      while (j < M - 1 && tc >= beats[j + 1]) j++;
      if (tc < beats[0] || tc >= bEnd(M - 1)) continue;
      // 窓（約0.37秒）が隣の拍に大きくはみ出すフレームは使わない（隣のコードが漏れ込むため）
      const g = Math.min(N2 / fs / 4, 0.25 * (bEnd(j) - beats[j]));
      if (tc < beats[j] + g || tc > bEnd(j) - g) continue;
      fft2(y, f * H2, mag2);
      // パワー（振幅の2乗）で集計し、フレームごとに最大値=1にそろえる
      // （対数で圧縮すると雑音まで同じ重みになり、12 音の差が消えるため）
      ftr.fill(0); fbs.fill(0); let e = 0;
      for (let k = 1; k <= N2 / 2; k++) {
        const pc = binPc[k]; if (pc < 0) continue;
        const pw = mag2[k] * mag2[k], v = pw * binW[k];
        const g = binBass[k];
        if (g === 1 || g === 3) fbs[pc] += v;
        if (g === 2 || g === 3) ftr[pc] += v;
        e += pw;
      }
      let mt = 0, mb = 0;
      for (let p = 0; p < 12; p++) { if (ftr[p] > mt) mt = ftr[p]; if (fbs[p] > mb) mb = fbs[p]; }
      const tr = btr[j], bs = bbs[j];
      for (let p = 0; p < 12; p++) { tr[p] += mt ? ftr[p] / mt : 0; bs[p] += mb ? fbs[p] / mb : 0; }
      bcnt[j]++; brms[j] += Math.sqrt(e);
      if ((f & 255) === 0) { progress(0.5 + 0.45 * f / nf2, '和音を聴いています'); await tick(); }
    }
    for (let i = 0; i < M; i++) if (bcnt[i]) { brms[i] /= bcnt[i]; for (let p = 0; p < 12; p++) { btr[i][p] /= bcnt[i]; bbs[i][p] /= bcnt[i]; } }
    progress(1, '解析が終わりました');
    return { duration, bpm, tempoCands, beats, beatEnd: beats.map((_, i) => bEnd(i)), chroma: btr, bass: bbs, rms: brms, env, envRate: fr, hop1 };
  };

  // ---------------------------------------------------------------- 照合と割り付け
  function corr(a, b) {
    let ma = 0, mb = 0; for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; } ma /= 12; mb /= 12;
    let s = 0, sa = 0, sb = 0;
    for (let i = 0; i < 12; i++) { const x = a[i] - ma, y = b[i] - mb; s += x * y; sa += x * x; sb += y * y; }
    return sa && sb ? s / Math.sqrt(sa * sb) : 0;
  }

  /**
   * コード列を拍に割り付け、小節に分ける
   * @param {object} an FW.analyze の結果
   * @param {object} parsed FW.parseChordText の結果
   * @param {{beatsPerBar?:number, tol?:number}} opts
   */
  FW.align = function (an, parsed, opts) {
    opts = opts || {};
    const bpb = opts.beatsPerBar || 4, tol = opts.tol == null ? 1.5 : opts.tol;
    const M = an.beats.length;
    // 並び順どおりのコード列と、それぞれの時間窓
    const seq = [];
    const blocks = parsed.blocks;
    for (let b = 0; b < blocks.length; b++) {
      const blk = blocks[b];
      const t0 = blk.time == null ? 0 : blk.time;
      const nextT = blocks.slice(b + 1).find(x => x.time != null);
      const t1 = nextT ? nextT.time : an.duration;
      const timed = blk.time != null && parsed.hasTimes;
      const wsum = blk.chords.reduce((s, c) => s + c.weight, 0);
      let acc = 0;
      for (const c of blk.chords) {
        const es = t0 + (t1 - t0) * acc / wsum; acc += c.weight;
        const ee = t0 + (t1 - t0) * acc / wsum;
        seq.push({ name: c.name, block: b, ws: timed ? t0 - tol : -1e9, we: timed ? t1 + tol : 1e9, es: timed ? es : -1e9, ee: timed ? ee : 1e9 });
      }
    }
    const K = seq.length;
    if (!K || !M) throw new Error('コードまたは拍が見つかりません');
    // 拍ごと・コードごとの一致度
    const vocab = [...new Set(seq.map(s => s.name))];
    const tpl = vocab.map(chordTemplates);
    const vs = Array.from({ length: M }, (_, j) => vocab.map((_, v) => tpl[v] ? corr(an.chroma[j], tpl[v].tr) + 0.5 * corr(an.bass[j], tpl[v].bs) : 0));
    const vidx = seq.map(s => vocab.indexOf(s.name));
    // 曲の前後の「休み」：音が小さい拍、またはどのコードとも合わない拍（ドラムだけのフィルなど）
    const sorted = Array.from(an.rms).sort((a, b) => a - b), med = sorted[Math.floor(sorted.length / 2)] || 1;
    const nSc = Array.from(an.rms, (r, j) => {
      const q = r / med, byEnergy = q < 0.08 ? 1.2 : q < 0.2 ? 0.4 : -1;
      const bestv = Math.max(...vs[j]);
      return Math.max(byEnergy, bestv < 0.3 ? 0.35 : -1);
    });
    const tmid = j => (an.beats[j] + an.beatEnd[j]) / 2;
    const S = K + 2; // 0=曲の前、1..K=コード、K+1=曲の後
    const local = new Float64Array(M * S);
    for (let j = 0; j < M; j++) {
      const t = tmid(j);
      local[j * S] = nSc[j]; local[j * S + K + 1] = nSc[j];
      for (let k = 0; k < K; k++) {
        const s = seq[k];
        let pen = 0;
        if (t < s.ws) pen += 0.8 * (s.ws - t); else if (t > s.we) pen += 0.8 * (t - s.we);
        const slack = 0.6;
        if (t < s.es - slack) pen += 0.08 * (s.es - slack - t); else if (t > s.ee + slack) pen += 0.08 * (t - s.ee - slack);
        local[j * S + k + 1] = vs[j][vidx[k]] - pen;
      }
    }
    function run(phase, pens) {
      const D = new Float64Array(M * S).fill(-Infinity), B = new Uint8Array(M * S);
      D[0] = local[0]; D[1] = local[1];
      for (let j = 1; j < M; j++) {
        const pos = ((j - phase) % bpb + bpb) % bpb, cp = pens ? pens[pos] : 0;
        const o = j * S, p = (j - 1) * S;
        for (let k = 0; k < S; k++) {
          let best = D[p + k], from = 0;
          if (k > 0) { const v = D[p + k - 1] - (k <= K ? cp : 0); if (v > best) { best = v; from = 1; } }
          D[o + k] = best + local[o + k]; B[o + k] = from;
        }
      }
      let k = D[(M - 1) * S + K] > D[(M - 1) * S + K + 1] ? K : K + 1;
      const total = D[(M - 1) * S + k];
      const st = new Int32Array(M);
      for (let j = M - 1; j >= 0; j--) { st[j] = k; if (j > 0 && B[j * S + k]) k--; }
      return { total, st };
    }
    // 1 回目：位置の制約なしで割り付け、変わり目の位置から小節の頭を推定
    const free = run(0, null);
    const hist = new Float64Array(bpb);
    for (let j = 1; j < M; j++) if (free.st[j] !== free.st[j - 1] && free.st[j] >= 1 && free.st[j] <= K) hist[j % bpb]++;
    // 2 回目：変わり目を 1 拍目（次に小節の中央）に寄せて割り付け直し、最も整合する頭の位置を選ぶ
    // grid='half'（標準）：変わり目を 1 拍目か 3 拍目にそろえる。'beat'：1 拍単位の変化も残す
    // 2・4 拍目の変化は 8 分音符の「食い」で 1 拍前にずれて見えることが多いため、標準では寄せる
    const half = (opts.grid || 'half') === 'half';
    const pens = bpb === 4 ? (half ? [0, 4, 0.2, 4] : [0, 0.6, 0.2, 0.6])
      : bpb === 3 ? [0, 0.5, 0.5] : Array.from({ length: bpb }, (_, i) => (i ? 0.5 : 0));
    let best = null;
    for (let ph = 0; ph < bpb; ph++) {
      const r = run(ph, pens);
      if (!best || r.total > best.total) best = { ...r, phase: ph };
    }
    const st = best.st, phase = best.phase;
    // 小節に分ける
    let first = 0; while (first < M && st[first] === 0) first++;
    let lastB = M - 1; while (lastB >= 0 && st[lastB] === K + 1) lastB--;
    if (first > lastB) throw new Error('割り付けに失敗しました');
    const barStart = first - (((first - phase) % bpb + bpb) % bpb);
    const bars = [];
    for (let b0 = barStart; b0 <= lastB; b0 += bpb) {
      const runs = [];
      let sc = 0, n = 0, mg = 0;
      for (let jj = b0; jj < b0 + bpb; jj++) {
        if (jj < first || jj > lastB) { const nm = 'N'; if (runs.length && runs[runs.length - 1].name === nm) runs[runs.length - 1].beats++; else runs.push({ name: nm, beats: 1, k: -1 }); continue; }
        const k = st[jj] - 1, nm = seq[k].name;
        const v = vs[jj][vidx[k]]; sc += v; n++;
        let alt = -Infinity; for (let u = 0; u < vocab.length; u++) if (u !== vidx[k] && vs[jj][u] > alt) alt = vs[jj][u];
        mg += v - (alt === -Infinity ? v : alt);
        const prevK = runs.length ? runs[runs.length - 1].k : null;
        if (runs.length && prevK === k) runs[runs.length - 1].beats++;
        else runs.push({ name: nm, beats: 1, k });
      }
      const t0 = b0 >= 0 && b0 < M ? an.beats[b0] : (b0 < 0 ? an.beats[0] + b0 * 60 / an.bpm : an.beatEnd[M - 1]);
      const lastJ = Math.min(M - 1, b0 + bpb - 1);
      const t1 = lastJ >= 0 ? an.beatEnd[lastJ] : t0 + bpb * 60 / an.bpm;
      bars.push({ start: Math.max(0, t0), end: t1, runs, fit: n ? sc / n : 0, margin: n ? mg / n : 0, block: null });
    }
    // 各ブロック（{comment:m:ss}）がどの小節から始まるか
    const blockBar = new Map();
    for (let b = 0; b < blocks.length; b++) {
      const kFirst = seq.findIndex(s => s.block === b);
      let jFirst = -1; for (let jj = 0; jj < M; jj++) if (st[jj] - 1 === kFirst) { jFirst = jj; break; }
      if (jFirst < 0) continue;
      const bi = Math.floor((jFirst - barStart) / bpb);
      if (!blockBar.has(bi)) blockBar.set(bi, b);
    }
    for (const [bi, b] of blockBar) if (bars[bi]) bars[bi].block = b;
    // 最後のコードの残響だけが次の小節にはみ出した場合は、その小節を出さない
    while (bars.length > 1) {
      const lb = bars[bars.length - 1], pb = bars[bars.length - 2];
      const chordRuns = lb.runs.filter(r => r.k >= 0);
      const prevLast = pb.runs[pb.runs.length - 1];
      if (chordRuns.length === 1 && lb.runs[0].k === prevLast.k && lb.runs.length > 1 && lb.block === null) bars.pop();
      else break;
    }
    // 要確認：はっきり別のコードが合う（候補が出る）小節か、どのコードともほとんど合わない小節
    // （CM7 と Em のように構成音が重なるコードは僅差になりやすいので、僅差は印を付けない）
    const NM = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
    const cand = [...vocab];
    for (let r = 0; r < 12; r++) for (const q of ['', 'm', '7', 'm7']) { const n = NM[r] + q; if (!cand.includes(n)) cand.push(n); }
    const ctpl = cand.map(chordTemplates);
    let jj = barStart;
    bars.forEach(b => {
      const b0 = jj; jj += bpb;
      let off = 0;
      b.suggest = b.runs.map(r => {
        const from = b0 + off; off += r.beats;
        if (r.k < 0) return null;
        let best = -Infinity, bn = null, cur = 0;
        for (let u = 0; u < cand.length; u++) {
          if (!ctpl[u]) continue;
          let s = 0;
          for (let q = from; q < from + r.beats; q++) if (q >= 0 && q < M) s += corr(an.chroma[q], ctpl[u].tr) + 0.5 * corr(an.bass[q], ctpl[u].bs);
          if (cand[u] === r.name) cur = s;
          if (s > best) { best = s; bn = cand[u]; }
        }
        return bn !== r.name && best - cur > 0.35 * r.beats ? { from: r.name, to: bn } : null;
      }).filter(Boolean);
      b.weak = b.runs.some(r => r.k >= 0) && (b.fit < 0.3 || b.suggest.length > 0);
    });
    // 表示する BPM は、実際に追った拍の間隔（中央値）から求める
    const iv = []; for (let q = 1; q < M; q++) iv.push(an.beats[q] - an.beats[q - 1]);
    iv.sort((a, b) => a - b);
    const bpmShown = iv.length ? 60 / iv[Math.floor(iv.length / 2)] : an.bpm;
    return { bars, phase, bpb, bpm: bpmShown, hist: Array.from(hist), K, M, score: best.total };
  };

  // ---------------------------------------------------------------- ChordWiki 形式で出力
  function mmss(t) { t = Math.max(0, t); const m = Math.floor(t / 60), s = Math.floor(t % 60); return m + ':' + String(s).padStart(2, '0'); }
  FW.mmss = mmss;

  function renderBar(bar, bpb) {
    const rs = bar.runs.filter(r => r.name !== 'N');
    if (!rs.length) return 'N.C.';
    if (rs.length === 1 && bar.runs.length === 1) return '[' + rs[0].name + ']';
    const even = bar.runs.length > 1 && bar.runs.every(r => r.beats === bar.runs[0].beats);
    return bar.runs.map(r => {
      const head = r.name === 'N' ? '-' : '[' + r.name + ']';
      return even ? head : head + ' /'.repeat(r.beats - 1);
    }).join(' ');
  }
  FW.renderBar = renderBar;

  /**
   * 行の組み方：1 行 per 小節。同じ進行（per 小節ぶん）が曲中で繰り返される位置では行を改め、
   * 繰り返しの頭がいつも行の頭にそろうようにする。
   * @returns {{start:number, idx:number[], cells:string[]}[]}
   */
  FW.layout = function (res, per) {
    per = per || 4;
    const cells = res.bars.map(b => renderBar(b, res.bpb)), n = cells.length;
    const keyAt = i => (i + per <= n ? cells.slice(i, i + per).join('|') : null);
    const count = new Map();
    for (let i = 0; i < n; i++) { const k = keyAt(i); if (k) count.set(k, (count.get(k) || 0) + 1); }
    const rep = i => { const k = keyAt(i); return !!k && count.get(k) >= 2 && new Set(cells.slice(i, i + per)).size > 1; };
    const lines = [];
    let cur = null;
    for (let i = 0; i < n; i++) {
      const brk = !cur || cur.cells.length === per || (rep(i) && !rep(cur.start) && cur.cells.length > 0);
      if (brk) { cur = { start: i, idx: [], cells: [] }; lines.push(cur); }
      cur.idx.push(i); cur.cells.push(cells[i]);
    }
    return lines;
  };

  /**
   * @param {object} res FW.align の結果
   * @param {object} parsed FW.parseChordText の結果
   * @param {{perLine?:number, sections?:boolean}} opts
   */
  FW.toChordWiki = function (res, parsed, opts) {
    opts = opts || {};
    const per = opts.perLine || 4, bpb = res.bpb;
    const out = [];
    if (parsed.title) out.push('{title:' + parsed.title + '}');
    if (parsed.subtitle) out.push('{subtitle:' + parsed.subtitle + '}');
    if (parsed.key) out.push('{key:' + parsed.key + '}');
    out.push('{comment:BPM ' + Math.round(res.bpm) + '　' + bpb + '/4　全' + res.bars.length + '小節（音源から自動で譜割り）}');
    const weak = res.bars.map((b, i) => {
      if (!b.weak) return null;
      const s = (b.suggest || []).map(x => x.from + '→' + x.to + '？').join(' ');
      return (i + 1) + (s ? '（' + s + '）' : '');
    }).filter(Boolean);
    if (weak.length) out.push('{comment:要確認の小節（音とコードの一致が弱い）：' + weak.join('、') + '}');
    const linesPerPara = opts.linesPerPara || 2;
    FW.layout(res, per).forEach((ln, li) => {
      if (li % linesPerPara === 0) { out.push(''); out.push('{comment:' + mmss(res.bars[ln.start].start) + '（' + (ln.start + 1) + '小節目）}'); }
      out.push('| ' + ln.cells.join(' | ') + ' |');
    });
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FW;
  G.Fuwari = FW;
})(typeof globalThis !== 'undefined' ? globalThis : this);
