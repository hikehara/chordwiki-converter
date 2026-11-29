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

  // ---------------------------------------------------------------- 歌詞つき譜面の解析
  /**
   * 歌詞つきの ChordWiki 譜面（[C]歌詞…）を行ごとに分解し、割り付け用のコード列（blocks）を作る。
   * コードだけの行の「×2」は展開する。[?] は「何のコードでも入る枠」として残す。
   * 時刻（{comment:0:09}）があれば、続くコードのある行の位置の目安として持たせる（出力には書かない）
   */
  FW.parseSheet = function (text) {
    const meta = { title: '', subtitle: '', key: '', capo: null, bpmHint: null };
    const lines = [];
    let pt = null; // 直前に書かれていた時刻（次のコードのある行に持たせる）
    for (const raw of text.replace(/\r/g, '').split('\n')) {
      const line = raw.replace(/\s+$/, '');
      if (!line.trim()) { lines.push({ kind: 'blank' }); continue; }
      const dir = /^\{\s*([a-z_]+)\s*:\s*(.*?)\s*\}$/i.exec(line.trim());
      if (dir) {
        const k = dir[1].toLowerCase(), v = dir[2];
        if (k === 'title' || k === 't') meta.title = v;
        else if (k === 'subtitle' || k === 'st') meta.subtitle = v;
        else if (k === 'key') meta.key = v;
        else if (k === 'comment' || k === 'c') {
          const cp = /capo\s*[:：]?\s*(\d+)|カポ\s*[:：]?\s*(\d+)/i.exec(norm(v));
          const bp = /BPM\s*[約≒~〜]?\s*(\d+(?:\.\d+)?)/i.exec(norm(v));
          if (cp) meta.capo = +(cp[1] || cp[2]);
          else if (bp) { if (meta.bpmHint === null) meta.bpmHint = +bp[1]; }
          else {
            // 時刻（{comment:0:09}）は、続く行を置く位置の目安にする（出力には書かない）
            const tm = /^(\d{1,2}):(\d{2})(?:\.(\d+))?$/.exec(v);
            if (tm) pt = (+tm[1]) * 60 + (+tm[2]) + (tm[3] ? +('0.' + tm[3]) : 0);
            else if (!/^\d{1,2}:\d{2}/.test(v)) lines.push({ kind: 'section', label: v });
          }
        } else lines.push({ kind: 'other', raw: line });
        continue;
      }
      const re = /\[([^\]]*)\]/g; let m, last = 0; const segs = []; let lead = '';
      while ((m = re.exec(line))) {
        const txt = line.slice(last, m.index);
        if (segs.length) segs[segs.length - 1].text += txt; else lead += txt;
        const nm = norm(m[1]).trim();
        segs.push({ chord: nm === '?' || parseRoot(nm) ? nm : null, raw: m[1], text: '' });
        last = re.lastIndex;
      }
      const rest = line.slice(last);
      if (segs.length) segs[segs.length - 1].text += rest; else lead += rest;
      const real = segs.filter(s => s.chord);
      if (!real.length) { lines.push({ kind: 'lyric', lead: line, segs: [] }); continue; }
      const textAll = lead + segs.map(s => s.text).join('');
      const rp = /[(（]?\s*[x×X✕]\s*(\d)\s*[)）]?\s*$/.exec(norm(textAll).trim());
      const chordOnly = !norm(textAll).replace(/[(（]?\s*[x×X✕]\s*\d\s*[)）]?\s*$/, '').replace(/[\s|｜\/%\-]/g, '');
      lines.push({ kind: chordOnly ? 'chords' : 'lyric', lead, segs, rep: chordOnly && rp ? +rp[1] : 1, time: pt });
      pt = null;
    }
    // 割り付け用：歌詞行・コード行を 1 ブロックずつ。補う枠を置ける位置（段落の頭・最初・最後）
    const blocks = [], gaps = [0];
    let k = 0, paraStart = true, hasTimes = false;
    lines.forEach((ln, li) => {
      if (ln.kind === 'blank' || ln.kind === 'section') { paraStart = true; return; }
      if (ln.kind !== 'lyric' && ln.kind !== 'chords') return;
      const chords = [];
      for (let r = 0; r < (ln.rep || 1); r++) ln.segs.forEach((s, si) => { if (s.chord) chords.push({ name: s.chord, weight: Math.max(1, [...s.text].length), ref: { line: li, seg: si, rep: r } }); });
      if (!chords.length) return;
      // 補う枠を置ける位置：段落の頭と、コードだけの行（間奏など）の前後
      if ((paraStart || ln.kind === 'chords') && k > 0) gaps.push(k);
      paraStart = ln.kind === 'chords'; // コードだけの行（イントロ等）の後ろも区切り
      ln.block = blocks.length;
      blocks.push({ time: ln.time == null ? null : ln.time, chords });
      if (ln.time != null) hasTimes = true;
      k += chords.length;
    });
    gaps.push(k);
    // timeSpread:false＝時刻は「この時刻から次の時刻までの間に置く」目安にだけ使う。譜面にない間奏などが間に入るので、
    // コードが時間の中に均等に並ぶとは見なさない
    return { meta, lines, blocks, gaps: [...new Set(gaps)], hasTimes, timeSpread: false, bpmHint: meta.bpmHint, title: meta.title, subtitle: meta.subtitle, key: meta.key };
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

  /** クロマを shift 半音ぶん読み替える（書かれたコード＝鳴っている音 − shift） */
  function rotate(arr, shift) {
    if (!shift) return arr;
    return arr.map(c => { const r = new Float64Array(12); for (let p = 0; p < 12; p++) r[p] = c[(p + shift) % 12]; return r; });
  }

  // 候補コード（要確認の候補や、譜面にない部分の推定に使う）
  const NM = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  function candidates(vocab) {
    const cand = [...vocab];
    for (let r = 0; r < 12; r++) for (const q of ['', 'm', '7', 'm7']) { const n = NM[r] + q; if (!cand.includes(n)) cand.push(n); }
    return cand;
  }

  /**
   * 譜面が実際の音から何半音ずれて書かれているか（カポなど）を推定する。
   * 12 通りにずらして、拍ごとに「譜面のコードのどれかとよく合う」度合いを比べる
   * @param {object} an FW.analyze の結果
   * @param {string[]} names 譜面のコード名
   * @param {number|null} capoHint 譜面に書かれたカポ（あれば少しだけ優先）
   */
  FW.detectShift = function (an, names, capoHint) {
    const tpl = [...new Set(names.filter(n => n !== '?'))].map(chordTemplates).filter(Boolean);
    if (!tpl.length) return { shift: 0, scores: [] };
    const M = an.chroma.length, scores = [];
    const cr = new Float64Array(12), br = new Float64Array(12);
    for (let s = 0; s < 12; s++) {
      let tot = 0;
      for (let j = 0; j < M; j++) {
        const c = an.chroma[j], b = an.bass[j];
        for (let p = 0; p < 12; p++) { cr[p] = c[(p + s) % 12]; br[p] = b[(p + s) % 12]; }
        let best = -Infinity;
        for (const t of tpl) { const v = corr(cr, t.tr) + 0.5 * corr(br, t.bs); if (v > best) best = v; }
        tot += best;
      }
      scores.push(tot / M + (capoHint != null && s === ((capoHint % 12) + 12) % 12 ? 0.02 : 0));
    }
    let shift = 0; for (let s = 1; s < 12; s++) if (scores[s] > scores[shift]) shift = s;
    if (shift && scores[shift] - scores[0] < 0.03) shift = 0; // ずらさない場合と僅差なら、ずらさない
    return { shift, scores };
  };

  /**
   * コード列を拍に割り付け、小節に分ける
   * @param {object} an FW.analyze の結果
   * @param {object} parsed FW.parseChordText / FW.parseSheet の結果（blocks を使う）
   * @param {{beatsPerBar?:number, tol?:number, grid?:string, shift?:number, gaps?:number[], gapPen?:number, gapEntry?:number}} opts
   *   gaps：譜面にない演奏（イントロ・間奏など）を音から補ってよい位置（seq の何番目のコードの前か。K なら最後）
   *   shift：譜面が実際の音より何半音低く書かれているか（カポ n なら n）
   *   コード名 '?' は「何のコードでも入る枠」として扱い、音から推定する
   */
  FW.align = function (an, parsed, opts) {
    opts = opts || {};
    const bpb = opts.beatsPerBar || 4, tol = opts.tol == null ? 1.5 : opts.tol;
    const shift = (((opts.shift || 0) % 12) + 12) % 12;
    const chroma = rotate(an.chroma, shift), bass = rotate(an.bass, shift);
    const M = an.beats.length;
    // 並び順どおりのコード列と、それぞれの時間窓
    const seq = [];
    const blocks = parsed.blocks;
    // 時刻つきのブロックと、それに続く時刻なしのブロック（同じ見出しの下の歌詞行など）は、
    // 次の時刻までの時間をまとめて分け合う
    const groups = [];
    blocks.forEach((blk, b) => { if (blk.time != null || !groups.length) groups.push({ time: blk.time, idx: [b] }); else groups[groups.length - 1].idx.push(b); });
    groups.forEach((g, gi) => {
      const t0 = g.time == null ? 0 : g.time;
      const nextT = groups.slice(gi + 1).find(x => x.time != null);
      const t1 = nextT ? nextT.time : an.duration;
      const timed = g.time != null && parsed.hasTimes, spread = timed && parsed.timeSpread !== false;
      const wsum = g.idx.reduce((s, b) => s + blocks[b].chords.reduce((u, c) => u + c.weight, 0), 0);
      let acc = 0;
      for (const b of g.idx) for (const c of blocks[b].chords) {
        const es = t0 + (t1 - t0) * acc / wsum; acc += c.weight;
        const ee = t0 + (t1 - t0) * acc / wsum;
        seq.push({ name: c.name, ref: c.ref, block: b, ws: timed ? t0 - tol : -1e9, we: timed ? t1 + tol : 1e9, es: spread ? es : -1e9, ee: spread ? ee : 1e9 });
      }
    });
    const K = seq.length;
    if (!K || !M) throw new Error('コードまたは拍が見つかりません');
    // 拍ごと・コードごとの一致度
    const vocab = [...new Set(seq.map(s => s.name).filter(n => n !== '?'))];
    if (!vocab.length) throw new Error('読めるコードがありません');
    const tpl = vocab.map(chordTemplates);
    const vs = Array.from({ length: M }, (_, j) => vocab.map((_, v) => tpl[v] ? corr(chroma[j], tpl[v].tr) + 0.5 * corr(bass[j], tpl[v].bs) : 0));
    const bestV = vs.map(r => Math.max(...r));
    const vidx = seq.map(s => (s.name === '?' ? -1 : vocab.indexOf(s.name)));
    // 曲の前後の「休み」：音が小さい拍、またはどのコードとも合わない拍（ドラムだけのフィルなど）
    const sorted = Array.from(an.rms).sort((a, b) => a - b), med = sorted[Math.floor(sorted.length / 2)] || 1;
    const nSc = Array.from(an.rms, (r, j) => {
      const q = r / med, byEnergy = q < 0.08 ? 1.2 : q < 0.2 ? 0.4 : -1;
      return Math.max(byEnergy, bestV[j] < 0.3 ? 0.35 : -1);
    });
    const tmid = j => (an.beats[j] + an.beatEnd[j]) / 2;
    // 状態の並び：曲の前 →（補う枠）→ コード 1 →（補う枠）→ コード 2 … →（補う枠）→ 曲の後
    const gapSet = new Set(opts.gaps || []);
    const gapPen = opts.gapPen == null ? 0.3 : opts.gapPen, gapEntry = opts.gapEntry == null ? 1.0 : opts.gapEntry;
    const wildPen = opts.wildPen == null ? 0.45 : opts.wildPen;
    const states = [{ t: 'pre' }];
    for (let k = 0; k < K; k++) { if (gapSet.has(k)) states.push({ t: 'gap', before: k }); states.push({ t: 'chord', k }); }
    if (gapSet.has(K)) states.push({ t: 'gap', before: K });
    states.push({ t: 'post' });
    const S = states.length;
    const local = new Float64Array(M * S);
    for (let j = 0; j < M; j++) {
      const t = tmid(j);
      for (let s = 0; s < S; s++) {
        const st = states[s];
        if (st.t === 'pre' || st.t === 'post') { local[j * S + s] = nSc[j]; continue; }
        if (st.t === 'gap') { local[j * S + s] = bestV[j] - gapPen; continue; }
        const q = seq[st.k];
        let pen = 0;
        if (t < q.ws) pen += 0.8 * (q.ws - t); else if (t > q.we) pen += 0.8 * (t - q.we);
        const slack = 0.6;
        if (t < q.es - slack) pen += 0.08 * (q.es - slack - t); else if (t > q.ee + slack) pen += 0.08 * (t - q.ee - slack);
        // [?]（何でも入る枠）は 1 拍ごとに少し損をさせ、補う枠より長く伸びないようにする
        local[j * S + s] = (vidx[st.k] < 0 ? bestV[j] - wildPen : vs[j][vidx[st.k]]) - pen;
      }
    }
    const enterCost = (s, cp) => (states[s].t === 'chord' ? cp : states[s].t === 'gap' ? cp + gapEntry : 0);
    const finals = []; for (let s = S - 1; s >= 0; s--) { finals.push(s); if (states[s].t === 'chord') break; }
    function run(phase, pens) {
      const D = new Float64Array(M * S).fill(-Infinity), B = new Uint8Array(M * S);
      D[0] = local[0];
      if (S > 1) D[1] = local[1] - (states[1].t === 'gap' ? gapEntry : 0);
      if (S > 2 && states[1].t === 'gap') D[2] = local[2];
      for (let j = 1; j < M; j++) {
        const pos = ((j - phase) % bpb + bpb) % bpb, cp = pens ? pens[pos] : 0;
        const o = j * S, p = (j - 1) * S;
        for (let s = 0; s < S; s++) {
          let best = D[p + s], from = 0;
          if (s > 0) { const v = D[p + s - 1] - enterCost(s, cp); if (v > best) { best = v; from = 1; } }
          if (s > 1 && states[s - 1].t === 'gap') { const v = D[p + s - 2] - enterCost(s, cp); if (v > best) { best = v; from = 2; } }
          D[o + s] = best + local[o + s]; B[o + s] = from;
        }
      }
      let s = finals[0]; for (const f of finals) if (D[(M - 1) * S + f] > D[(M - 1) * S + s]) s = f;
      const total = D[(M - 1) * S + s];
      const st = new Int32Array(M);
      for (let j = M - 1; j >= 0; j--) { st[j] = s; if (j > 0) s -= B[j * S + s]; }
      return { total, st };
    }
    // 1 回目：位置の制約なしで割り付け、変わり目の位置から小節の頭を推定
    const free = run(0, null);
    const hist = new Float64Array(bpb);
    for (let j = 1; j < M; j++) if (free.st[j] !== free.st[j - 1] && states[free.st[j]].t === 'chord') hist[j % bpb]++;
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
    const stIdx = best.st, phase = best.phase;
    const stOf = j => states[stIdx[j]];

    // 音から推定するコード（補う枠と [?]）：区間ごとに、最も合う候補を選ぶ
    const cand = candidates(vocab), ctpl = cand.map(chordTemplates);
    const candScore = (u, from, to) => { let s = 0; for (let q = from; q < to; q++) if (q >= 0 && q < M && ctpl[u]) s += corr(chroma[q], ctpl[u].tr) + 0.5 * corr(bass[q], ctpl[u].bs); return s; };
    const bestCand = (from, to) => {
      let bv = -Infinity, bn = null;
      for (let u = 0; u < cand.length; u++) { const v = candScore(u, from, to) - (u < vocab.length ? 0 : 0.1 * (to - from)); if (v > bv) { bv = v; bn = cand[u]; } }
      return bn;
    };
    const beatName = new Array(M).fill(null), beatKey = new Array(M).fill(null);
    const resolved = new Map(); // seq の位置 → [?] の推定結果
    for (let j = 0; j < M;) {
      const s0 = stIdx[j]; let e = j; while (e + 1 < M && stIdx[e + 1] === s0) e++;
      const st = states[s0];
      if (st.t === 'chord') {
        let nm = seq[st.k].name;
        if (nm === '?') { nm = bestCand(j, e + 1); resolved.set(st.k, nm); }
        for (let q = j; q <= e; q++) { beatName[q] = nm; beatKey[q] = 'k' + st.k; }
      } else if (st.t === 'gap') {
        // 2 拍（half）または 1 拍ごとに区切って推定し、同じコードはつなげる
        const step = half && bpb === 4 ? 2 : 1;
        for (let q = j; q <= e;) {
          let q2 = q + 1; while (q2 <= e && (((q2 - phase) % step) + step) % step !== 0) q2++;
          const nm = bestCand(q, q2);
          for (let r = q; r < q2; r++) { beatName[r] = nm; beatKey[r] = 'g' + s0 + nm; }
          q = q2;
        }
      }
      j = e + 1;
    }
    // 小節に分ける
    let first = 0; while (first < M && stOf(first).t === 'pre') first++;
    let lastB = M - 1; while (lastB >= 0 && stOf(lastB).t === 'post') lastB--;
    if (first > lastB) throw new Error('割り付けに失敗しました');
    const barStart = first - (((first - phase) % bpb + bpb) % bpb);
    const bars = [];
    for (let b0 = barStart; b0 <= lastB; b0 += bpb) {
      const runs = [];
      let sc = 0, n = 0, mg = 0;
      for (let jj = b0; jj < b0 + bpb; jj++) {
        if (jj < first || jj > lastB) { if (runs.length && runs[runs.length - 1].name === 'N') runs[runs.length - 1].beats++; else runs.push({ name: 'N', beats: 1, k: -1, key: 'N' }); continue; }
        const st = stOf(jj), nm = beatName[jj], key = beatKey[jj];
        const k = st.t === 'chord' ? st.k : -2;
        const est = st.t === 'gap' || (st.t === 'chord' && seq[st.k].name === '?');
        if (st.t === 'chord' && vidx[st.k] >= 0) {
          const v = vs[jj][vidx[st.k]]; sc += v; n++;
          let alt = -Infinity; for (let u = 0; u < vocab.length; u++) if (u !== vidx[st.k] && vs[jj][u] > alt) alt = vs[jj][u];
          mg += v - (alt === -Infinity ? v : alt);
        }
        if (runs.length && runs[runs.length - 1].key === key) runs[runs.length - 1].beats++;
        else runs.push({ name: nm, beats: 1, k, key, est, gap: st.t === 'gap' });
      }
      const t0 = b0 >= 0 && b0 < M ? an.beats[b0] : (b0 < 0 ? an.beats[0] + b0 * 60 / an.bpm : an.beatEnd[M - 1]);
      const lastJ = Math.min(M - 1, b0 + bpb - 1);
      const t1 = lastJ >= 0 ? an.beatEnd[lastJ] : t0 + bpb * 60 / an.bpm;
      bars.push({ start: Math.max(0, t0), end: t1, b0, runs, fit: n ? sc / n : 0, margin: n ? mg / n : 0, block: null });
    }
    // 各ブロック（{comment:m:ss} や譜面の 1 行）がどの小節から始まるか
    const seqStart = new Array(K).fill(-1), seqEnd = new Array(K).fill(-1);
    for (let jj = 0; jj < M; jj++) { const st = stOf(jj); if (st.t === 'chord') { if (seqStart[st.k] < 0) seqStart[st.k] = jj; seqEnd[st.k] = jj; } }
    const blockBar = new Map();
    for (let b = 0; b < blocks.length; b++) {
      const kFirst = seq.findIndex(s => s.block === b);
      const jFirst = kFirst >= 0 ? seqStart[kFirst] : -1;
      if (jFirst < 0) continue;
      const bi = Math.floor((jFirst - barStart) / bpb);
      if (!blockBar.has(bi)) blockBar.set(bi, b);
    }
    for (const [bi, b] of blockBar) if (bars[bi]) bars[bi].block = b;
    // 最後のコードの残響だけが次の小節にはみ出した場合は、その小節を出さない
    while (bars.length > 1) {
      const lb = bars[bars.length - 1], pb = bars[bars.length - 2];
      const chordRuns = lb.runs.filter(r => r.k !== -1);
      const prevLast = pb.runs[pb.runs.length - 1];
      if (chordRuns.length === 1 && lb.runs[0].key === prevLast.key && lb.runs.length > 1 && lb.block === null) bars.pop();
      else break;
    }
    // 要確認：はっきり別のコードが合う（候補が出る）小節か、どのコードともほとんど合わない小節
    // （CM7 と Em のように構成音が重なるコードは僅差になりやすいので、僅差は印を付けない）
    bars.forEach(b => {
      let off = 0;
      b.suggest = b.runs.map(r => {
        const from = b.b0 + off; off += r.beats;
        if (r.k < 0 || r.est) return null;
        let bv = -Infinity, bn = null, cur = 0;
        for (let u = 0; u < cand.length; u++) {
          if (!ctpl[u]) continue;
          const s = candScore(u, from, from + r.beats);
          if (cand[u] === r.name) cur = s;
          if (s > bv) { bv = s; bn = cand[u]; }
        }
        return bn !== r.name && bv - cur > 0.35 * r.beats ? { from: r.name, to: bn } : null;
      }).filter(Boolean);
      b.weak = b.runs.some(r => r.k >= 0 && !r.est) && (b.fit < 0.3 || b.suggest.length > 0);
      b.est = b.runs.some(r => r.est);
    });
    // 補った区間（譜面にない演奏）
    const gapsOut = [];
    for (let jj = 0; jj < M;) {
      const s0 = stIdx[jj]; let e = jj; while (e + 1 < M && stIdx[e + 1] === s0) e++;
      if (states[s0].t === 'gap') gapsOut.push({ before: states[s0].before, start: jj, end: e });
      jj = e + 1;
    }
    // 表示する BPM は、実際に追った拍の間隔（中央値）から求める
    const iv = []; for (let q = 1; q < M; q++) iv.push(an.beats[q] - an.beats[q - 1]);
    iv.sort((a, b) => a - b);
    const bpmShown = iv.length ? 60 / iv[Math.floor(iv.length / 2)] : an.bpm;
    return { bars, phase, bpb, bpm: bpmShown, hist: Array.from(hist), K, M, score: best.total, seq, seqStart, seqEnd, resolved, gaps: gapsOut, barStart, shift };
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

  /** 出力用の 1 小節：コードだけを書く（休みの「-」は書かない）。拍数が不ぞろいのときだけ「/」で拍を示す */
  function renderRuns(runs) {
    const rs = runs.filter(r => r.name !== 'N');
    if (!rs.length) return 'N.C.';
    if (rs.length === 1) return '[' + rs[0].name + ']';
    const even = rs.every(r => r.beats === rs[0].beats);
    return rs.map(r => '[' + r.name + ']' + (even ? '' : ' /'.repeat(r.beats - 1))).join(' ');
  }
  FW.renderBarClean = bar => renderRuns(bar.runs);

  /**
   * 行の組み方：1 行 per 小節。同じ進行（per 小節ぶん）が曲中で繰り返される位置では行を改め、
   * 繰り返しの頭がいつも行の頭にそろうようにする。
   * @returns {{start:number, idx:number[], cells:string[]}[]}
   */
  FW.layout = function (res, per, clean) {
    per = per || 4;
    const cells = res.bars.map(b => (clean ? renderRuns(b.runs) : renderBar(b, res.bpb))), n = cells.length;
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
   * コードだけの譜面（小節表）を ChordWiki 形式で出力する。
   * 譜面として必要なものだけを書く（BPM・要確認の一覧などの診断は書かない。アプリの画面で示す）
   * @param {object} res FW.align の結果
   * @param {object} parsed FW.parseChordText の結果
   * @param {{perLine?:number, linesPerPara?:number, headings?:'none'|'bar'|'time'}} opts
   *   headings：段落（既定 2 行＝8 小節）ごとの見出し。none=なし（既定）、bar=小節番号、time=時刻と小節番号
   */
  FW.toChordWiki = function (res, parsed, opts) {
    opts = opts || {};
    const per = opts.perLine || 4, headings = opts.headings || 'none';
    const out = [];
    if (parsed.title) out.push('{title:' + parsed.title + '}');
    if (parsed.subtitle) out.push('{subtitle:' + parsed.subtitle + '}');
    if (parsed.key) out.push('{key:' + parsed.key + '}');
    const linesPerPara = opts.linesPerPara || 2;
    FW.layout(res, per, true).forEach((ln, li) => {
      if (li % linesPerPara === 0) {
        out.push('');
        if (headings === 'time') out.push('{comment:' + mmss(res.bars[ln.start].start) + '（' + (ln.start + 1) + '小節目）}');
        else if (headings === 'bar') out.push('{comment:' + (ln.start + 1) + '小節目}');
      }
      out.push('| ' + ln.cells.join(' | ') + ' |');
    });
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  };

  /** 画面に示す診断：要確認の小節（候補つき）と、音から補った小節の数 */
  FW.diagnostics = function (res) {
    const weak = [];
    res.bars.forEach((b, i) => { if (b.weak) weak.push({ bar: i + 1, start: b.start, suggest: (b.suggest || []).map(x => x.from + '→' + x.to) }); });
    return { weak, estimated: res.bars.filter(b => b.runs.some(r => r.gap)).length, bpm: res.bpm, bars: res.bars.length, shift: res.shift || 0 };
  };

  /**
   * 歌詞つきの譜面と、音源で譜割りした結果を、出力の順に並べた「ブロック」にする
   * （ChordWiki の出力と、アプリの確認画面の両方で使う）
   *  - lyric：歌詞行。bars はその行が受け持つ小節（各小節は 1 回だけどこかの行に属する）
   *  - chords：コードだけの行（イントロ等）。bars は小節
   *  - gap：譜面にない演奏を音から推定した小節（イントロ・間奏・アウトロ・スクショの範囲外）
   *  - section / blank / other：見出し・空行・その他
   */
  FW.sheetBlocks = function (res, sheet) {
    const bpb = res.bpb;
    const barOfBeat = j => Math.floor((j - res.barStart) / bpb);
    const beatTime = j => { const b = res.bars[barOfBeat(j)]; return b ? b.start + (j - b.b0) * (b.end - b.start) / bpb : 0; };
    const notes = [];
    // 譜面の各行が受け持つ拍の範囲
    const lineSpan = new Map();
    const order = sheet.lines.map((ln, i) => i).filter(i => sheet.lines[i].block != null);
    for (const li of order) {
      const k0 = res.seq.findIndex(q => q.ref && q.ref.line === li);
      if (k0 < 0) continue;
      const k1 = k0 + sheet.blocks[sheet.lines[li].block].chords.length - 1;
      if (res.seqStart[k0] >= 0) lineSpan.set(li, { s: res.seqStart[k0], e: res.seqEnd[k1], k0, k1 });
    }
    // 小節を、その拍の多くを受け持つ行に割り当てる
    const barLine = res.bars.map(b => {
      const cnt = new Map();
      for (let j = b.b0; j < b.b0 + bpb; j++) for (const [li, sp] of lineSpan) if (j >= sp.s && j <= sp.e) cnt.set(li, (cnt.get(li) || 0) + 1);
      let bestL = null, bc = 0; for (const [li, c] of cnt) if (c > bc || (c === bc && li < bestL)) { bestL = li; bc = c; }
      return bestL;
    });
    // 補った区間（譜面にない演奏）：どの行にも属さない小節
    const gapBefore = new Map();
    for (const g of res.gaps) {
      const bs = []; res.bars.forEach((b, bi) => { if (barLine[bi] === null && b.b0 + bpb - 1 >= g.start && b.b0 <= g.end && b.runs.some(r => r.gap)) bs.push(bi); });
      if (bs.length) gapBefore.set(g.before, (gapBefore.get(g.before) || []).concat(bs));
    }
    const blocks = [];
    const emitGap = (k, where) => {
      const bs = gapBefore.get(k); if (!bs) return;
      gapBefore.delete(k);
      // 後ろに残る譜面の行がほとんどない長い区間は、スクショに写っていない部分とみなす
      const laterLines = new Set(barLine.slice(bs[bs.length - 1] + 1).filter(x => x !== null)).size;
      const label = where === 'start' ? 'イントロ（譜面になし・音源から推定）'
        : (laterLines <= 1 && bs.length >= 8) ? '譜面にない部分（スクショの範囲外かもしれません・音源から推定）'
        : where === 'end' ? 'アウトロ（譜面になし・音源から推定）' : '間奏（譜面になし・音源から推定）';
      blocks.push({ kind: 'gap', label, bars: bs });
    };
    emitGap(0, 'start');
    sheet.lines.forEach((ln, li) => {
      const sp = lineSpan.get(li);
      // 補った区間は、次の行の前（見出しがあれば見出しの前）に出す
      const nxLine = order.find(i => i >= li && lineSpan.has(i));
      const nxk = nxLine != null ? lineSpan.get(nxLine).k0 : -1;
      if (nxk > 0 && (ln.kind === 'section' || ln.kind === 'blank' || sp)) emitGap(nxk, 'mid');
      if (ln.kind === 'blank') { blocks.push({ kind: 'blank' }); return; }
      if (ln.kind === 'other') { blocks.push({ kind: 'other', raw: ln.raw }); return; }
      if (ln.kind === 'section') {
        const nx = order.find(i => i > li && lineSpan.has(i));
        const t = nx != null ? lineSpan.get(nx) : null;
        const bi = t ? Math.max(0, barOfBeat(t.s)) : -1;
        blocks.push({ kind: 'section', label: ln.label, bar: t && res.bars[bi] ? bi : null });
        return;
      }
      const myBars = []; barLine.forEach((l, bi) => { if (l === li) myBars.push(bi); });
      if (ln.kind === 'chords') { blocks.push({ kind: 'chords', bars: myBars, text: ln.segs.map(s => '[' + (s.chord || s.raw) + ']').join(' ') }); return; }
      // 歌詞行：歌詞の中のコードは譜面のまま（[?] だけ推定に置き換え）
      const segs = []; let kk = sp ? sp.k0 : -1;
      ln.segs.forEach(s => {
        let nm = s.chord || s.raw;
        if (s.chord && kk >= 0) {
          if (s.chord === '?' && res.resolved.has(kk)) { nm = res.resolved.get(kk); notes.push(nm + '（' + mmss(beatTime(res.seqStart[kk])) + '）'); }
          kk++;
        }
        segs.push({ chord: nm, text: s.text });
      });
      const guideBars = sp ? (myBars.length ? myBars : [Math.max(0, barOfBeat(sp.s))]) : [];
      blocks.push({ kind: 'lyric', li, lead: ln.lead, segs, bars: myBars, guideBars, start: sp ? beatTime(sp.s) : null, text: ln.lead + segs.map(x => '[' + x.chord + ']' + x.text).join('') });
    });
    emitGap(res.K, 'end');
    for (const k of [...gapBefore.keys()]) emitGap(k, 'mid');
    return { blocks, notes };
  };

  /**
   * 歌詞つきの譜面を、音源で譜割りした結果と合わせて出力する。
   * ChordWiki に貼ってそのまま使える譜面だけを書く（時刻・小節番号・BPM・要確認の一覧は書かない）
   *  - 歌詞行：譜面のまま（[?] は音から推定したコードに置き換える）。bars='inline' なら小節の頭に「|」を入れる
   *  - コードだけの行（イントロなど）：続く行をまとめ、音源から割った小節で書く（×2 は展開）
   *  - 譜面にない演奏（イントロ・間奏・アウトロ）：短い見出しと小節で差し込む
   * @param {object} res FW.align の結果
   * @param {object} sheet FW.parseSheet の結果
   * @param {{perLine?:number, bars?:'none'|'inline'}} opts
   */
  FW.toChordWikiSheet = function (res, sheet, opts) {
    opts = opts || {};
    const per = opts.perLine || 4, bpb = res.bpb, inline = opts.bars === 'inline';
    const out = [], m = sheet.meta;
    if (m.title) out.push('{title:' + m.title + '}');
    if (m.subtitle) out.push('{subtitle:' + m.subtitle + '}');
    if (m.key) out.push('{key:' + m.key + '}');
    if (m.capo) out.push('{comment:Capo ' + m.capo + '}');
    else if (res.shift) out.push('{comment:' + (res.shift <= 7 ? 'Capo ' + res.shift : '半音' + (12 - res.shift) + '下げ') + '}');
    // 拍 → その拍のコード
    const beat = new Map();
    res.bars.forEach(b => { let j = b.b0; b.runs.forEach(r => { for (let i = 0; i < r.beats; i++, j++) beat.set(j, r); }); });
    // 条件に合う拍だけで小節を作る（1 小節が 2 つの行にまたがるときは、それぞれの行の分だけを書く）
    const barsOf = pred => {
      const cells = [];
      res.bars.forEach(b => {
        const runs = [];
        for (let j = b.b0; j < b.b0 + bpb; j++) {
          const r = beat.get(j);
          if (!r || r.name === 'N' || !pred(r, j)) continue;
          const last = runs[runs.length - 1];
          if (last && last.key === r.key) last.beats++; else runs.push({ name: r.name, beats: 1, key: r.key });
        }
        if (runs.length) cells.push(renderRuns(runs));
      });
      return cells;
    };
    const rows = cells => { const o = []; for (let i = 0; i < cells.length; i += per) o.push('| ' + cells.slice(i, i + per).join(' | ') + ' |'); return o; };
    const blank = () => { if (out.length && out[out.length - 1] !== '') out.push(''); };
    const lineK0 = new Map();
    res.seq.forEach((q, k) => { if (q.ref && !lineK0.has(q.ref.line)) lineK0.set(q.ref.line, k); });
    const gapsBy = new Map();
    for (const g of res.gaps) { if (!gapsBy.has(g.before)) gapsBy.set(g.before, []); gapsBy.get(g.before).push(g); }
    // コードだけの行は、続くものをまとめて小節で書く
    let group = null, after = 'start'; // after：直前に書いたもの（bars=小節、text=歌詞、section=見出し）
    const flush = () => {
      if (!group) return;
      const g = group; group = null;
      const cells = barsOf(r => r.k >= 0 && res.seq[r.k].ref && g.has(res.seq[r.k].ref.line));
      if (after === 'text') blank();
      if (cells.length) out.push(...rows(cells));
      else g.forEach(li => out.push(sheet.lines[li].segs.map(x => '[' + (x.chord || x.raw) + ']').join(' ')));
      after = 'bars';
    };
    const emitGaps = k => {
      const gs = gapsBy.get(k); if (!gs) return;
      gapsBy.delete(k); flush();
      for (const g of gs) {
        const cells = barsOf((r, j) => r.gap && j >= g.start && j <= g.end);
        if (!cells.length) continue;
        const linesAfter = [...lineK0.values()].filter(v => v >= g.before).length;
        let label = '';
        if (cells.length >= 8 && linesAfter <= 1) label = 'ここから先はスクショにない部分（コードは音源からの推定）';
        else if (cells.length > 2) label = g.before === 0 ? 'イントロ' : g.before >= res.K ? 'アウトロ' : '間奏';
        if (label) { blank(); out.push('{comment:' + label + '}'); }
        else if (after === 'text') blank();
        out.push(...rows(cells));
        after = 'bars';
      }
    };
    // 各行から見て「次に来るコードのある行」の k0（その行自身にコードがあれば、その行の k0）
    const nextK0 = new Array(sheet.lines.length).fill(null);
    for (let i = sheet.lines.length - 1, nk = null; i >= 0; i--) { if (lineK0.has(i)) nk = lineK0.get(i); nextK0[i] = nk; }
    out.push('');
    let pendingBlank = false;
    sheet.lines.forEach((ln, li) => {
      const k0 = lineK0.get(li);
      // 補った区間は、次の行の前（見出しがあれば見出しの前）に出す。FW.sheetBlocks と同じ並びにする
      // （見出し行・空行は k0 を持たないので、次に来るコードのある行を先読みする）
      if (nextK0[li] != null && (ln.kind === 'section' || ln.kind === 'blank' || k0 != null)) emitGaps(nextK0[li]);
      if (ln.kind === 'blank') { pendingBlank = true; return; }
      if (ln.kind === 'chords' && k0 != null) { if (!group) group = new Set(); group.add(li); pendingBlank = false; return; }
      flush();
      if (pendingBlank || after === 'bars') blank();
      pendingBlank = false;
      if (ln.kind === 'other') { out.push(ln.raw); after = 'text'; return; }
      if (ln.kind === 'section') { blank(); out.push('{comment:' + ln.label + '}'); after = 'section'; return; }
      after = 'text';
      if (ln.kind === 'chords') { out.push(ln.segs.map(x => '[' + (x.chord || x.raw) + ']').join(' ')); return; }
      // 歌詞行
      let txt = ln.lead, kk = k0 == null ? -1 : k0;
      ln.segs.forEach(x => {
        let nm = x.chord || x.raw, bar = false;
        if (x.chord && kk >= 0) {
          if (x.chord === '?' && res.resolved.has(kk)) nm = res.resolved.get(kk);
          bar = inline && res.seqStart[kk] >= 0 && (((res.seqStart[kk] - res.barStart) % bpb) + bpb) % bpb === 0;
          kk++;
        }
        txt += (bar ? '|' : '') + '[' + nm + ']' + x.text;
      });
      out.push(txt);
    });
    flush();
    emitGaps(res.K);
    for (const k of [...gapsBy.keys()]) emitGaps(k);
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FW;
  G.Fuwari = FW;
})(typeof globalThis !== 'undefined' ? globalThis : this);
