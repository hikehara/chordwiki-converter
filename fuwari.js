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

  FW.chordTemplates = chordTemplates;

  // ---------------------------------------------------------------- テキストの解析
  // 作詞・作曲・年の行（{comment:作詞：A　作曲：B（2010年）}）。見出しではなく、曲の情報として扱う
  const isCredit = v => /^\s*(作詞|作曲)/.test(norm(v)) || /^\s*[（(]?\s*(19|20)\d{2}\s*年\s*[)）]?\s*$/.test(norm(v));
  // 譜割りの記号（[|] [||] 小節線、[---] [>--] 8 分音符の並び、[←] 食い、[(2/4)] 拍子）
  const RE_RHYTHM = /\[(\|\|?|[\-－>]+|←|\(\d+\/\d+\))\]/;
  /** コード付きテキスト（ChordWiki 形式）→ メタ情報と、時刻つきのコード列 */
  FW.parseChordText = function (text) {
    const out = { title: '', subtitle: '', key: '', credit: '', bpmHint: null, blocks: [], hasTimes: false };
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
          } else if (isCredit(v)) { if (!out.credit) out.credit = v; }
          else {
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
    const meta = { title: '', subtitle: '', key: '', credit: '', capo: null, bpmHint: null };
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
        else if (k === 'key') { if (!meta.key && !lines.some(l => l.kind === 'lyric' || l.kind === 'chords')) meta.key = v; else lines.push({ kind: 'other', raw: line }); } // 曲の途中の転調は、その場所に残す
        else if (k === 'comment' || k === 'c') {
          const cp = /capo\s*[:：]?\s*(\d+)|カポ\s*[:：]?\s*(\d+)/i.exec(norm(v));
          const bp = /BPM\s*[=＝:：約≒~〜]*\s*(\d+(?:\.\d+)?)/i.exec(norm(v));
          if (cp) meta.capo = +(cp[1] || cp[2]);
          else if (bp) { if (meta.bpmHint === null) meta.bpmHint = +bp[1]; }
          else if (isCredit(v)) { if (!meta.credit) meta.credit = v; }
          else {
            // 時刻（{comment:0:09}）は、続く行を置く位置の目安にする（出力には書かない）
            const tm = /^(\d{1,2}):(\d{2})(?:\.(\d+))?$/.exec(v);
            if (tm) pt = (+tm[1]) * 60 + (+tm[2]) + (tm[3] ? +('0.' + tm[3]) : 0);
            else if (!/^\d{1,2}:\d{2}/.test(v)) lines.push({ kind: 'section', label: v, raw: line });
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
      // 手で書いた譜割りの行（歌詞の中の [|]・[---]・[←]、または |[C]----　---- | の形）は、そのまま出力する（fixed）。
      // コードは読んで、音源と合わせる並びに入れる（前後の行を正しい位置に置くため）
      // |[C]----　---- | の形の行：コードと小節線のほかは、「-」（8 分音符）・〇（白玉）・空白だけで、「--」か〇が入っている
      // （弱起で、行が小節の途中から始まるときは、小節線が先頭にない：[C]-- |[F]----　---- |）
      const bare = line.replace(/\[[^\]]*\]/g, '');
      const fixed = RE_RHYTHM.test(line) || (/[|｜]/.test(line) && /^[|｜\s　\-－〇○]*$/.test(bare) && (/[\-－]{2,}/.test(bare) || /[〇○]/.test(bare)));
      if (!real.length) { lines.push({ kind: 'lyric', lead: line, segs: [], fixed, raw: line }); continue; }
      const textAll = lead + segs.map(s => s.text).join('');
      const rp = /[(（]?\s*[x×X✕]\s*(\d)\s*[)）]?\s*$/.exec(norm(textAll).trim());
      const chordOnly = !norm(textAll).replace(/[(（]?\s*[x×X✕]\s*\d\s*[)）]?\s*$/, '').replace(/[\s|｜\/%\-]/g, '');
      lines.push({ kind: chordOnly ? 'chords' : 'lyric', lead, segs, rep: chordOnly && rp ? +rp[1] : 1, time: pt, barRow: chordOnly && /[|｜]/.test(line), fixed, raw: line });
      pt = null;
    }
    // 歌詞の上に添えた小節の行（このツールの出力。FW.toChordWikiSheet の bars='row'）は、すぐ下の歌詞行と同じコードを
    // もう一度書いたものなので、読み直すときは外す（外さないと、コードが 2 回ずつあることになる）。
    // 見分け方：小節線のあるコードだけの行が、空行をはさまずに歌詞行のすぐ上にあり、コードの並びが歌詞行と同じ
    // （同じコードが続くところは 1 つに数える。小節の行は、小節をまたいで続くコードを小節ごとに書くため）
    const chordRun = (ls) => { const o = []; for (const l of ls) for (const g of l.segs) if (g.chord && o[o.length - 1] !== g.chord) o.push(g.chord); return o; };
    for (let i = lines.length - 1; i > 0; i--) {
      const ln = lines[i];
      if (ln.kind !== 'lyric' || !ln.segs.some(g => g.chord)) continue;
      let j = i; while (j > 0 && lines[j - 1].kind === 'chords' && lines[j - 1].barRow && lines[j - 1].rep === 1 && !lines[j - 1].fixed) j--;
      if (j === i) continue;
      const rowSeq = chordRun(lines.slice(j, i)), own = chordRun([ln]);
      if (rowSeq.length === own.length && rowSeq.every((c, x) => c === own[x])) { lines.splice(j, i - j); i = j; }
    }
    // 割り付け用：歌詞行・コード行を 1 ブロックずつ。補う枠を置ける位置（段落の頭・最初・最後）
    const blocks = [], gaps = [];
    let k = 0, paraStart = true, hasTimes = false, prevFixed = false, lastFixed = false;
    lines.forEach((ln, li) => {
      if (ln.kind === 'blank' || ln.kind === 'section') { paraStart = true; return; }
      if (ln.kind !== 'lyric' && ln.kind !== 'chords') return;
      const chords = [];
      for (let r = 0; r < (ln.rep || 1); r++) ln.segs.forEach((s, si) => { if (s.chord) chords.push({ name: s.chord, weight: Math.max(1, [...s.text].length), ref: { line: li, seg: si, rep: r } }); });
      if (!chords.length) return;
      // 補う枠を置ける位置：段落の頭と、コードだけの行（間奏など）の前後
      // 手で書いた譜割りの行（fixed）は小節をすべて書いてあるはずなので、その前後には置かない
      if ((k === 0 || paraStart || ln.kind === 'chords') && !ln.fixed && !prevFixed) gaps.push(k);
      prevFixed = lastFixed = !!ln.fixed;
      paraStart = ln.kind === 'chords'; // コードだけの行（イントロ等）の後ろも区切り
      ln.block = blocks.length;
      blocks.push({ time: ln.time == null ? null : ln.time, chords });
      if (ln.time != null) hasTimes = true;
      k += chords.length;
    });
    if (!lastFixed) gaps.push(k);
    // timeSpread:false＝時刻は「この時刻から次の時刻までの間に置く」目安にだけ使う。譜面にない間奏などが間に入るので、
    // コードが時間の中に均等に並ぶとは見なさない
    return { meta, lines, blocks, gaps: [...new Set(gaps)], hasTimes, timeSpread: false, bpmHint: meta.bpmHint, title: meta.title, subtitle: meta.subtitle, key: meta.key };
  };

  // ---------------------------------------------------------------- 音源のファイルに書いてある曲の情報
  /**
   * 音源のファイル（m4a・mp3）に入っている曲の情報を読む：曲名・アーティスト・作曲・アルバム・年。
   * 購入した曲には、たいてい入っている。作曲の欄は「ソングライター」で、作詞と作曲の区別はない。年は発売年
   * @param {ArrayBuffer|Uint8Array} buf ファイルの中身
   * @returns {{title:string, artist:string, composer:string, lyricist:string, album:string, year:string}}
   */
  FW.readTags = function (buf) {
    const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf), n = u.length;
    const out = { title: '', artist: '', composer: '', lyricist: '', album: '', year: '' };
    const dec = (bytes, enc) => { try { return new TextDecoder(enc).decode(bytes); } catch (e) { return ''; } };
    const u32 = o => ((u[o] << 24) | (u[o + 1] << 16) | (u[o + 2] << 8) | u[o + 3]) >>> 0;
    const tag = o => String.fromCharCode(u[o], u[o + 1], u[o + 2], u[o + 3]);
    const yearOf = t => (/(19|20)\d{2}/.exec(t) || [''])[0];
    const set = (k, v) => { v = String(v || '').replace(/\u0000+$/g, '').trim(); if (v && !out[k]) out[k] = k === 'year' ? yearOf(v) : v; };
    try {
      if (n > 10 && u[0] === 0x49 && u[1] === 0x44 && u[2] === 0x33) {
        // mp3：ID3v2
        const ver = u[3], size = ((u[6] & 127) << 21) | ((u[7] & 127) << 14) | ((u[8] & 127) << 7) | (u[9] & 127), end = Math.min(n, 10 + size);
        const text = (o, len) => {
          const enc = u[o], b = u.subarray(o + 1, o + len);
          if (enc === 1) return dec(b, b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : 'utf-16le').replace(/^﻿/, '');
          return dec(b, enc === 2 ? 'utf-16be' : enc === 3 ? 'utf-8' : 'windows-1252');
        };
        const MAP = { TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TCOM: 'composer', TCM: 'composer', TEXT: 'lyricist', TXT: 'lyricist', TALB: 'album', TAL: 'album', TDRC: 'year', TYER: 'year', TYE: 'year', TDRL: 'year', TDOR: 'year', TORY: 'year' };
        for (let o = 10; o + 6 < end;) {
          let id, len, head;
          if (ver === 2) { id = String.fromCharCode(u[o], u[o + 1], u[o + 2]); len = (u[o + 3] << 16) | (u[o + 4] << 8) | u[o + 5]; head = 6; }
          else { id = tag(o); len = ver === 4 ? ((u[o + 4] & 127) << 21) | ((u[o + 5] & 127) << 14) | ((u[o + 6] & 127) << 7) | (u[o + 7] & 127) : u32(o + 4); head = 10; }
          if (!/^[A-Z0-9]{3,4}$/.test(id) || len <= 0 || o + head + len > end) break;
          if (MAP[id]) set(MAP[id], text(o + head, len).split('\u0000')[0]);
          o += head + len;
        }
        return out;
      }
      // m4a：箱（atom）をたどる。moov → udta → meta → ilst の中に、項目ごとの箱がある
      const MAP = { '©nam': 'title', '©ART': 'artist', '©wrt': 'composer', '©alb': 'album', '©day': 'year' };
      const walk = (from, to, depth) => {
        for (let o = from; o + 8 <= to;) {
          let size = u32(o); const type = tag(o + 4); let head = 8;
          if (size === 1) { if (u32(o + 8)) return; size = u32(o + 12); head = 16; } else if (size === 0) size = to - o;
          if (size < head || o + size > to) return;
          if (depth === 3 && MAP[type]) {
            // 中の data の箱：種類（1＝UTF-8）・地域のあとに中身
            for (let d = o + head; d + 16 <= o + size;) { const ds = u32(d); if (ds < 16) break; if (tag(d + 4) === 'data') { set(MAP[type], dec(u.subarray(d + 16, d + ds), 'utf-8')); break; } d += ds; }
          } else if ((depth === 0 && type === 'moov') || (depth === 1 && type === 'udta')) walk(o + head, o + size, depth + 1);
          else if (depth === 2 && type === 'meta') walk(o + head + 4, o + size, 3); // meta は、先頭に版の 4 バイトがある
          else if (depth === 3 && type === 'ilst') walk(o + head, o + size, 3);
          o += size;
        }
      };
      walk(0, n, 0);
    } catch (e) { /* 読めなければ、空のまま返す */ }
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

  FW.downsample = downsample;

  // ---------------------------------------------------------------- 拍を追う
  /**
   * 拍の位置を決める：前後 5 秒ぶんの立ち上がりに、拍の間隔の「くし」を当てていちばん合う位置を 1.5 秒ごとに求め、
   * 隣どうしがなめらかにつながる並びを選ぶ（テンポは少しずつしか変わらない、と見る）。
   * 前の拍から次の拍を 1 つずつ探す方法では、演奏が止まるところ（ブレイク）や裏拍の強いところで拍を 1 つ余分に数えたり
   * 落としたりして、そこから先の小節がすべてずれる。長い区間で合わせれば、そこをまたいでも数え違えない
   * @param {Float64Array} env 立ち上がりの強さ（フレームごと）
   * @param {number} fr env のフレームレート
   * @param {number} P0 拍の間隔の見込み（フレーム数）
   * @returns {{theta:Float64Array, centers:Float64Array, per:Float64Array}} theta[i]：窓 i の中心（centers[i] フレーム）での拍番号（小数）。
   *   拍は、拍番号が整数になる時刻にある。per[i]：その窓での拍の間隔（フレーム数）
   */
  function trackGrid(env, fr, P0) {
    const n = env.length, hopW = 1.5 * fr, W = 5 * fr, NB = 32, DN = 15, DS = 0.004, NM = 2 * DN + 1;
    const dl = new Float64Array(NM), per = new Float64Array(NM);
    for (let m = 0; m < NM; m++) { dl[m] = (m - DN) * DS; per[m] = P0 * Math.exp(dl[m]); }
    const E = t => { if (t < 0 || t >= n - 1) return 0; const i = Math.floor(t), f = t - i; return env[i] * (1 - f) + env[i + 1] * f; };
    const nw = Math.max(1, Math.ceil(n / hopW)), S = NM * NB, muP = 3000, muF = 40;
    const back = [];
    let prevD = null;
    for (let i = 0; i < nw; i++) {
      const c = i * hopW, C = new Float64Array(S);
      for (let m = 0; m < NM; m++) {
        const p = per[m], kmax = Math.ceil(W / p) + 1;
        for (let f = 0; f < NB; f++) {
          let s = 0, ws = 0;
          for (let k = -kmax; k <= kmax; k++) {
            const off = (f / NB + k) * p; if (off > W || off < -W) continue;
            const w = 0.5 + 0.5 * Math.cos(Math.PI * off / W);
            s += w * E(c + off); ws += w;
          }
          C[m * NB + f] = ws ? s / ws : 0;
        }
      }
      const D = new Float64Array(S), B = new Int32Array(S).fill(-1);
      if (!prevD) { for (let s = 0; s < S; s++) { const d = dl[(s / NB) | 0]; D[s] = C[s] - 0.05 * muP * d * d; } }
      else {
        for (let m = 0; m < NM; m++) for (let f = 0; f < NB; f++) {
          let best = -Infinity, bi = -1;
          for (let m2 = Math.max(0, m - 2); m2 <= Math.min(NM - 1, m + 2); m2++) {
            const adv = hopW / Math.sqrt(per[m] * per[m2]), dp = dl[m] - dl[m2];
            for (let f2 = 0; f2 < NB; f2++) {
              let pred = f2 / NB - adv; pred -= Math.floor(pred); // 前の窓の位相から見た、この窓での位相の見込み
              let d = f / NB - pred; d -= Math.round(d);
              if (d > 0.2 || d < -0.2) continue;
              const v = prevD[m2 * NB + f2] - muF * d * d - muP * dp * dp;
              if (v > best) { best = v; bi = m2 * NB + f2; }
            }
          }
          D[m * NB + f] = best + C[m * NB + f]; B[m * NB + f] = bi;
        }
      }
      back.push(B); prevD = D;
    }
    let s = 0; for (let q = 1; q < S; q++) if (prevD[q] > prevD[s]) s = q;
    const path = new Int32Array(nw);
    for (let i = nw - 1; i >= 0; i--) { path[i] = s; if (i > 0) s = back[i][s]; }
    const theta = new Float64Array(nw), centers = new Float64Array(nw), pw = new Float64Array(nw);
    for (let i = 0; i < nw; i++) {
      const frac = -(path[i] % NB) / NB; // 中心から f/NB 拍あとに拍がある → 中心での拍番号は（整数 − f/NB）
      centers[i] = i * hopW; pw[i] = per[(path[i] / NB) | 0];
      theta[i] = i === 0 ? frac : frac + Math.round(theta[i - 1] + hopW / Math.sqrt(pw[i] * pw[i - 1]) - frac);
    }
    return { theta, centers, per: pw };
  }
  /** 拍番号 b（小数でもよい）の時刻（フレーム） */
  function gridTime(g, b) {
    const th = g.theta, c = g.centers, n = th.length;
    if (n === 1 || b <= th[0]) return c[0] + (b - th[0]) * g.per[0];
    if (b >= th[n - 1]) return c[n - 1] + (b - th[n - 1]) * g.per[n - 1];
    let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (th[m] <= b) lo = m; else hi = m; }
    return c[lo] + (c[hi] - c[lo]) * (b - th[lo]) / (th[hi] - th[lo]);
  }
  /** 拍の位置での立ち上がりの強さ（全体の平均に対する比）。拍が音の鳴る位置にそろっているほど大きい */
  function beatStrength(g, env) {
    let s = 0, n = 0;
    for (let b = Math.ceil(g.theta[0] - 1e-9); ; b++) {
      const f = gridTime(g, b); if (f > env.length - 2 || n > 1e5) break; if (f < 1) continue;
      const i = Math.round(f); s += Math.max(env[i - 1], env[i], env[i + 1]); n++;
    }
    return n ? s / n / (meanOf(env) || 1) : 0;
  }
  const meanOf = a => { let s = 0; for (const v of a) s += v; return a.length ? s / a.length : 0; };
  /**
   * 拍を半分の速さで取っていないか（本当の拍は、その倍）を、ドラムの鳴り方から見分ける。
   * キック（低音）とスネア（胴・高音）は、ふつう 1 拍ごとに交代する。交代が「拍と、拍の間」で起きていて（拍の間にキック・拍にスネア、またはその逆）、
   * 拍どうしでは交代していないなら、拍の間も 1 拍である
   * @param {object} g trackGrid の結果
   * @param {Float64Array[]} bands 低音・胴・高音の立ち上がり（平均が 1）
   */
  function drumsSayDouble(g, bands, bpm) {
    if (bpm * 2 > 190) return false;
    const at = (e, t) => { const f = Math.round(t); let m = 0; for (let q = f - 1; q <= f + 1; q++) if (q >= 0 && q < e.length && e[q] > m) m = e[q]; return m; };
    const b0 = Math.ceil(g.theta[0]), b1 = Math.floor(g.theta[g.theta.length - 1]) - 1;
    if (b1 - b0 < 64) return false;
    const beat = bands.map(() => []), mid = bands.map(() => []);
    for (let b = b0; b <= b1; b++) { const tb = gridTime(g, b), tm = gridTime(g, b + 0.5); bands.forEach((e, k) => { beat[k].push(at(e, tb)); mid[k].push(at(e, tm)); }); }
    // 拍どうしの交代：64 拍ごとに |偶数番目 − 奇数番目| / 全体 を求めて平均する
    const alt = a => { const o = []; for (let i = 0; i + 64 <= a.length; i += 32) { let e = 0, d = 0; for (let q = 0; q < 64; q++) { if (q & 1) d += a[i + q]; else e += a[i + q]; } if (e + d > 0) o.push(Math.abs(e - d) / (e + d)); } return meanOf(o); };
    if (Math.max(...beat.map(alt)) >= 0.08) return false;
    const r = k => meanOf(mid[k]) / (meanOf(beat[k]) || 1), rL = r(0), rB = r(1), rH = r(2);
    return (rL >= 1.08 && (rB <= 0.9 || rH <= 0.9)) || (rL <= 0.92 && (rB >= 1.1 || rH >= 1.1));
  }


  const tick = () => new Promise(r => setTimeout(r, 0));

  // ---------------------------------------------------------------- 音源の解析
  /**
   * @param {Float32Array} x モノラル PCM
   * @param {number} sr サンプリング周波数
   * @param {{bpm?:number, bpmHint?:number, side?:Float32Array}} opts bpm を指定するとテンポ推定を省く。
   *   side：ステレオの音源の左右の差（(L−R)/2）。あれば、譜面なしでコードを聴き取るときに使うクロマ（side）も作る
   * @param {(p:number, msg:string)=>void} [progress]
   */
  FW.analyze = async function (x, sr, opts, progress) {
    opts = opts || {}; progress = progress || (() => {});
    const ds = downsample(x, sr, 11025); const y = ds.y, fs = ds.sr;
    // 左右の差（ステレオの音源のとき）：x と同じ長さか、すでに同じ方法で間引いたもの
    let ys = null;
    if (opts.side && opts.side.length) {
      ys = opts.side.length === y.length ? opts.side : opts.side.length === x.length ? downsample(opts.side, sr, 11025).y : null;
      if (ys) { // ほとんどモノラル（左右の差がごく小さい）なら使わない
        let em = 0, es = 0;
        for (let i = 0; i < y.length; i += 16) { em += y[i] * y[i]; es += ys[i] * ys[i]; }
        if (!(es > 0.003 * em)) ys = null;
      }
    }
    const duration = y.length / fs;
    progress(0.05, '音源を準備しました');
    await tick();

    // --- オンセット（スペクトルの増え方）
    const N1 = 1024, H1 = 256, fft1 = makeFFT(N1), mag1 = new Float64Array(N1 / 2 + 1);
    const nf1 = Math.floor((y.length - N1) / H1) + 1;
    const env = new Float64Array(nf1), rmsF = new Float64Array(nf1);
    // 帯域ごとの立ち上がり（低音＝キック、胴と高音＝スネア）。拍を半分の速さで取っていないかを見分けるのに使う
    const BAND = [[30, 130], [130, 320], [2000, 5400]].map(([lo, hi]) => [Math.max(1, Math.round(lo * N1 / fs)), Math.min(N1 / 2, Math.round(hi * N1 / fs))]);
    const benv = BAND.map(() => new Float64Array(nf1));
    let prev = new Float64Array(N1 / 2 + 1), cur = new Float64Array(N1 / 2 + 1), prevQ = new Float64Array(N1 / 2 + 1), curQ = new Float64Array(N1 / 2 + 1);
    for (let f = 0; f < nf1; f++) {
      fft1(y, f * H1, mag1);
      let flux = 0, e = 0;
      for (let k = 1; k <= N1 / 2; k++) { cur[k] = Math.log1p(100 * mag1[k]); const d = cur[k] - prev[k]; if (d > 0) flux += d; e += mag1[k] * mag1[k]; }
      env[f] = f ? flux : 0; rmsF[f] = Math.sqrt(e);
      for (let b = 0; b < BAND.length; b++) {
        let sb = 0;
        for (let k = BAND[b][0]; k <= BAND[b][1]; k++) { curQ[k] = Math.sqrt(mag1[k]); const d = curQ[k] - prevQ[k]; if (d > 0) sb += d; }
        benv[b][f] = f ? sb : 0;
      }
      { const t = prevQ; prevQ = curQ; curQ = t; }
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
    for (const e of benv) { const m = meanOf(e) || 1; for (let i = 0; i < nf1; i++) e[i] /= m; }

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

    // --- 拍の追跡（長い区間で合わせる。trackGrid）
    let grid = trackGrid(env, fr, 60 * fr / bpm);
    // テンポの指定も目安もないとき：8 分音符が強く刻まれる曲では、8 分音符 3 つ分（付点 4 分）を 1 拍と取り違えることがある
    // （120 を 80 と読む）。本当の拍なら、拍の位置にいつも強い音がある。1.5 倍の速さで追ったほうが、拍の位置の音が強ければ、
    // 1.5 倍のほうを採る（ふつうは、速く刻むほど弱い位置が混ざって下がるので、上がるのは取り違えのときだけ）
    if (!opts.bpm && !opts.bpmHint && bpm * 1.5 <= 200) {
      const g2 = trackGrid(env, fr, 60 * fr / (bpm * 1.5));
      if (beatStrength(g2, env) > beatStrength(grid, env)) { bpm *= 1.5; grid = g2; }
    }
    // テンポの指定も目安もないときは、拍を半分の速さで取っていないかを、ドラムの鳴り方で確かめる。
    // 倍にするときは、倍の速さで追い直す（半分の速さの拍は、表と裏のどちらにも合ってしまい、途中で入れ替わることがある）
    let doubled = false;
    if (!opts.bpm && !opts.bpmHint && drumsSayDouble(grid, benv, bpm)) { doubled = true; bpm *= 2; grid = trackGrid(env, fr, 60 * fr / bpm); }
    const bf = [];
    // 音源の頭ちょうどで鳴る拍は、立ち上がりを見る枠の都合で、時刻が 0 よりわずかに前になる。0.06 秒までなら、頭の拍として入れる
    const fMin = -(N1 / 2 + 0.06 * fs) / H1;
    for (let b = Math.floor(grid.theta[0] - grid.centers[0] / grid.per[0]) - 2; ; b++) { const f = gridTime(grid, b); if (f > nf1 - 1 || bf.length > 1e5) break; if (f >= fMin) bf.push(f); }
    const hop1 = H1 / fs;
    const beats = bf.map(f => Math.max(0, (f * H1 + N1 / 2) / fs));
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
    const bsd = ys ? Array.from({ length: M }, () => new Float64Array(12)) : null, fsd = new Float64Array(12), mag3 = ys ? new Float64Array(N2 / 2 + 1) : null;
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
      if (ys) { // 左右の差の上声クロマ（中央にある歌・ベース・ドラムが消え、伴奏の和音が残る）
        fft2(ys, f * H2, mag3); fsd.fill(0);
        for (let k = 1; k <= N2 / 2; k++) { const pc = binPc[k]; if (pc < 0 || binBass[k] === 1) continue; fsd[pc] += mag3[k] * mag3[k] * binW[k]; }
        let ms = 0; for (let p = 0; p < 12; p++) if (fsd[p] > ms) ms = fsd[p];
        if (ms) { const sd = bsd[j]; for (let p = 0; p < 12; p++) sd[p] += fsd[p] / ms; }
      }
      if ((f & 255) === 0) { progress(0.5 + 0.45 * f / nf2, '和音を聴いています'); await tick(); }
    }
    for (let i = 0; i < M; i++) if (bcnt[i]) { brms[i] /= bcnt[i]; for (let p = 0; p < 12; p++) { btr[i][p] /= bcnt[i]; bbs[i][p] /= bcnt[i]; if (bsd) bsd[i][p] /= bcnt[i]; } }
    // --- 細かい刻みのクロマ（8 分音符の「食い」を見分けるため）。窓を短くして（約 0.19 秒）、周波数よりも時刻の細かさを取る
    const N3 = 2048, H3 = 256, fft3 = makeFFT(N3), mag4 = new Float64Array(N3 / 2 + 1);
    const nf3 = Math.max(1, Math.floor((y.length - N3) / H3) + 1);
    const pc3 = new Int8Array(N3 / 2 + 1).fill(-1), w3 = new Float64Array(N3 / 2 + 1);
    for (let k = 1; k <= N3 / 2; k++) {
      const f = k * fs / N3;
      if (f < 120 || f > 2500) continue; // 短い窓では低い音の高さを分けられないので、上の音だけを見る
      const midi = 69 + 12 * Math.log2(f / 440), r = Math.round(midi), dv = midi - r;
      pc3[k] = ((r % 12) + 12) % 12; w3[k] = Math.exp(-dv * dv / (2 * 0.2 * 0.2));
    }
    const fineOf = src => {
      const o = new Float32Array(nf3 * 12), v = new Float64Array(12);
      for (let f = 0; f < nf3; f++) {
        fft3(src, f * H3, mag4); v.fill(0);
        for (let k = 1; k <= N3 / 2; k++) { const pc = pc3[k]; if (pc >= 0) v[pc] += mag4[k] * mag4[k] * w3[k]; }
        let mx = 0; for (let p = 0; p < 12; p++) if (v[p] > mx) mx = v[p];
        if (mx) for (let p = 0; p < 12; p++) o[f * 12 + p] = v[p] / mx;
      }
      return o;
    };
    progress(0.96, '和音の変わり目を聴いています');
    await tick();
    // mid：全体、side：左右の差（歌やドラムが消えて、伴奏が残る）。t0：最初の枠の中心の時刻、hop：枠の間隔（秒）
    const fine = { mid: fineOf(y), side: ys ? fineOf(ys) : null, n: nf3, hop: H3 / fs, t0: N3 / 2 / fs };
    progress(1, '解析が終わりました');
    return { duration, bpm, doubled, tempoCands, beats, beatEnd: beats.map((_, i) => bEnd(i)), chroma: btr, bass: bbs, side: bsd, rms: brms, env, envRate: fr, hop1, fine, bands: benv };
  };

  // ---------------------------------------------------------------- 小節の区切り
  /**
   * 小節の区切り。heads：各小節の最初の拍の番号（昇順）。曲の前後にも、ふつうの長さの小節を並べておく。
   * 4/4 の曲に 2/4 の小節がはさまる、といった長さの違う小節があってもよい（小節の長さ＝次の頭までの拍数）
   */
  function makeMeter(headsIn, M, bpb) {
    const heads = Array.from(headsIn).sort((a, b) => a - b);
    if (!heads.length) heads.push(0);
    while (heads[0] > -bpb) heads.unshift(heads[0] - bpb);
    while (heads[heads.length - 1] <= M + bpb) heads.push(heads[heads.length - 1] + bpb);
    const barOf = j => { if (j < heads[0]) return 0; let lo = 0, hi = heads.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (heads[m] <= j) lo = m; else hi = m - 1; } return Math.min(lo, heads.length - 2); };
    return {
      heads, bpb, barOf,
      /** 拍 j のある小節の頭 */ floor: j => heads[barOf(j)],
      /** 拍 j 以降で最初の小節の頭 */ ceil: j => { const i = barOf(j); return heads[i] >= j ? heads[i] : heads[i + 1]; },
      /** 小節 i の拍数 */ len: i => heads[i + 1] - heads[i],
      /** 拍 j（小数でもよい）の、小節の中での位置 */ pos: j => j - heads[barOf(Math.floor(j))],
      /** コードの変わり目の置きやすさを見るときの位置：短い小節（2/4 など）は、ふつうの小節のうしろの部分として数える */
      cpos: j => { const i = barOf(j), L = heads[i + 1] - heads[i]; return (L < bpb ? bpb - L : 0) + (j - heads[i]); },
      /** 小節の頭を k 拍うしろへずらしたもの */ shift: k => (k ? makeMeter(heads.map(h => h + k), M, bpb) : makeMeter(heads, M, bpb)),
      /** 長さがふつうでない小節の数（曲の中だけ） */ odd: () => { let c = 0; for (let i = 0; i + 1 < heads.length; i++) if (heads[i] >= 0 && heads[i + 1] <= M && heads[i + 1] - heads[i] !== bpb) c++; return c; },
    };
  }
  // コードの変わり目の置きやすさ（小節の中の位置ごとの損）。half（標準）：1 拍目か 3 拍目にそろえる。beat：1 拍単位の変化も残す。
  // 2・4 拍目の変化は 8 分音符の「食い」で 1 拍前にずれて見えることが多いため、標準では寄せる
  const changePens = (bpb, half) => (bpb === 4 ? (half ? [0, 4, 0.2, 4] : [0, 0.6, 0.2, 0.6]) : bpb === 3 ? [0, 0.5, 0.5] : Array.from({ length: bpb }, (_, i) => (i ? 0.5 : 0)));
  // 小節の途中で始まったコードが、次の小節の頭をまたいで続くときの損。コードはふつう小節の頭で変わるので、
  // これが続くなら、小節の頭を半小節ずらして読むほうが自然（小節の頭と 3 拍目を取り違えないための手がかり）
  const CROSS_PEN = 0.3;
  // 4/4 の曲にはさまる 2 拍の小節（2/4）を 1 つ置くことの損。その前後に 5 小節ほど、コードの変わり目が半小節ずれて続くなら置く
  // （手元の 18 曲で、2 まで下げると 2/4 のない曲に出はじめたので、その手前にしてある）
  const SHORT_BAR_PEN = 2.5;

  // ---------------------------------------------------------------- 8 分音符の「食い」
  /**
   * コードの変わり目が、拍より 8 分音符 1 つ早い（食っている）かを、細かい刻みのクロマで確かめる。
   * 拍 j でコード a から b に変わるとして、その直前の 8 分の区間で「b らしさ − a らしさ」を測る。
   *  pre：拍の直前の 8 分、bef：その前の 8 分、aft：拍の直後の 8 分。食っていれば pre は aft に近く（もう b）、
   *  拍どおりなら pre は bef に近い（まだ a）
   * 左右の差（side）があればそれを使う（歌とドラムが消え、伴奏の変わり目がはっきりする）
   * shift：譜面がカポの形で書かれているときの半音数（FW.detectShift）
   * @returns {{pre:number, bef:number, aft:number, ahead:boolean}|null}
   */
  function eighthAhead(an, j, a, b, shift) {
    const F = an.fine; if (!F || j < 1 || j >= an.beats.length) return null;
    const ta = chordTemplates(a), tb = chordTemplates(b); if (!ta || !tb) return null;
    const X = F.side || F.mid, v = new Float64Array(12), sh = ((shift || 0) % 12 + 12) % 12;
    const tn = an.beats[j], e8 = (tn - an.beats[j - 1]) / 2;
    const D = (t0, t1) => {
      let s = 0, n = 0;
      for (let f = Math.max(0, Math.ceil((t0 - F.t0) / F.hop)); f < F.n && F.t0 + f * F.hop <= t1 + 1e-9; f++) {
        for (let p = 0; p < 12; p++) v[p] = X[f * 12 + (p + sh) % 12];
        s += corr(v, tb.tr) - corr(v, ta.tr); n++;
      }
      return n ? s / n : 0;
    };
    const pre = D(tn - 0.75 * e8, tn - 0.25 * e8), bef = D(tn - 1.75 * e8, tn - 1.25 * e8), aft = D(tn + 0.25 * e8, tn + 0.75 * e8);
    // 左右の差がないとき（モノラル）は、歌の音が混ざって紛れやすいので、はっきりしたものだけを採る
    const th = F.side ? 0.3 : 0.45;
    // 直前の 8 分がもう新しいコード（pre）で、その前はまだ古いコード（bef）。拍のあと（aft）と比べて、変わり切っていること
    const ahead = pre > th && pre - bef > 0.25 && aft > -0.3 && pre > 0.55 * aft;
    return { pre, bef, aft, ahead };
  }
  FW.eighthAhead = eighthAhead;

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
   * @param {{beatsPerBar?:number, tol?:number, grid?:string, shift?:number, gaps?:number[], gapPen?:number, gapEntry?:number, meter?:object}} opts
   *   meter：小節の区切り（FW.recognize の結果の meter）。渡さなければ、ここで聴き取る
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
        seq.push({ name: c.name, ref: c.ref, block: b, ws: timed ? t0 - tol : -1e9, we: timed ? t1 + tol : 1e9, es: spread ? es : -1e9, ee: spread ? ee : 1e9, at: c.at == null ? null : c.at });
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
    const local = new Float64Array(M * S), atTol = 1.2 * 60 / an.bpm + 0.25;
    for (let j = 0; j < M; j++) {
      const t = tmid(j);
      for (let s = 0; s < S; s++) {
        const st = states[s];
        if (st.t === 'pre' || st.t === 'post') { local[j * S + s] = nSc[j]; continue; }
        if (st.t === 'gap') { local[j * S + s] = bestV[j] - gapPen; continue; }
        const q = seq[st.k];
        let pen = 0;
        if (t < q.ws) pen += 0.8 * (q.ws - t); else if (t > q.we) pen += 0.8 * (t - q.we);
        // 歌詞の時刻からの目安（FW.lyricTimes）：コードは、その位置の文字を歌う少し前から、次のコードの位置の文字を歌う少しあとまで
        if (q.at != null && t < q.at - atTol) pen += 0.5 * (q.at - atTol - t);
        const nq = seq[st.k + 1];
        if (nq && nq.at != null && t > nq.at + atTol) pen += 0.5 * (t - nq.at - atTol);
        const slack = 0.6;
        if (t < q.es - slack) pen += 0.08 * (q.es - slack - t); else if (t > q.ee + slack) pen += 0.08 * (t - q.ee - slack);
        // [?]（何でも入る枠）は 1 拍ごとに少し損をさせ、補う枠より長く伸びないようにする
        local[j * S + s] = (vidx[st.k] < 0 ? bestV[j] - wildPen : vs[j][vidx[st.k]]) - pen;
      }
    }
    const enterCost = (s, cp) => (states[s].t === 'chord' ? cp : states[s].t === 'gap' ? cp + gapEntry : 0);
    const finals = []; for (let s = S - 1; s >= 0; s--) { finals.push(s); if (states[s].t === 'chord') break; }
    const isCh = states.map(x => x.t === 'chord');
    /**
     * いちばんよく合う割り付けを探す。posA[j]：拍 j の、小節の中での位置（0 が頭）。pens：その位置でコードが変わることの損。
     * 状態ごとに「そのコードが小節の途中で始まったか」の印を持ち、印の付いたコードが次の小節の頭をまたいで続くと損（CROSS_PEN）
     */
    function run(posA, pens) {
      let Dp = new Float64Array(S * 2).fill(-Infinity), Dc = new Float64Array(S * 2);
      const B = new Uint8Array(M * S * 2); // 下位 2 ビット：どこから来たか（0=同じ状態、1=1 つ前、2=2 つ前）。4 の位：来る前の印
      const f0 = s => (isCh[s] && posA[0] !== 0 ? 1 : 0);
      Dp[0] = local[0];
      if (S > 1) Dp[2 + f0(1)] = local[1] - (states[1].t === 'gap' ? gapEntry : 0);
      if (S > 2 && states[1].t === 'gap') Dp[4 + f0(2)] = local[2];
      for (let j = 1; j < M; j++) {
        const head = posA[j] === 0, cp = pens[posA[j]], o = j * S, ob = j * S * 2;
        Dc.fill(-Infinity);
        for (let s = 0; s < S; s++) {
          const ch = isCh[s];
          // そのまま続く
          for (let f = 0; f < 2; f++) {
            const v0 = Dp[s * 2 + f]; if (v0 === -Infinity) continue;
            const nf = ch && !head ? f : 0, v = v0 - (ch && head && f ? CROSS_PEN : 0);
            if (v > Dc[s * 2 + nf]) { Dc[s * 2 + nf] = v; B[ob + s * 2 + nf] = f << 2; }
          }
          // 前の状態から入る
          const nf = ch && !head ? 1 : 0;
          for (let d = 1; d <= 2; d++) {
            if (s < d || (d === 2 && states[s - 1].t !== 'gap')) continue;
            const q = (s - d) * 2, f = Dp[q + 1] > Dp[q] ? 1 : 0, v = Dp[q + f] - enterCost(s, cp);
            if (v > Dc[s * 2 + nf]) { Dc[s * 2 + nf] = v; B[ob + s * 2 + nf] = d | (f << 2); }
          }
          const l = local[o + s];
          Dc[s * 2] += l; Dc[s * 2 + 1] += l;
        }
        const t = Dp; Dp = Dc; Dc = t;
      }
      let e = finals[0] * 2;
      for (const fs of finals) for (let f = 0; f < 2; f++) if (Dp[fs * 2 + f] > Dp[e]) e = fs * 2 + f;
      const total = Dp[e], st = new Int32Array(M);
      for (let j = M - 1, s = e >> 1, f = e & 1; j >= 0; j--) { st[j] = s; if (j > 0) { const bk = B[j * S * 2 + s * 2 + f]; s -= bk & 3; f = bk >> 2; } }
      return { total, st };
    }
    // 小節の区切りは、音源から聴き取ったもの（FW.recognize。長さの違う小節も入っている）を使い、頭の位置だけを
    // 1 拍ずつずらして、譜面のコードの変わり目がいちばんよくそろうものを選ぶ
    const half = (opts.grid || 'half') === 'half', pens = changePens(bpb, half);
    const baseMeter = opts.meter || FW.recognize(an, { beatsPerBar: bpb, grid: opts.grid }).meter;
    let best = null;
    for (let k = 0; k < bpb; k++) {
      const mt = baseMeter.shift(k), posA = new Int8Array(M);
      for (let j = 0; j < M; j++) posA[j] = mt.cpos(j);
      const r = run(posA, pens);
      if (!best || r.total > best.total) best = { ...r, meter: mt };
    }
    const stIdx = best.st, mt = best.meter, phase = ((mt.floor(0) % bpb) + bpb) % bpb;
    const hist = new Float64Array(bpb);
    for (let j = 1; j < M; j++) if (stIdx[j] !== stIdx[j - 1] && states[stIdx[j]].t === 'chord') hist[Math.min(bpb - 1, mt.cpos(j))]++;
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
          let q2 = q + 1; while (q2 <= e && mt.pos(q2) % step !== 0) q2++;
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
    const bar0 = mt.barOf(first), barStart = mt.heads[bar0];
    const bars = [];
    for (let bi = bar0; mt.heads[bi] <= lastB; bi++) {
      const b0 = mt.heads[bi], nb = mt.len(bi);
      const runs = [];
      let sc = 0, n = 0, mg = 0;
      for (let jj = b0; jj < b0 + nb; jj++) {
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
      const lastJ = Math.min(M - 1, b0 + nb - 1);
      const t1 = lastJ >= 0 ? an.beatEnd[lastJ] : t0 + nb * 60 / an.bpm;
      // n：この小節の拍数（ふつうは bpb。2/4 の小節などは短い）
      bars.push({ start: Math.max(0, t0), end: t1, b0, n: nb, runs, fit: n ? sc / n : 0, margin: n ? mg / n : 0, block: null });
    }
    // 各ブロック（{comment:m:ss} や譜面の 1 行）がどの小節から始まるか
    const seqStart = new Array(K).fill(-1), seqEnd = new Array(K).fill(-1);
    for (let jj = 0; jj < M; jj++) { const st = stOf(jj); if (st.t === 'chord') { if (seqStart[st.k] < 0) seqStart[st.k] = jj; seqEnd[st.k] = jj; } }
    const blockBar = new Map();
    for (let b = 0; b < blocks.length; b++) {
      const kFirst = seq.findIndex(s => s.block === b);
      const jFirst = kFirst >= 0 ? seqStart[kFirst] : -1;
      if (jFirst < 0) continue;
      const bi = mt.barOf(jFirst) - bar0;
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
    return { bars, phase, bpb, meter: mt, bpm: bpmShown, hist: Array.from(hist), K, M, score: best.total, seq, seqStart, seqEnd, resolved, gaps: gapsOut, barStart, shift };
  };

  // ---------------------------------------------------------------- 音源だけからコードを聴き取る
  const LETTERS = 'CDEFGAB', LETTER_PC = [0, 2, 4, 5, 7, 9, 11];
  const NM_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const NM_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  /** ルートの名前から、上に重なる音（半音数 semis・音名で steps 個上）の名前を作る（E の 3 度は Ab でなく G#） */
  function noteAbove(rootName, semis, steps) {
    const li = (LETTERS.indexOf(rootName[0]) + steps) % 7;
    const pc = (parseRoot(rootName).pc + semis) % 12, d = (pc - LETTER_PC[li] + 12) % 12;
    return d === 0 ? LETTERS[li] : d === 1 ? LETTERS[li] + '#' : d === 11 ? LETTERS[li] + 'b' : NM[pc];
  }
  // 聴き取るコードの種類：上声の構成音（ルートからの半音数と重み。'r' はルート）と、その種類を選ぶときの損
  // （ルートはベースが受け持つので、上声では少し軽く見る。7th などは、はっきり合うときだけ選ばれるようにする）
  const REC_QUAL = [
    { q: '', tones: [[0, 'r'], [4, 1], [7, 0.8]], pen: 0, min: false },
    { q: 'm', tones: [[0, 'r'], [3, 1], [7, 0.8]], pen: 0, min: true },
    { q: '7', tones: [[0, 'r'], [4, 1], [7, 0.7], [10, 0.8]], pen: 0.05, min: false },
    { q: 'M7', tones: [[0, 'r'], [4, 1], [7, 0.7], [11, 0.8]], pen: 0.05, min: false },
    { q: 'm7', tones: [[0, 'r'], [3, 1], [7, 0.7], [10, 0.8]], pen: 0.05, min: true },
    { q: 'm7b5', tones: [[0, 'r'], [3, 1], [6, 0.8], [10, 0.8]], pen: 0.1, min: true },
  ];
  // 調の中でのコードの出やすさ（主音からの半音数 → 重み）。調を見つけるのに使う
  const KEY_W = { maj: { 0: 1, 5: 0.9, 7: 0.9, 10: 0.2, 2: 0.15, 4: 0.15, 8: 0.1, 9: 0.1 }, min: { 9: 0.9, 2: 0.8, 4: 0.7, 5: 0.1, 7: 0.05, 11: 0.2, 6: 0.1 } };

  /**
   * 譜面なしで、音源からコードの並びを聴き取る。
   *  - ベース（低音のクロマ）と上声（クロマ）を、コードの種類（三和音・7th・M7・m7・m7b5）× ベースの位置
   *    （ルート・3 度・5 度、F/G や Dm7/G のような形）と照らし合わせる
   *  - ステレオの音源では、左右の差（歌やベースなど中央の音が消える）から作った上声のクロマを主に使う。
   *    歌のメロディに引きずられにくくなる
   *  - 変わり目を小節の頭（次に 3 拍目）に寄せながら、いちばんよく合う並びを選ぶ（小節の頭の位置も同時に決まる）
   *  - 4/4 の曲に 2 拍の小節（2/4）がはさまるところも、そこから先のコードの変わり目の並びから見つける（meter に入る）
   * @param {object} an FW.analyze の結果
   * @param {{beatsPerBar?:number, grid?:string, changePen?:number, shortBars?:boolean}} opts shortBars:false で、2 拍の小節を探さない
   * @returns {{bpb:number, phase:number, barStart:number, meter:object, first:number, last:number, beatName:(string|null)[],
   *            runs:{name:string,j0:number,j1:number}[], key:string, bpm:number, stereo:boolean}}
   */
  FW.recognize = function (an, opts) {
    opts = opts || {};
    const bpb = opts.beatsPerBar || 4, half = (opts.grid || 'half') === 'half';
    const M = an.beats.length;
    if (!M) throw new Error('拍が見つかりません');
    // 音が鳴っている範囲（前後の無音は「休み」）
    const sorted = Array.from(an.rms).sort((a, b) => a - b), med = sorted[M >> 1] || 1;
    let first = 0; while (first < M - 1 && an.rms[first] / med < 0.15) first++;
    let last = M - 1; while (last > first && an.rms[last] / med < 0.15) last--;
    // 上声：左右の差から作ったクロマがあれば、それを主に使う
    const treble = an.side ? an.side.map((sd, j) => { const r = new Float64Array(12); for (let p = 0; p < 12; p++) r[p] = sd[p] + 0.3 * an.chroma[j][p]; return r; }) : an.chroma;
    // 状態：コードの種類 × ベースの位置
    const st = [], invPen = 0.1;
    for (let r = 0; r < 12; r++) for (const Q of REC_QUAL) {
      const tr = new Float64Array(12);
      for (const [iv, w] of Q.tones) tr[(r + iv) % 12] = w === 'r' ? 0.7 : w;
      const add = (semis, steps, pen) => {
        const b = (r + semis) % 12, bs = new Float64Array(12);
        bs[b] = 1; bs[(b + 7) % 12] = Math.max(bs[(b + 7) % 12], 0.25);
        st.push({ root: r, Q, semis, steps, tr, bs, pen: Q.pen + pen });
      };
      add(0, 0, 0);
      if (Q.q === '' || Q.q === 'm') { add(Q.min ? 3 : 4, 2, invPen); add(7, 4, invPen * 1.3); } // C/E・C/G
      if (Q.q === '' || Q.q === 'M7') add(2, 1, invPen * 1.3); // F/G・FM7/G
      if (Q.q === 'm7') add(5, 3, 0.25); // Dm7/G（Dm7 や G と取り違えやすいので、少し選ばれにくくしておく）
    }
    const C = st.length, local = new Float64Array(M * C);
    for (let j = first; j <= last; j++) for (let c = 0; c < C; c++) local[j * C + c] = corr(treble[j], st[c].tr) + corr(an.bass[j], st[c].bs) - st[c].pen;
    const pens = changePens(bpb, half);
    const change = opts.changePen == null ? 0.2 : opts.changePen;
    // 状態：コード × 小節の中の位置（何拍目か）× そのコードが小節の途中で始まったか。
    // 位置は 1 拍ごとに進み、bpb で頭に戻る。4/4 では、2 拍の小節（2/4）も、損を払えば置ける
    const G = bpb * 2, W = G * C; // 位置 p・途中始まり f の組 g = p * 2 + f
    const short = bpb === 4 && opts.shortBars !== false ? SHORT_BAR_PEN : Infinity;
    const BC = new Int16Array((last - first + 1) * W), BG = new Int8Array((last - first + 1) * W);
    const t1v = new Float64Array(G), t1c = new Int32Array(G), t2v = new Float64Array(G), t2c = new Int32Array(G);
    const path = new Int16Array(M).fill(-1), posOf = new Int8Array(M).fill(-1);
    /** いちばんよく合うコードの並びと、小節の中の位置を探す。結果は path（拍ごとのコード）と posOf（拍ごとの位置）に入る */
    const decode = () => {
      let Dp = new Float64Array(W).fill(-Infinity), Dc = new Float64Array(W);
      BC.fill(-1); BG.fill(-1);
      for (let p = 0; p < bpb; p++) for (let c = 0; c < C; c++) Dp[(p * 2 + (p ? 1 : 0)) * C + c] = local[first * C + c];
      for (let j = first + 1; j <= last; j++) {
        const o = j * C, row = (j - first) * W;
        // 前の拍の、組ごとのいちばん良いコードと、その次
        for (let g = 0; g < G; g++) {
          let b1 = -Infinity, c1 = -1, b2 = -Infinity, c2 = -1; const base = g * C;
          for (let c = 0; c < C; c++) { const v = Dp[base + c]; if (v > b1) { b2 = b1; c2 = c1; b1 = v; c1 = c; } else if (v > b2) { b2 = v; c2 = c; } }
          t1v[g] = b1; t1c[g] = c1; t2v[g] = b2; t2c[g] = c2;
        }
        Dc.fill(-Infinity);
        for (let p = 0; p < bpb; p++) {
          const cp = change + pens[p];
          // 前の拍の位置：ふつうは 1 つ前（頭には、最後の位置から）。2 拍の小節は、うしろ半分（位置 2・3）をもう一度くり返す形で持つ
          // （位置 3 から位置 2 へ戻る）。小節の頭として数えないので、ここから始まるコードは「小節の途中で始まった」扱いになる
          const preds = p === 0 ? [[bpb - 1, 0]] : p === 2 && short < Infinity ? [[1, 0], [3, short]] : [[p - 1, 0]];
          for (let f = 0; f < 2; f++) {
            if (p === 0 && f === 1) continue; // 頭では、途中始まりの印は消える
            const base = (p * 2 + f) * C;
            for (let c = 0; c < C; c++) {
              let best = -Infinity, bc = -1, bg = -1;
              for (const [pp, irr] of preds) for (let f2 = 0; f2 < 2; f2++) {
                const g2 = pp * 2 + f2, v0 = Dp[g2 * C + c];
                // そのまま続く：頭をまたぐとき、途中で始まったコードなら損。頭でないときは、印を持ち越す
                if (p === 0 || f2 === f) { const v = v0 - irr - (p === 0 && f2 ? CROSS_PEN : 0); if (v > best) { best = v; bc = c; bg = g2; } }
                // ここで変わる：頭なら印なし、途中なら印あり
                if ((p === 0) === (f === 0)) { const same = t1c[g2] === c, v = (same ? t2v[g2] : t1v[g2]) - irr - cp; if (v > best) { best = v; bc = same ? t2c[g2] : t1c[g2]; bg = g2; } }
              }
              if (best > -Infinity) { Dc[base + c] = best + local[o + c]; BC[row + base + c] = bc; BG[row + base + c] = bg; }
            }
          }
        }
        const t = Dp; Dp = Dc; Dc = t;
      }
      let endS = 0; for (let u = 1; u < W; u++) if (Dp[u] > Dp[endS]) endS = u;
      for (let j = last, g = (endS / C) | 0, c = endS % C; j >= first; j--) {
        path[j] = c; posOf[j] = g >> 1;
        if (j === first) break;
        const at = (j - first) * W + g * C + c, bc = BC[at];
        g = BG[at]; c = bc;
      }
    };
    // 小節の頭：位置 0 の拍と、2 拍の小節の始まり（位置 3 から 2 へ戻った拍）
    const headsOf = () => { const h = []; for (let j = first; j <= last; j++) if (posOf[j] === 0 || (j > first && posOf[j] === 2 && posOf[j - 1] === 3)) h.push(j); return h; };
    decode();
    const heads = headsOf();
    // 曲の頭の、小節の途中から始まる分
    if (!heads.length || heads[0] > first) heads.unshift(first - posOf[first]);
    const meter = makeMeter(heads, M, bpb), phase = ((meter.floor(first) % bpb) + bpb) % bpb;
    // 調：コードの長さの合計が、その調のコード（I・IV・V・IIm・IIIm・VIm など）にいちばんよく乗る主音
    const durMaj = new Float64Array(12), durMin = new Float64Array(12);
    for (let j = first; j <= last; j++) { const s = st[path[j]]; (s.Q.min ? durMin : durMaj)[s.root]++; }
    let keyPc = 0, ks = -Infinity;
    for (let t = 0; t < 12; t++) {
      let s = 0;
      for (let r = 0; r < 12; r++) { const iv = (r - t + 12) % 12, a = KEY_W.maj[iv], b = KEY_W.min[iv]; s += durMaj[r] * (a == null ? -0.3 : a) + durMin[r] * (b == null ? -0.3 : b); }
      if (s > ks) { ks = s; keyPc = t; }
    }
    // 平行調（マイナー）かどうか：VIm が I より長く鳴り、VIm で始まるか終わる
    const vi = (keyPc + 9) % 12, isVI = j => st[path[j]].root === vi && st[path[j]].Q.min;
    const minor = durMin[vi] > 1.2 * durMaj[keyPc] && (isVI(first) || isVI(last));
    // 音名：♯の調では♯、♭の調では♭で書く
    const names = [7, 2, 9, 4, 11, 6].includes(keyPc) ? NM_SHARP : [5, 10, 3, 8, 1].includes(keyPc) ? NM_FLAT : NM;
    const key = minor ? names[vi] + 'm' : names[keyPc];
    const nameOf = s => { const rn = names[s.root]; return rn + s.Q.q + (s.semis ? '/' + noteAbove(rn, s.semis, s.steps) : ''); };
    const beatName = new Array(M).fill(null), runs = [];
    for (let j = first; j <= last; j++) {
      const name = nameOf(st[path[j]]); beatName[j] = name;
      if (runs.length && runs[runs.length - 1].name === name && runs[runs.length - 1].j1 === j) runs[runs.length - 1].j1 = j + 1; else runs.push({ name, j0: j, j1: j + 1 });
    }
    const barStart = meter.floor(first);
    const iv = []; for (let q = 1; q < M; q++) iv.push(an.beats[q] - an.beats[q - 1]);
    iv.sort((a, b) => a - b);
    return { bpb, phase, barStart, meter, first, last, beatName, runs, key, bpm: iv.length ? 60 / iv[iv.length >> 1] : an.bpm, stereo: !!an.side };
  };

  // ---------------------------------------------------------------- 聴き取ったコードと歌詞から譜面を作る
  /** 時刻 → 小数の拍番号（拍 j の頭が j） */
  function beatAt(an, t) {
    const b = an.beats, M = b.length;
    let lo = 0, hi = M - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (b[m] <= t) lo = m; else hi = m - 1; }
    return lo + (t - b[lo]) / Math.max(1e-6, an.beatEnd[lo] - b[lo]);
  }
  const textWidth = t => { let w = 0; for (const ch of t) w += ch.charCodeAt(0) > 0x2e7f ? 2 : 1; return w; };

  /**
   * 書き起こした歌詞（文字や単語ごとの時刻つき）を整える：句読点を外して「区切りの目安」にし、
   * 歌のないところにぽつんと現れた 1〜2 文字（聞き違い）を除く
   * @param {{t:string, s:number, e:number}[]} tokens
   * @returns {{t:string, s:number, e:number, brk:number}[]} brk：直後の区切りの強さ（2=文の終わり、1=読点）
   */
  FW.cleanLyricTokens = function (tokens) {
    const out = [];
    for (const k of tokens || []) {
      let t = String(k && k.t != null ? k.t : '').replace(/[\r\n\t]/g, ' ').replace(/[「」『』“”"（）()［］\[\]{}|｜]/g, '');
      const s = +k.s, e = +k.e;
      if (!isFinite(s) || !isFinite(e)) continue;
      let brk = 0;
      const m = /[、。，．,.!?！？…・\s]+$/.exec(t);
      if (m && /[^\s]/.test(m[0])) { brk = /[。．.!?！？…]/.test(m[0]) ? 2 : 1; t = t.slice(0, m.index) + (/\s$/.test(m[0]) ? ' ' : ''); }
      t = t.replace(/[、。，．！？…]/g, '');
      if (!t.trim()) { if (out.length && brk) out[out.length - 1].brk = Math.max(out[out.length - 1].brk, brk); continue; }
      out.push({ t, s, e: Math.max(e, s), brk });
    }
    out.sort((a, b) => a.s - b.s);
    // 前後 4 秒に歌のない 1〜2 文字は、聞き違いとして除く
    const res = [];
    for (let i = 0; i < out.length;) {
      let j = i; while (j + 1 < out.length && out[j + 1].s - Math.min(out[j].e, out[j].s + 1.5) < 4) j++;
      let chars = 0; for (let q = i; q <= j; q++) chars += [...out[q].t.trim()].length;
      if (chars > 2) for (let q = i; q <= j; q++) res.push(out[q]);
      i = j + 1;
    }
    return res;
  };

  // 突き合わせの単位：日本語は 1 文字、英数字は 1 語。空白や記号は単位にせず、前の単位に付ける
  const RE_UNIT = /[A-Za-z0-9À-ɏ]+(?:['’][A-Za-z]+)*|[぀-ヿ㐀-鿿豈-﫿々〆ｦ-ﾟ]/g;
  const isKanji = ch => /^[㐀-鿿豈-﫿々]$/.test(ch);
  const unitKey = u => u.normalize('NFKC').toLowerCase().replace(/['’]/g, '').replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
  function lyricUnits(text) {
    const out = []; let m, last = 0, lead = '';
    RE_UNIT.lastIndex = 0;
    while ((m = RE_UNIT.exec(text))) {
      const gapTxt = text.slice(last, m.index);
      if (out.length) out[out.length - 1].t += gapTxt; else lead += gapTxt;
      out.push({ t: (out.length ? '' : lead) + m[0], u: unitKey(m[0]) });
      last = RE_UNIT.lastIndex;
    }
    if (out.length) out[out.length - 1].t += text.slice(last);
    return out;
  }

  /**
   * 正しい歌詞（材料のテキスト）を、音源の書き起こし（文字ごとの時刻つき）と突き合わせて、歌詞の文字に時刻を付ける。
   * 書き起こしは聞き違いや聞き漏らしがあるが、合っている文字が目印になる。歌詞の文字は材料のとおりに使い、
   * 書き起こしからは「いつ歌っているか」だけをもらう。
   *  - 聞き違いの文字も、並びの上で対応する歌詞の文字に時刻を渡す
   *  - 聞き漏らした文字は、前後の目印の間に並べる
   *  - 材料にない歌（省かれた繰り返し・写っていない部分）が長く続くところは、書き起こしの文字で補う
   * @param {string} text 歌詞（1 行ずつ。空行は段落。{comment:…} などの行は、次の歌詞の行の前に置く）
   * @param {{t:string, s:number, e:number}[]} tokens 書き起こし
   * @returns {{tokens:object[], lines:number, units:number, exact:number, loose:number, added:number}}
   *   tokens：FW.audioSheet に opts.clean=false で渡す。exact：書き起こしと同じ文字だった数、loose：目印なしで並べた行の数、
   *   added：書き起こしで補った文字の数
   */
  FW.alignLyrics = function (text, tokens) {
    // 歌詞の行 → 単位
    const R = []; let ln = 0, para = false, head = [];
    for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
      const line = raw.replace(/\s+$/, '');
      if (!line.trim()) { para = true; continue; }
      if (/^\{.*\}$/.test(line.trim())) { head.push(line.trim()); continue; }
      const us = lyricUnits(line);
      if (!us.length) continue;
      us.forEach((u, i) => R.push({ t: u.t, u: u.u, ln, first: i === 0, para: i === 0 && para, head: i === 0 ? head : null }));
      ln++; para = false; head = [];
    }
    // 書き起こし → 単位（1 つの文字や単語が、複数の単位に分かれるときは、時間を等分する）
    const H = [];
    for (const k of FW.cleanLyricTokens(tokens)) {
      const us = lyricUnits(k.t);
      us.forEach((u, i) => H.push({ t: u.t, u: u.u, s: k.s + (k.e - k.s) * i / us.length, e: k.s + (k.e - k.s) * (i + 1) / us.length, brk: i === us.length - 1 ? k.brk : 0 }));
    }
    const n = R.length, m = H.length;
    if (!n || !m) return { tokens: [], lines: ln, units: n, exact: 0, loose: 0, added: 0 };
    // 並びを保ったまま、いちばんよく合う対応を探す（同じ文字 +2、漢字どうしの違い −0.4、ほかの違い −1、飛ばす −0.75）
    const W = m + 1, D = new Float32Array((n + 1) * W), B = new Uint8Array((n + 1) * W), GAP = 0.75;
    for (let j = 1; j <= m; j++) { D[j] = -GAP * j; B[j] = 2; }
    for (let i = 1; i <= n; i++) {
      D[i * W] = -GAP * i; B[i * W] = 1;
      const a = R[i - 1].u, ak = isKanji(a);
      for (let j = 1; j <= m; j++) {
        const b = H[j - 1].u;
        const d = D[(i - 1) * W + j - 1] + (a === b ? 2 : ak && isKanji(b) ? -0.4 : -1);
        const up = D[(i - 1) * W + j] - GAP, left = D[i * W + j - 1] - GAP;
        if (d >= up && d >= left) { D[i * W + j] = d; B[i * W + j] = 0; }
        else if (up >= left) { D[i * W + j] = up; B[i * W + j] = 1; }
        else { D[i * W + j] = left; B[i * W + j] = 2; }
      }
    }
    const hOf = new Int32Array(n).fill(-1), rOf = new Int32Array(m).fill(-1);
    for (let i = n, j = m; i > 0 || j > 0;) {
      const b = B[i * W + j];
      if (b === 0) { hOf[i - 1] = j - 1; rOf[j - 1] = i - 1; i--; j--; } else if (b === 1) i--; else j--;
    }
    let exact = 0;
    for (let i = 0; i < n; i++) if (hOf[i] >= 0) { R[i].s = H[hOf[i]].s; R[i].e = H[hOf[i]].e; if (R[i].u === H[hOf[i]].u) exact++; }
    // 聞き漏らした文字：前後の目印の間に並べる（同じ行の目印に寄せる）
    const durs = H.map(h => h.e - h.s).sort((a, b) => a - b), step0 = Math.min(0.6, Math.max(0.15, durs[durs.length >> 1] || 0.3));
    const anchored = new Set(); for (let i = 0; i < n; i++) if (hOf[i] >= 0) anchored.add(R[i].ln);
    for (let i = 0; i < n;) {
      if (hOf[i] >= 0) { i++; continue; }
      let j = i; while (j < n && hOf[j] < 0) j++;
      const prev = i > 0 ? R[i - 1] : null, next = j < n ? R[j] : null, k = j - i;
      const tA = prev ? prev.e : Math.max(0, next.s - k * step0), tB = next ? next.s : tA + k * step0;
      const step = Math.min(step0, Math.max(0, tB - tA) / k);
      // 次の目印と同じ行の文字は、次の目印の直前に置く。それ以外は、前の目印の直後から順に置く
      let cut = j; while (next && cut > i && R[cut - 1].ln === next.ln) cut--;
      if (!prev) cut = i;
      for (let q = i; q < cut; q++) { R[q].s = tA + (q - i) * step; R[q].e = R[q].s + step; }
      for (let q = cut; q < j; q++) { R[q].s = tB - (j - q) * step; R[q].e = R[q].s + step; }
      i = j;
    }
    const loose = ln - anchored.size;
    // 材料にない歌：書き起こしだけに長く続く部分（日本語 10 文字・英語 4 語以上）は、書き起こしの文字で補う
    const out = []; let added = 0, t = 0;
    const push = k => { k.s = Math.max(k.s, t); k.e = Math.max(k.e, k.s); t = k.s; out.push(k); };
    for (let i = 0, j = 0; i < n || j < m;) {
      if (j < m && rOf[j] < 0 && (i >= n || hOf[i] < 0 ? H[j].s <= (i < n ? R[i].s : Infinity) : true)) {
        let e = j; while (e < m && rOf[e] < 0) e++;
        const words = H.slice(j, e), w = words.reduce((a, h) => a + (/^[a-z0-9]/.test(h.u) ? 2.5 : 1), 0);
        if (w >= 10) for (const h of words) { push({ t: h.t, s: h.s, e: h.e, brk: h.brk }); added++; }
        j = e; continue;
      }
      if (i < n) { const r = R[i]; push({ t: r.t, s: r.s, e: r.e, ln: r.ln, para: r.para, head: r.head, brk: 0 }); if (hOf[i] >= 0) j = Math.max(j, hOf[i] + 1); i++; }
    }
    return { tokens: out, lines: ln, units: n, exact, loose, added };
  };

  /** 歌詞を行に分ける：歌の切れ目（次の音までが長いところ・句読点）で、1 行が 2〜4 小節になるように選ぶ。posOf：拍番号 → 小節の中での位置、spb：1 拍の秒数 */
  function splitLyricLines(T, bpb, posOf, spb) {
    const n = T.length, lines = [];
    const ioi = i => T[i + 1].fb - T[i].fb;
    for (let a0 = 0; a0 < n;) {
      let a1 = a0; while (a1 + 1 < n && ioi(a1) < 2 * bpb) a1++; // 2 小節ぶん歌がなければ、必ず分ける
      const m = a1 - a0 + 1, best = new Float64Array(m + 1).fill(Infinity), from = new Int32Array(m + 1);
      best[0] = 0;
      for (let k = 1; k <= m; k++) {
        const kEnd = a0 + k - 1; // この行の最後の文字
        let w = 0;
        for (let i = k - 1; i >= 0 && k - i <= 90; i--) {
          const iS = a0 + i; w += textWidth(T[iS].t);
          if (best[i] === Infinity) continue;
          const endFb = kEnd < a1 ? T[kEnd + 1].fb : T[kEnd].fb + Math.min(bpb, Math.max(1, beatSpan(T[kEnd])));
          const L = (endFb - T[iS].fb) / bpb, sec = L * bpb * spb;
          // 長さ：4 小節あまりを超えない。短すぎる行（1 小節に満たない）も避ける。6 秒を超える行は、切れ目があれば分ける
          let c = (L > 4.25 ? 4 * (L - 4.25) : L < 1 ? 2.5 * (1 - L) : L < 1.75 ? 0.3 : 0) + (sec > 6 ? 0.35 * (sec - 6) : 0);
          if (w > 60) c += 0.05 * (w - 60);
          if (i > 0) { // 行の始まりは、小節の頭か、その手前（弱起）が自然
            const x = posOf(T[iS].fb);
            c += x >= bpb - 1.5 || x <= 0.5 ? 0 : x <= 1.5 ? 0.15 : 0.5;
          }
          if (kEnd < a1) c += 0.9 - 0.8 * (Math.min(ioi(kEnd), 3) - 1) - (T[kEnd].brk === 2 ? 1.6 : T[kEnd].brk === 1 ? 0.5 : 0);
          if (best[i] + c < best[k]) { best[k] = best[i] + c; from[k] = i; }
        }
      }
      const cut = []; for (let k = m; k > 0; k = from[k]) cut.push([a0 + from[k], a0 + k]);
      cut.reverse().forEach(([i0, i1]) => lines.push({ i0, i1 }));
      a0 = a1 + 1;
    }
    return lines;
    function beatSpan(tk) { return tk.fe - tk.fb; }
  }

  /**
   * 音源から聴き取ったコード（FW.recognize）と、書き起こした歌詞（時刻つき）から、歌詞つきの譜面を作る。
   *  - 歌詞は、歌の切れ目で行に分ける。コードは、鳴り始めた時刻に歌っている文字の前に置く
   *  - 歌のないところ（イントロ・間奏・アウトロ）は、見出しを付けて小節で書く
   *  - 歌詞がなければ、時刻入りのコード表（8 小節ごと）にする
   * できた譜面は、手で直せる「材料」として使う（そのあと音源と合わせ直して、小節割りを整える）
   * @param {object} an FW.analyze の結果
   * @param {object} rec FW.recognize の結果
   * @param {{t:string, s:number, e:number}[]} tokens 歌詞（なければ空）
   * @param {{perLine?:number, key?:boolean, clean?:boolean}} opts
   * @returns {{text:string, lines:number, chars:number, bars:number, instBars:number}}
   */
  FW.audioSheet = function (an, rec, tokens, opts) {
    opts = opts || {};
    const bpb = rec.bpb, per = opts.perLine || 4, name = rec.beatName, first = rec.first, last = rec.last;
    const mt = rec.meter, barFloor = mt.floor, barCeil = mt.ceil;
    const runStart = j => j === first || name[j] !== name[j - 1];
    /** 拍 [a, b) を小節ごとに書く */
    const barCells = (a, b) => {
      const cells = [];
      for (let bi = mt.barOf(a); mt.heads[bi] < b; bi++) {
        const runs = [], b0 = mt.heads[bi];
        for (let j = Math.max(a, b0, first); j < Math.min(b, b0 + mt.len(bi), last + 1); j++) {
          const l = runs[runs.length - 1];
          if (l && l.name === name[j]) l.beats++; else runs.push({ name: name[j], beats: 1 });
        }
        if (runs.length) cells.push(renderRuns(runs));
      }
      return cells;
    };
    const rows = cells => { const o = []; for (let i = 0; i < cells.length; i += per) o.push('| ' + cells.slice(i, i + per).join(' | ') + ' |'); return o; };
    const out = [];
    if (opts.key !== false && rec.key) out.push('{key:' + rec.key + '}');
    const totalBars = mt.barOf(last) - mt.barOf(first) + 1;
    // opts.clean=false：歌詞は整え済み（FW.alignLyrics の結果）。文字はそのまま使い、行の区切り（ln）も決まっている
    const T = opts.clean === false ? (tokens || []).map(k => ({ ...k })) : FW.cleanLyricTokens(tokens).filter(k => k.e > an.beats[first] && k.s < an.beatEnd[last]);
    if (!T.length) {
      // 歌詞なし：時刻入りのコード表（8 小節ごとに時刻。時刻は、音源と合わせ直すときの目安になる）
      for (let bi = mt.barOf(first); mt.heads[bi] <= last; bi += 2 * per) {
        const b0 = mt.heads[bi], cells = barCells(b0, Math.min(last + 1, mt.heads[Math.min(mt.heads.length - 1, bi + 2 * per)]));
        if (!cells.length) continue;
        out.push('', '{comment:' + mmss(an.beats[Math.max(first, b0)]) + '}', ...rows(cells));
      }
      return { text: out.join('\n').trim() + '\n', lines: 0, chars: 0, bars: totalBars, instBars: totalBars };
    }
    for (const k of T) { k.fb = beatAt(an, k.s); k.fe = Math.max(k.fb, beatAt(an, k.e)); k.jb = Math.min(last, Math.max(first, Math.floor(k.fb + 0.35))); }
    // 行に分ける：材料の歌詞（ln つき）は材料の行のまま。書き起こしだけの部分は、歌の切れ目で分ける
    const L = [];
    for (let i = 0; i < T.length;) {
      let j = i + 1;
      if (T[i].ln == null) {
        while (j < T.length && T[j].ln == null) j++;
        splitLyricLines(T.slice(i, j), bpb, mt.pos, 60 / rec.bpm).forEach(l => L.push({ i0: l.i0 + i, i1: l.i1 + i }));
      } else {
        // 材料の 1 行。ただし行の途中で 2 小節ぶん歌が空くところ（間奏をまたぐ行）は、そこで分ける
        while (j < T.length && T[j].ln === T[i].ln && T[j].fb - T[j - 1].fb < 2 * bpb) j++;
        L.push({ i0: i, i1: j, fixed: true });
      }
      i = j;
    }
    // 拍の持ち主を、時間の順に決める：歌詞の行か、歌のない小節（イントロ・間奏・アウトロ）
    const units = [], pk = Math.floor(bpb / 2);
    let cursor = first, prev = null;
    L.forEach((ln, k) => {
      const bS = Math.max(T[ln.i0].jb, cursor);
      const aBar = k === 0 ? barFloor(cursor) : barCeil(cursor), X = barCeil(bS);
      const endBar = X - bS <= pk ? X : barFloor(bS); // 小節の後半から歌い出す（弱起）なら、その小節は前の区間に入れる
      if (endBar - aBar >= (k === 0 ? 1 : 2) * bpb) {
        if (prev) prev.o1 = aBar;
        units.push({ kind: 'inst', a: aBar, b: endBar, label: k === 0 ? 'イントロ' : '間奏' });
        ln.o0 = endBar;
      } else if (!prev) ln.o0 = cursor;
      else {
        // 続けて歌う行：直前（1 拍以内）に鳴り始めたコードは、この行の頭に置く
        let r0 = bS; while (r0 > cursor && !runStart(r0)) r0--;
        ln.o0 = runStart(r0) && bS - r0 <= 1 ? r0 : bS;
        prev.o1 = ln.o0;
      }
      ln.kind = 'lyric'; ln.gapBefore = prev ? T[ln.i0].fb - T[prev.i1 - 1].fb : 0;
      units.push(ln); prev = ln;
      cursor = Math.min(last + 1, Math.max(ln.o0, T[ln.i1 - 1].jb + 1));
    });
    const tailBar = barCeil(cursor);
    if (last + 1 - tailBar >= bpb) { prev.o1 = tailBar; units.push({ kind: 'inst', a: tailBar, b: last + 1, label: 'アウトロ' }); }
    else prev.o1 = last + 1;
    // 書き出す
    let chars = 0, instBars = 0;
    const blank = () => { if (out.length && out[out.length - 1] !== '') out.push(''); };
    blank();
    units.forEach((u, ui) => {
      if (u.kind === 'inst') {
        const cells = barCells(u.a, u.b);
        if (!cells.length) return;
        instBars += cells.length;
        blank(); out.push('{comment:' + u.label + '}', ...rows(cells), '');
        return;
      }
      // 歌詞の行：コードは、鳴り始めた時刻に歌っている文字の前に置く（歌が少し先に出る分は見込む）
      const marks = [];
      for (let j = u.o0; j < u.o1; j++) {
        if (!name[j]) continue;
        if (runStart(j) || (j === u.o0 && barFloor(j) === j)) {
          const t = an.beats[j] - 0.35 * (an.beatEnd[j] - an.beats[j]);
          let idx = u.i0; while (idx < u.i1 && T[idx].s < t) idx++;
          marks.push({ idx, nm: name[j] });
        }
      }
      let txt = '', mi = 0;
      for (let i = u.i0; i < u.i1; i++) {
        // 単語の前の空白（英語など）は、コードの前に出す（「the [A]stones」の形）
        if (mi < marks.length && marks[mi].idx === i && /^\s/.test(T[i].t)) txt += ' ';
        while (mi < marks.length && marks[mi].idx === i) txt += '[' + marks[mi++].nm + ']';
        txt += /\]$/.test(txt) ? T[i].t.replace(/^\s+/, '') : T[i].t; chars += [...T[i].t.trim()].length;
      }
      if (!u.fixed) txt = txt.replace(/\s+/g, ' ').replace(/^\s+/, '');
      txt = txt.replace(/\s+$/, '') + marks.slice(mi).map(m => '[' + m.nm + ']').join(' ');
      const h0 = T[u.i0];
      // 段落：材料の歌詞は材料の空行のとおり。書き起こしは、歌が 1 小節あまり空いたところ
      if (h0.head && h0.head.length) { blank(); out.push(...h0.head); }
      else if (u.fixed ? h0.para : ui && units[ui - 1].kind === 'lyric' && u.gapBefore >= 1.5 * bpb) blank();
      out.push(txt);
    });
    return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n', lines: L.length, chars, bars: totalBars, instBars };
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
   * 出力用の 1 小節。width がないとき（none）は、コードだけを書く（休みは書かない）。拍数が不ぞろいのときだけ「/」で拍を示す。
   * width を指定すると、コードの続く拍を「-」（ハイフン）で書いて、小節の幅を広げる（ChordWiki では、コードだけの小節は
   * コード名の幅しかなく、歌詞の行に比べて詰まって見えるため。半角の空白は、いくつ並べても表示で 1 つにまとめられる）
   *  - 'beat'：1 拍ごとに書く。4 拍のコードは「[C] - - -」、2 拍ずつは「[C] - [G] -」、3 拍と 1 拍は「[C] - - [G]」。
   *            どの小節も、コードと「-」を合わせた数が拍の数になる（「/」は使わない）。休みの拍も「-」で書く
   *  - 'half'：2 拍ごとに書く。4 拍のコードは「[C] -」、2 拍ずつは「[C] [G]」。拍数が不ぞろいの小節は、これまでどおり「/」で拍を示す
   * @param {{name:string, beats:number}[]} runs
   * @param {'none'|'half'|'beat'} [width]
   */
  function renderRuns(runs, width) {
    const rs = runs.filter(r => r.name !== 'N');
    if (!rs.length) return 'N.C.';
    const even = rs.every(r => r.beats === rs[0].beats);
    if (width === 'beat' || (width === 'half' && even)) {
      const slots = b => (width === 'half' ? Math.ceil(b / 2) : b);
      const out = [];
      for (const r of runs) {
        const n = slots(r.beats);
        if (r.name !== 'N') out.push('[' + r.name + ']');
        for (let i = r.name === 'N' ? 0 : 1; i < n; i++) out.push('-');
      }
      return out.join(' ');
    }
    if (rs.length === 1) return '[' + rs[0].name + ']';
    return rs.map(r => '[' + r.name + ']' + (even ? '' : ' /'.repeat(r.beats - 1))).join(' ');
  }
  FW.renderBarClean = (bar, width) => renderRuns(bar.runs, width);

  /**
   * 行の組み方：1 行 per 小節。同じ進行（per 小節ぶん）が曲中で繰り返される位置では行を改め、
   * 繰り返しの頭がいつも行の頭にそろうようにする。
   * @param {'none'|'half'|'beat'} [width] 小節の幅（clean のときだけ。行の組み方は、幅を入れる前の書き方で決める）
   * @returns {{start:number, idx:number[], cells:string[]}[]}
   */
  FW.layout = function (res, per, clean, width) {
    per = per || 4;
    const cells = res.bars.map(b => (clean ? renderRuns(b.runs) : renderBar(b, res.bpb))), n = cells.length;
    const shown = clean && width ? res.bars.map(b => renderRuns(b.runs, width)) : cells;
    const keyAt = i => (i + per <= n ? cells.slice(i, i + per).join('|') : null);
    const count = new Map();
    for (let i = 0; i < n; i++) { const k = keyAt(i); if (k) count.set(k, (count.get(k) || 0) + 1); }
    const rep = i => { const k = keyAt(i); return !!k && count.get(k) >= 2 && new Set(cells.slice(i, i + per)).size > 1; };
    const lines = [];
    let cur = null;
    for (let i = 0; i < n; i++) {
      const brk = !cur || cur.cells.length === per || (rep(i) && !rep(cur.start) && cur.cells.length > 0);
      if (brk) { cur = { start: i, idx: [], cells: [] }; lines.push(cur); }
      cur.idx.push(i); cur.cells.push(shown[i]);
    }
    return lines;
  };

  /**
   * コードだけの譜面（小節表）を ChordWiki 形式で出力する。
   * 譜面として必要なものだけを書く（BPM・要確認の一覧などの診断は書かない。アプリの画面で示す）
   * @param {object} res FW.align の結果
   * @param {object} parsed FW.parseChordText の結果
   * @param {{perLine?:number, linesPerPara?:number, headings?:'none'|'bar'|'time', barWidth?:'none'|'half'|'beat'}} opts
   *   headings：段落（既定 2 行＝8 小節）ごとの見出し。none=なし（既定）、bar=小節番号、time=時刻と小節番号
   *   barWidth：小節の幅（renderRuns の width。既定は none＝「-」を入れない）
   */
  FW.toChordWiki = function (res, parsed, opts) {
    opts = opts || {};
    const per = opts.perLine || 4, headings = opts.headings || 'none';
    const out = [];
    if (parsed.title) out.push('{title:' + parsed.title + '}');
    if (parsed.subtitle) out.push('{subtitle:' + parsed.subtitle + '}');
    if (parsed.credit) out.push('{comment:' + parsed.credit + '}');
    if (parsed.key) out.push('{key:' + parsed.key + '}');
    const linesPerPara = opts.linesPerPara || 2;
    FW.layout(res, per, true, opts.barWidth).forEach((ln, li) => {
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
    const bar0 = res.meter.barOf(res.barStart), barOfBeat = j => res.meter.barOf(j) - bar0;
    const beatTime = j => { const b = res.bars[barOfBeat(j)]; return b ? b.start + (j - b.b0) * (b.end - b.start) / b.n : 0; };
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
      for (let j = b.b0; j < b.b0 + b.n; j++) for (const [li, sp] of lineSpan) if (j >= sp.s && j <= sp.e) cnt.set(li, (cnt.get(li) || 0) + 1);
      let bestL = null, bc = 0; for (const [li, c] of cnt) if (c > bc || (c === bc && li < bestL)) { bestL = li; bc = c; }
      return bestL;
    });
    // 補った区間（譜面にない演奏）：どの行にも属さない小節
    const gapBefore = new Map();
    for (const g of res.gaps) {
      const bs = []; res.bars.forEach((b, bi) => { if (barLine[bi] === null && b.b0 + b.n - 1 >= g.start && b.b0 <= g.end && b.runs.some(r => r.gap)) bs.push(bi); });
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
   *  - 歌詞行：譜面のまま（[?] は音から推定したコードに置き換える）。opts.bars で、歌のあるところの譜割りの書き方を選ぶ
   *      row     ：歌詞行のすぐ上に、その行のコードを小節に割った行を置く（| [C] - - - | [G] - - - |）。歌詞の中のコードも残す
   *      rowonly ：同じ行を置き、歌詞の中のコードは書かない（コードは上の行だけ）
   *      inline  ：歌詞の中の、小節の頭に来るコードの前に「|」を入れる
   *      none    ：何も足さない（opts.bars を渡さないときの既定。画面の既定は row）
   *  - コードだけの行（イントロなど）：続く行をまとめ、音源から割った小節で書く（×2 は展開）
   *  - 譜面にない演奏（イントロ・間奏・アウトロ）：短い見出しと小節で差し込む
   * @param {object} res FW.align の結果
   * @param {object} sheet FW.parseSheet の結果
   * @param {{perLine?:number, bars?:'none'|'inline'|'row'|'rowonly', barWidth?:'none'|'half'|'beat'}} opts
   *   barWidth：小節の行（コードだけの小節と、歌詞の上の行）の幅（renderRuns の width。既定は none＝「-」を入れない）
   */
  FW.toChordWikiSheet = function (res, sheet, opts) {
    opts = opts || {};
    const per = opts.perLine || 4, bpb = res.bpb, inline = opts.bars === 'inline', width = opts.barWidth;
    const rowAbove = opts.bars === 'row' || opts.bars === 'rowonly', rowOnly = opts.bars === 'rowonly';
    const out = [], m = sheet.meta;
    if (m.title) out.push('{title:' + m.title + '}');
    if (m.subtitle) out.push('{subtitle:' + m.subtitle + '}');
    if (m.credit) out.push('{comment:' + m.credit + '}');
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
        for (let j = b.b0; j < b.b0 + b.n; j++) {
          const r = beat.get(j);
          if (!r || r.name === 'N' || !pred(r, j)) continue;
          const last = runs[runs.length - 1];
          if (last && last.key === r.key) last.beats++; else runs.push({ name: r.name, beats: 1, key: r.key });
        }
        if (runs.length) cells.push(renderRuns(runs, width));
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
    let group = null, after = 'start'; // after：直前に書いたもの（bars=小節、tied=下の歌詞行に添えた小節、text=歌詞、section=見出し）
    const flush = () => {
      if (!group) return;
      const g = group; group = null;
      const cells = barsOf(r => r.k >= 0 && res.seq[r.k].ref && g.has(res.seq[r.k].ref.line));
      // 小節の行のすぐ下が、コードのない歌詞行のとき（bars='rowonly' の出力を読み直したとき）は、その歌詞行に添えた行として
      // 譜面のとおりに詰めて書く（前後に空行を足さない）。読み直しても同じ出力になるようにするため
      const nx = sheet.lines[Math.max(...g) + 1];
      const tied = [...g].every(li => sheet.lines[li].barRow) && !!nx && nx.kind === 'lyric' && !nx.segs.length;
      if (after === 'text' && !(tied && !g.blankBefore)) blank();
      if (cells.length) out.push(...rows(cells));
      else g.forEach(li => out.push(sheet.lines[li].segs.map(x => '[' + (x.chord || x.raw) + ']').join(' ')));
      after = tied ? 'tied' : 'bars';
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
      if (ln.kind === 'chords' && k0 != null) { if (!group) { group = new Set(); group.blankBefore = pendingBlank; } group.add(li); pendingBlank = false; return; }
      flush();
      if (pendingBlank || after === 'bars') blank();
      pendingBlank = false;
      if (ln.kind === 'other') { out.push(ln.raw); after = 'text'; return; }
      if (ln.kind === 'section') { blank(); out.push('{comment:' + ln.label + '}'); after = 'section'; return; }
      after = 'text';
      if (ln.kind === 'chords') { out.push(ln.segs.map(x => '[' + (x.chord || x.raw) + ']').join(' ')); return; }
      // 歌詞行
      // 上に置く小節の行：この行のコードが受け持つ拍だけで小節を作る（小節の途中で次の行に移るときは、それぞれの行の分だけ）
      const above = rowAbove && k0 != null ? barsOf(r => r.k >= 0 && res.seq[r.k].ref && res.seq[r.k].ref.line === li) : [];
      if (above.length) out.push(...rows(above));
      const noChord = rowOnly && above.length > 0; // コードは上の行だけに書く
      let txt = ln.lead, kk = k0 == null ? -1 : k0;
      ln.segs.forEach(x => {
        let nm = x.chord || x.raw, bar = false;
        if (x.chord && kk >= 0) {
          if (x.chord === '?' && res.resolved.has(kk)) nm = res.resolved.get(kk);
          bar = inline && res.seqStart[kk] >= 0 && res.meter.pos(res.seqStart[kk]) === 0;
          kk++;
        }
        txt += x.chord && noChord ? x.text : (bar ? '|' : '') + '[' + nm + ']' + x.text;
      });
      out.push(txt);
    });
    flush();
    emitGaps(res.K);
    for (const k of [...gapsBy.keys()]) emitGaps(k);
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  };

  // ---------------------------------------------------------------- ChordWiki 流の譜割り（歌詞の中に小節線とリズム）
  // 歌う文字（かな・漢字・英数字）。空白や記号は、歌う文字の時刻を借りる
  const RE_SUNG = /[A-Za-z0-9À-ɏ\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff々〆\uff66-\uff9f]/;
  const RE_WORD = /[A-Za-z0-9À-ɏ'’]/;
  // 前の文字とひとまとまりで歌う文字（小さいかな）と、閉じる記号。この前には、小節線などを置かない
  const RE_STICK = /[ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ、。，．！？!?,.)）」』]/;
  // 小節の中の区切り方（8 分音符の数）。4/4 は半小節ずつ、4/4 の曲の 2 拍の小節は 1 つ、ほかは 1 拍ずつ
  const barGroups = (n, bpb) => (n === 4 ? [4, 4] : n === 2 && bpb === 4 ? [4] : Array.from({ length: n }, () => 2));

  /**
   * 譜面の歌詞の文字に、音源の書き起こし（文字ごとの時刻つき）から時刻を付ける。
   * あわせて、譜面の各コードに「そのコードの位置の文字を歌う時刻」（at）を持たせる（FW.align が、置く位置の目安に使う）
   * @param {object} sheet FW.parseSheet の結果（blocks の chords に at を書き込む）
   * @param {{t:string, s:number, e:number}[]} tokens 書き起こし
   * @returns {{times:Map<number, Float64Array>, exact:number, units:number}|null}
   *   times：行番号 → 文字ごとの時刻（秒。分からない文字は NaN）。書き起こしと歌詞が合わないときは null
   */
  FW.lyricTimes = function (sheet, tokens) {
    const L = [];
    sheet.lines.forEach((ln, li) => {
      if (ln.kind !== 'lyric' || ln.fixed) return;
      const text = (ln.lead + ln.segs.map(s => s.text).join('')).replace(/[{}]/g, ' ');
      if (lyricUnits(text).length) L.push({ li, text });
    });
    if (!L.length || !tokens || !tokens.length) return null;
    const al = FW.alignLyrics(L.map(l => l.text).join('\n'), tokens);
    if (!al.units || al.exact / al.units < 0.15) return null;
    const per = L.map(() => []);
    for (const k of al.tokens) if (k.ln != null && per[k.ln]) per[k.ln].push(k);
    const times = new Map();
    L.forEach((l, x) => {
      const n = [...l.text].length, tm = new Float64Array(n).fill(NaN);
      let i = 0;
      for (const k of per[x]) {
        const u = [...k.t]; let nc = 0, q = 0;
        for (const c of u) if (RE_SUNG.test(c)) nc++;
        // 1 つの単位（英語は 1 語）の中の文字は、その時間の中に均等に並べる
        for (const c of u) { if (i < n && RE_SUNG.test(c)) { tm[i] = k.s + (k.e - k.s) * q / Math.max(1, nc); q++; } i++; }
      }
      times.set(l.li, tm);
    });
    for (const blk of sheet.blocks) for (const c of blk.chords) {
      const ln = sheet.lines[c.ref.line], tm = times.get(c.ref.line);
      if (!tm || ln.kind !== 'lyric') continue;
      let p = [...ln.lead].length; for (let x = 0; x < c.ref.seg; x++) p += [...ln.segs[x].text].length;
      const end = p + [...ln.segs[c.ref.seg].text].length;
      for (let i = p; i < end; i++) if (tm[i] === tm[i]) { c.at = tm[i]; break; }
    }
    return { times, exact: al.exact, units: al.units };
  };

  /**
   * 歌詞つきの譜面を、ChordWiki 流の譜割りで書く：歌詞の中に小節線（[|]）を置き、8 分音符の単位でコードの位置を書く。
   *   [|][AM7]歌詞[|][B/A][---]歌[AM7][-]詞[----]歌詞   小節線、コード、8 分音符の並び（- 1 つが 8 分音符 1 つ。コードは、その長さの前に書く）
   *   [|][C#m7]歌詞[←][FM7]歌[|]詞                      [←]：小節の最後の 8 分音符で、次の小節のコードを先に弾く（食い）
   *   |[Db]----　---- |[Cbsus4]----　[Cb7]---- |         歌のない小節（イントロ・間奏など）
   *   [(2/4)][|] … [(4/4)][|]                            拍子の変わり目
   *  - 同じコードが続く小節は、[|] だけを書く。1 小節に 2 つのコードが半分ずつなら、[|][C]歌詞[G]歌詞 と書く（- は入れない）
   *  - 8 分音符 1 つ早く鳴るコード（食い）は、音源から確かめて書く（opts.an が要る）
   *  - 小節線などを歌詞のどの文字の前に置くかは、文字を歌う時刻（opts.times）で決める。時刻がなければ、コードの位置から見当をつける
   *  - 手で書いた譜割りの行（fixed）は、そのまま出す
   * @param {object} res FW.align の結果
   * @param {object} sheet FW.parseSheet の結果
   * @param {{an?:object, times?:Map, perLine?:number, eighth?:boolean, legend?:boolean}} opts
   *   an：FW.analyze の結果、times：FW.lyricTimes の結果の times、eighth:false で食いを調べない、legend:false で記号の説明の行を書かない
   */
  FW.toChordWikiScore = function (res, sheet, opts) {
    opts = opts || {};
    const an = opts.an || null, per = opts.perLine || 4, bpb = res.bpb, M = res.M, times = opts.times || null, m = sheet.meta;
    // --- 8 分音符（スロット）ごとの、コード名（sn）・コードの通し番号（sk）・持ち主（so：譜面の行番号か、補った区間）
    const NS = 2 * M, sn = new Array(NS).fill(null), sk = new Array(NS).fill(null), so = new Array(NS).fill(null);
    const gapOf = j => { for (let i = 0; i < res.gaps.length; i++) if (j >= res.gaps[i].start && j <= res.gaps[i].end) return 'g' + i; return 'g'; };
    res.bars.forEach(b => {
      let j = b.b0;
      b.runs.forEach(r => {
        for (let i = 0; i < r.beats; i++, j++) {
          if (j < 0 || j >= M || r.name === 'N') continue;
          const own = r.k >= 0 ? (res.seq[r.k].ref ? res.seq[r.k].ref.line : null) : r.gap ? gapOf(j) : null;
          sn[2 * j] = sn[2 * j + 1] = r.name; sk[2 * j] = sk[2 * j + 1] = r.key; so[2 * j] = so[2 * j + 1] = own;
        }
      });
    });
    const N = s => (s >= 0 && s < NS ? sn[s] : null), K = s => (s >= 0 && s < NS ? sk[s] : null);
    // --- 食い：コードの変わり目が 8 分音符 1 つ早いところは、前の拍の裏から新しいコードにする
    let early = 0;
    if (an && an.fine && opts.eighth !== false) for (let j = 1; j < M; j++) {
      const a = sn[2 * j - 1], b = sn[2 * j];
      if (!a || !b || a === b || sk[2 * j - 1] === sk[2 * j]) continue;
      const r = eighthAhead(an, j, a, b, res.shift);
      if (r && r.ahead) { sn[2 * j - 1] = b; sk[2 * j - 1] = sk[2 * j]; so[2 * j - 1] = so[2 * j]; early++; }
    }
    const starts = s => N(s) != null && K(s) !== K(s - 1); // このスロットからコードが鳴り始める
    const bars = res.bars.map((b, i) => ({ s0: 2 * b.b0, s1: 2 * (b.b0 + b.n), n: b.n, i }));
    const sigOf = bar => { const p = bar.i ? bars[bar.i - 1].n : bpb; return bar.n !== p ? '[(' + bar.n + '/4)]' : ''; };
    // 小節の書き方：simple（区切りの頭でだけコードが変わる）／arrow（加えて、最後の 8 分音符で次の小節のコードを食う）／dash（8 分音符の並びで書く）
    const kindOf = bar => {
      const gs = new Set(); let x = bar.s0; for (const g of barGroups(bar.n, bpb)) { gs.add(x); x += g; }
      let off = 0, lastOnly = true;
      for (let s = bar.s0 + 1; s < bar.s1; s++) if (starts(s) && !gs.has(s)) { off++; if (s !== bar.s1 - 1) lastOnly = false; }
      if (!off) return 'simple';
      return off === 1 && lastOnly && K(bar.s1) === K(bar.s1 - 1) ? 'arrow' : 'dash';
    };
    /** 小節の中に書くもの（スロット a 以上 b 未満の分）。o：同じスロットの中での順番 */
    const barEvents = (bar, a, b) => {
      const ev = [], kind = kindOf(bar);
      const put = (s, o, txt, x) => { if (s >= a && s < b) ev.push(Object.assign({ s, o, txt, bar: bar.i }, x)); };
      put(bar.s0, 0, sigOf(bar) + '[|]', { head: true });
      let x = bar.s0;
      for (const g of barGroups(bar.n, bpb)) {
        if (kind !== 'dash') { if (starts(x)) put(x, 2, '[' + N(x) + ']', { chord: true }); }
        else for (let p = x; p < x + g;) {
          let e = p + 1; while (e < x + g && !starts(e)) e++;
          put(p, 2, (starts(p) ? '[' + N(p) + ']' : '') + '[' + '-'.repeat(e - p) + ']', { chord: starts(p), dash: true });
          p = e;
        }
        x += g;
      }
      if (kind === 'arrow') put(bar.s1 - 1, 1, '[←][' + N(bar.s1 - 1) + ']', { chord: true });
      return { ev, kind };
    };
    const carry = new Map(); // 行の終わりの位置 → 次の行に回した小節線の位置
    /** 歌のない小節の並び（スロット a 以上 b 未満）を、|[C]----　---- | の形の行にする */
    const lastSlot = (() => { let s = NS - 1; while (s >= 0 && sn[s] == null) s--; return s; })();
    const turns = s => N(s) != null && N(s) !== N(s - 1); // このスロットでコードの名前が変わる
    const instRows = (a, b) => {
      if (carry.has(a)) a = carry.get(a);
      const cells = [];
      for (const bar of bars) {
        if (bar.s1 <= a || bar.s0 >= b) continue;
        const lo = Math.max(bar.s0, a), hi = Math.min(bar.s1, b), parts = [];
        let x = bar.s0;
        for (const g of barGroups(bar.n, bpb)) {
          let t = '';
          for (let p = Math.max(x, lo); p < Math.min(x + g, hi);) {
            let e = p + 1; while (e < Math.min(x + g, hi) && !turns(e)) e++;
            // コード名は変わり目に書く（同じコードを続けて書いてあっても、名前はくり返さない）。行の並びの最初の小節には、続いているコードでも書く
            t += (N(p) != null && (turns(p) || (p === a && !cells.length)) ? '[' + N(p) + ']' : '') + '-'.repeat(e - p);
            p = e;
          }
          if (t) parts.push(t);
          x += g;
        }
        // 曲の最後の小節が 1 つのコードだけなら、白玉（伸ばす音）で書く
        const whole = lo === bar.s0 && bar.s1 > lastSlot && hi > lastSlot && starts(bar.s0) && kindOf(bar) === 'simple' && parts.every((t, i) => i === 0 || !/\[/.test(t));
        cells.push({ head: lo === bar.s0, closed: hi === bar.s1 && !whole, txt: (lo === bar.s0 ? sigOf(bar) : '') + (whole ? '[' + N(bar.s0) + ']〇' : parts.join('　')) });
      }
      const rows = [];
      for (let i = 0; i < cells.length; i += per) {
        const cs = cells.slice(i, i + per);
        rows.push(cs.map(c => (c.head ? '|' : '') + c.txt).join(' ') + (cs[cs.length - 1].closed ? ' |' : ''));
      }
      return rows;
    };
    // --- 持ち主ごとのスロットの範囲
    const range = new Map();
    for (let s = 0; s < NS; s++) { const o = so[s]; if (o == null) continue; const r = range.get(o); if (r) r[1] = s + 1; else range.set(o, [s, s + 1]); }
    const lineK0 = new Map();
    res.seq.forEach((q, k) => { if (q.ref && !lineK0.has(q.ref.line)) lineK0.set(q.ref.line, k); });
    // コードだけの行どうしの境目が小節の途中にあるときは、近いほうの小節線へ寄せる（1 つの小節を 2 つの段落に割らない）
    {
      let prev = null;
      sheet.lines.forEach((ln, li) => {
        if (ln.kind === 'blank' || ln.kind === 'section' || ln.kind === 'other') return;
        const r = ln.kind === 'chords' && !ln.fixed ? range.get(li) : null;
        if (r && prev && prev[1] === r[0]) {
          const bar = bars.find(x => x.s0 < r[0] && r[0] < x.s1);
          if (bar) {
            const back = r[0] - bar.s0 < bar.s1 - r[0] && prev[0] < bar.s0, to = back ? bar.s0 : r[1] > bar.s1 ? bar.s1 : prev[0] < bar.s0 ? bar.s0 : r[0];
            prev[1] = r[0] = to;
          }
        }
        prev = r || null;
      });
    }
    /** 歌詞の行：小節線・コード・8 分音符の並びを、歌う時刻に合わせて歌詞の中に置く */
    const lyricLine = (li, a, b, more) => {
      const a0 = carry.has(a) ? carry.get(a) : a; // この行に書きはじめる位置（前の行から回ってきた小節線があれば、そこから）
      const ln = sheet.lines[li], chars = [...ln.lead], anchors = [], lits = new Map();
      let k = lineK0.get(li);
      for (const sg of ln.segs) {
        if (sg.chord) {
          const j = res.seqStart[k];
          if (j >= 0) anchors.push({ p: chars.length, s: K(2 * j - 1) === K(2 * j) && N(2 * j) != null ? 2 * j - 1 : 2 * j });
          k++;
        } else lits.set(chars.length, (lits.get(chars.length) || '') + '[' + sg.raw + ']');
        chars.push(...sg.text);
      }
      if (!anchors.length) return null;
      // すぐ下に続く、コードのない歌詞行は、この行の最後のコードの続きとして同じ流れに置く（行は分けたまま）
      const breaks = new Set(), parts = [{ li, at: 0 }];
      for (const lc of more || []) { breaks.add(chars.length); parts.push({ li: lc, at: chars.length }); chars.push(...sheet.lines[lc].lead); }
      const n = chars.length;
      const sung = chars.map(c => RE_SUNG.test(c));
      // 文字ごとの時刻（スロット単位）。コードとコードの間の文字は、その間に収める
      const tau = new Float64Array(n).fill(NaN);
      if (times && an) for (const pt of parts) {
        const tm = times.get(pt.li); if (!tm) continue;
        for (let i = 0; i < tm.length && pt.at + i < n; i++) if (tm[i] === tm[i]) tau[pt.at + i] = 2 * beatAt(an, tm[i]);
      }
      const hasT = tau.some(v => v === v);
      const segs = [{ i0: 0, i1: anchors[0].p, lo: -Infinity, hi: anchors[0].s }];
      anchors.forEach((A, q) => segs.push({ i0: A.p, i1: q + 1 < anchors.length ? anchors[q + 1].p : n, lo: A.s, hi: q + 1 < anchors.length ? anchors[q + 1].s : Infinity }));
      let rate = 1;
      if (!hasT) {
        // 時刻が分からないとき：コードとコードの間は、歌う文字を均等に並べる。最初のコードの前と最後のコードのあとは、
        // この行の歌の速さ（1 文字あたりの 8 分音符の数）で並べる
        const rs = [];
        for (const g of segs) if (g.lo > -Infinity && g.hi < Infinity) { let c = 0; for (let i = g.i0; i < g.i1; i++) if (sung[i]) c++; if (c) rs.push((g.hi - g.lo) / c); }
        rs.sort((x, y) => x - y);
        if (rs.length) rate = Math.min(2, Math.max(0.5, rs[rs.length >> 1]));
      }
      for (const g of segs) {
        if (!hasT) {
          const idx = []; for (let i = g.i0; i < g.i1; i++) if (sung[i]) idx.push(i);
          idx.forEach((i, q) => { tau[i] = g.lo === -Infinity ? g.hi - rate * (idx.length - q) : g.hi === Infinity ? g.lo + rate * q : g.lo + (g.hi - g.lo) * q / idx.length; });
        }
        let last = g.lo;
        for (let i = g.i0; i < g.i1; i++) {
          let v = tau[i];
          if (v === v) { v = Math.min(g.hi, Math.max(last, v)); last = v; }
          tau[i] = v;
        }
        // 時刻のない文字（空白・記号）は、前の文字の時刻（行の頭では、次の文字の時刻）
        let prev = g.lo > -Infinity ? g.lo : NaN;
        for (let i = g.i0; i < g.i1; i++) { if (tau[i] === tau[i]) prev = tau[i]; else tau[i] = prev; }
        let next = g.hi;
        for (let i = g.i1 - 1; i >= g.i0; i--) { if (tau[i] === tau[i]) next = tau[i]; else tau[i] = next; }
      }
      // 書くもの
      const ev = [], kinds = new Map();
      for (const bar of bars) { if (bar.s1 <= a0 || bar.s0 >= b) continue; const r = barEvents(bar, a0, b); ev.push(...r.ev); kinds.set(bar.i, r.kind); }
      ev.sort((x, y) => x.s - y.s || x.o - y.o);
      const posOf = s => {
        let g = segs[0]; for (const x of segs) if (s >= x.lo) g = x;
        let i = g.i0; while (i < g.i1 && !(tau[i] >= s - 0.25)) i++;
        while (i > g.i0 && i < g.i1 && RE_STICK.test(chars[i])) i++;                         // 小さいかな・閉じる記号の前には置かない
        while (i > g.i0 && i < g.i1 && RE_WORD.test(chars[i]) && RE_WORD.test(chars[i - 1])) i--; // 英単語の途中には置かない
        // 歌い出しが 8 分音符 1 つより遅いときは、間をあける空白（全角）の前に置く
        if (i < g.i1 && tau[i] - s > 1) while (i > g.i0 && chars[i - 1] === '　') i--;
        return i;
      };
      let floor = 0;
      for (const e of ev) { e.pos = Math.max(floor, posOf(e.s)); floor = e.pos; }
      // 行の終わりの小節線のあとに歌詞がなく、その小節が次の行に続くときは、その小節線を次の行の頭に回す
      {
        let hi = -1; for (let x = ev.length - 1; x >= 0; x--) if (ev[x].head) { hi = x; break; }
        if (hi > 0 && bars[ev[hi].bar].s1 > b && ev[hi].s > a && !ev.slice(hi + 1).some(e => e.chord)) {
          let any = false; for (let i = ev[hi].pos; i < n; i++) if (sung[i]) { any = true; break; }
          if (!any) { carry.set(b, ev[hi].s); ev.length = hi; }
        }
      }
      // 前の行から回ってきた小節（a0 から始まる）：歌い出しまでの、歌詞のない区切りには 8 分音符の並びを書く
      if (a0 < a) for (const bar of bars) {
        if (bar.s0 !== a0) continue;
        let x = bar.s0;
        for (const g of barGroups(bar.n, bpb)) {
          if (x + g <= anchors[0].s) {
            let any = false; for (let i = 0; i < anchors[0].p; i++) if (sung[i] && tau[i] >= x - 0.25 && tau[i] < x + g - 0.25) { any = true; break; }
            if (!any) ev.push({ s: x, o: 3, txt: '[' + '-'.repeat(g) + ']', dash: true, pos: posOf(x), bar: bar.i });
          }
          x += g;
        }
        ev.sort((p, q) => p.pos - q.pos || p.s - q.s || p.o - q.o);
      }
      // 歌詞のない小節（まるごとこの行の中にあるもの）は、8 分音符の並びを書いて、時間が過ぎることを示す
      const heads = ev.filter(e => e.head);
      const extra = [];
      heads.forEach((h, x) => {
        const bar = bars[h.bar];
        if (bar.s1 > b || kinds.get(bar.i) === 'dash') return;
        const p1 = x + 1 < heads.length ? heads[x + 1].pos : n;
        let any = false; for (let i = h.pos; i < p1; i++) if (sung[i]) { any = true; break; }
        if (any) return;
        let s = bar.s0, first = true;
        for (const g of barGroups(bar.n, bpb)) { extra.push({ s, o: 3, txt: '[' + '-'.repeat(g) + ']', dash: true, sep: !first, pos: h.pos, bar: bar.i }); s += g; first = false; }
      });
      if (extra.length) { ev.push(...extra); ev.sort((x, y) => x.pos - y.pos || x.s - y.s || x.o - y.o); }
      const done = [];
      let txt = '', q = 0, afterDash = false;
      for (let i = 0; i <= n; i++) {
        if (breaks.has(i)) { done.push(txt.replace(/\s+$/, '')); txt = ''; afterDash = false; }
        while (q < ev.length && ev[q].pos <= i) {
          const e = ev[q++];
          if (e.sep && afterDash) txt += '　';
          else if (e.chord && !e.dash && afterDash && !e.head) txt += '　';
          txt += e.txt; afterDash = !!e.dash;
        }
        if (lits.has(i)) txt += lits.get(i);
        if (i < n) { txt += chars[i]; afterDash = false; }
      }
      done.push(txt.replace(/\s+$/, ''));
      return done;
    };
    // --- 書き出す
    const out = [];
    const blank = () => { if (out.length && out[out.length - 1] !== '') out.push(''); };
    const gapsBy = new Map();
    res.gaps.forEach((g, i) => { if (!gapsBy.has(g.before)) gapsBy.set(g.before, []); gapsBy.get(g.before).push('g' + i); });
    let after = 'start', group = null;
    // 歌のない小節の行を書く。すぐ前に書いた行の続き（間に何もはさまず、時間もつながっている）なら、1 つの並びにまとめ直す
    // （譜面の行と、補った小節が、小節の途中で入れ替わっても、小節を 2 行に割らない）
    let tail = null;
    const pushInst = (a, b) => {
      if (tail && tail.b === a && out.length === tail.len) { out.length = tail.at; a = tail.a; }
      const at = out.length;
      out.push(...instRows(a, b));
      tail = { a, b, at, len: out.length };
    };
    const flush = () => {
      if (!group) return;
      const g = group; group = null;
      let a = Infinity, b = -Infinity;
      for (const li of g) { const r = range.get(li); if (r) { a = Math.min(a, r[0]); b = Math.max(b, r[1]); } }
      if (after === 'text') blank();
      if (a < b) pushInst(a, b); else g.forEach(li => out.push(sheet.lines[li].raw));
      after = 'bars';
    };
    const emitGaps = k => {
      const ids = gapsBy.get(k); if (!ids) return;
      gapsBy.delete(k); flush();
      for (const id of ids) {
        const r = range.get(id); if (!r) continue;
        const nb = bars.filter(x => x.s1 > r[0] && x.s0 < r[1]).length;
        // 曲の頭の 1 小節以内で、すぐあとの歌詞行がコードの前から歌い出す（弱起）ときは、その歌い出しの分なので書かない
        if (k === 0 && nb <= 1 && pickupLine()) continue;
        const linesAfter = [...lineK0.values()].filter(v => v >= k).length;
        let label = '';
        if (nb >= 8 && linesAfter <= 1) label = 'ここから先はスクショにない部分（コードは音源からの推定）';
        else if (nb > 2) label = k === 0 ? 'イントロ' : k >= res.K ? 'アウトロ' : '間奏';
        if (label) { blank(); out.push('{comment:' + label + '}'); } else if (after === 'text') blank();
        pushInst(r[0], r[1]); after = 'bars';
      }
    };
    const pickupLine = () => { const ln = sheet.lines.find((l, i) => lineK0.has(i)); return !!ln && ln.kind === 'lyric' && RE_SUNG.test(ln.lead); };
    const nextK0 = new Array(sheet.lines.length).fill(null);
    for (let i = sheet.lines.length - 1, nk = null; i >= 0; i--) { if (lineK0.has(i)) nk = lineK0.get(i); nextK0[i] = nk; }
    let pendingBlank = false;
    const eaten = new Set();
    sheet.lines.forEach((ln, li) => {
      const k0 = lineK0.get(li);
      if (nextK0[li] != null && (ln.kind === 'section' || ln.kind === 'blank' || k0 != null)) emitGaps(nextK0[li]);
      if (ln.kind === 'blank') { flush(); pendingBlank = true; return; }
      if (ln.kind === 'chords' && k0 != null && !ln.fixed) { if (!group) { group = new Set(); if (pendingBlank) blank(); } group.add(li); pendingBlank = false; return; }
      flush();
      if (pendingBlank || (after === 'bars' && !ln.fixed)) blank();
      pendingBlank = false;
      if (ln.kind === 'other') { out.push(ln.raw); after = 'other'; return; }
      if (ln.kind === 'section') { if (after === 'text' || after === 'bars') blank(); out.push(ln.raw || '{comment:' + ln.label + '}'); after = 'other'; return; }
      if (ln.fixed) { out.push(ln.raw); after = 'fixed'; return; }
      if (eaten.has(li)) return; // 上の行の続きとして、もう書いた
      const more = [];
      for (let x = li + 1; x < sheet.lines.length; x++) { const l2 = sheet.lines[x]; if (l2.kind === 'lyric' && !l2.fixed && !l2.segs.some(g => g.chord) && !lineK0.has(x)) more.push(x); else break; }
      const r = range.get(li), txt = ln.kind === 'lyric' && r ? lyricLine(li, r[0], r[1], more) : null;
      if (txt == null) out.push(ln.raw || ln.lead); else { out.push(...txt); more.forEach(x => eaten.add(x)); }
      after = 'text';
    });
    flush();
    emitGaps(res.K);
    for (const k of [...gapsBy.keys()]) emitGaps(k);
    const body = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    // --- 曲の情報と、記号の説明
    const head = [];
    if (m.title) head.push('{title:' + m.title + '}');
    if (m.subtitle) head.push('{subtitle:' + m.subtitle + '}');
    if (m.credit) head.push('{comment:' + m.credit + '}');
    if (opts.legend !== false) {
      const lg = ['BPM=' + Math.round(res.bpm), bpb + '/4拍子'];
      if (/\[[\-－>]+\]|[\]|｜\s][\-－]{2,}/.test(body)) lg.push('-：8分音符');
      if (/\[←\]/.test(body)) lg.push('←：8分シンコペーション');
      if (/\[[\-－]*>[\-－>]*\]/.test(body)) lg.push('>：アクセント');
      if (/〇/.test(body)) lg.push('〇：白玉');
      head.push('{c:' + lg.join('　') + '}');
    }
    if (m.key) head.push('{key:' + m.key + '}');
    if (m.capo) head.push('{comment:Capo ' + m.capo + '}');
    else if (res.shift) head.push('{comment:' + (res.shift <= 7 ? 'Capo ' + res.shift : '半音' + (12 - res.shift) + '下げ') + '}');
    return (head.length ? head.join('\n') + '\n\n' : '') + body + '\n';
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FW;
  G.Fuwari = FW;
})(typeof globalThis !== 'undefined' ? globalThis : this);
