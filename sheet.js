/* スクショの読み取り結果（OCR）から、歌詞つきの ChordWiki 譜面を組み立てる。
 * ブラウザと Node の両方で動く。外部ライブラリなし。
 *
 * 入力：ページ（スクショ 1 枚）ごとの行の配列
 *   { lines: [{ text, conf, bbox:{x0,y0,x1,y1}, words:[{ text, conf, bbox, symbols:[{text,bbox}] }] }] }
 *   （Tesseract.js の blocks → paragraphs → lines をそのまま平らにしたもの）
 *
 * 要点
 *  - コード行（英字のコード名だけの行）と、そのすぐ下の歌詞行を組にする
 *  - Tesseract は日本語 1 文字ごとの位置を半文字ほどずらして返すので、文字の位置は
 *    行（隙間で区切った区間）の幅から等間隔として計算し直し、コードの x 位置を当てはめる
 *  - セクション見出し（[Verse]・サビ など）は {comment:…}、「×2」は繰り返し記号として残す
 *  - スクロールして撮った複数枚の重なり（同じ行）は 1 回だけにする
 */
(function (G) {
  'use strict';
  const SH = {};
  const norm = s => s.normalize('NFKC').replace(/♯/g, '#').replace(/♭/g, 'b');
  const CHORD = /^[A-G][#b]?(maj|min|dim|aug|sus|add|omit|M|m|[#b+\-]?\d+|\+|-|°|ø|\(|\)|,)*(\/[A-G][#b]?)?$/;
  const CJK = /[぀-ヿ㐀-鿿豈-﫿ｦ-ﾟ々〆ー]/;
  const SECTION = /^(intro|verse|pre-?chorus|chorus|bridge|interlude|instrumental|solo|outro|ending|hook|refrain|break|coda|イントロ|前奏|間奏|後奏|アウトロ|エンディング|[A-DＡ-Ｄ]メロ|サビ|大サビ|ラストサビ|落ちサビ|ブリッジ)\s*\d*$/i;

  /** OCR の読み誤りを直してコード名にする。コードでなければ null */
  function fixChord(tok) {
    let s = norm(tok).replace(/[|｜]/g, '').trim();
    s = s.replace(/^[^A-G]+/, '').replace(/[_~.,'"`。、]+$/, '');
    s = s.replace(/rn/g, 'm').replace(/^([A-G][#b]?)M(?=aj)/, '$1m');
    if (!s) return null;
    if (CHORD.test(s)) return s;
    const t = s.replace(/[^A-Za-z0-9#\/+\-()]/g, '');
    if (CHORD.test(t)) return t;
    // 末尾に余計な文字が付いた読み誤り（Ge → G など）は 2 文字まで削って試す
    for (let k = 1; k <= 2 && t.length - k >= 1; k++) if (CHORD.test(t.slice(0, -k))) return t.slice(0, -k);
    return null;
  }
  SH.fixChord = fixChord;

  /** 「x2」「×2」「(×2)」「repeat 2x」などから繰り返し回数を取る */
  function repeatOf(tok) {
    const m = /^[(（]?\s*[x×X✕]\s*(\d)\s*[)）]?$|^[(（]?(\d)\s*[x×X✕][)）]?$/.exec(norm(tok).replace(/\s+/g, ''));
    return m ? +(m[1] || m[2]) : 0;
  }
  const isNoise = t => /^[_\-–—~"”“'’`.,。、・|｜:;*]+$/.test(norm(t));

  /** 行の種類を判定する */
  function classify(line) {
    const words = line.words.filter(w => w.text.trim() && !isNoise(w.text));
    let joined = norm(words.map(w => w.text).join(' ')).trim();
    // 「[Intro]l」のように括弧の後ろに付いた読み誤りは落とす
    const br = /^[\[【]([^\]】]+)[\]】]/.exec(joined);
    if (br) joined = '[' + br[1].trim() + ']';
    const compact = joined.replace(/\s+/g, '');
    const inner = compact.replace(/^[\[【(（<]+|[\]】)）>:：]+$/g, '');
    const innerSp = joined.replace(/^[\[【(（<]+|[\]】)）>:：]+$/g, '').trim();
    if (inner && (SECTION.test(inner) || SECTION.test(innerSp))) {
      const label = CJK.test(inner) ? inner : innerSp.toLowerCase().replace(/(^|[\s-])[a-z]/g, m => m.toUpperCase());
      return { type: 'section', label };
    }
    if (!words.length) return { type: 'empty' };
    let chords = [], rep = 0, other = 0, unknown = [], cjk1 = 0, cjkLong = 0;
    for (const w of words) {
      const r = repeatOf(w.text);
      if (r) { rep = r; continue; }
      if (/^(N\.?C\.?|[\/%]|\|+|-)$/i.test(norm(w.text))) continue;
      // 下の歌詞の 1 文字が紛れ込むことがある（「Dm7 G て C」など）
      if (CJK.test(w.text)) { if ([...norm(w.text)].length === 1) cjk1++; else cjkLong++; continue; }
      const c = fixChord(w.text);
      if (c) chords.push({ name: c, x: w.bbox.x0, x1: w.bbox.x1 });
      else { other++; if (norm(w.text).replace(/[^A-Za-z0-9#]/g, '').length <= 4) unknown.push({ name: '?', x: w.bbox.x0, x1: w.bbox.x1 }); }
    }
    // 大半がコードなら「コード行」。読めない短い語は [?] として残す
    const fewCjk = !cjkLong && cjk1 <= Math.floor(chords.length / 3);
    if (chords.length && fewCjk && (other <= Math.floor(chords.length / 4) || (other === unknown.length && other <= Math.ceil(chords.length / 2)))) {
      const all = chords.concat(other ? unknown : []).sort((a, b) => a.x - b.x);
      return { type: 'chords', chords: all, rep };
    }
    return { type: 'text', words };
  }

  const weight = c => (c === ' ' ? 0.3 : CJK.test(c) || /[^\x00-\x7f]/.test(c) ? 1 : 0.55);
  const median = a => { if (!a.length) return NaN; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

  /** 歌詞行を「区間（隙間で区切った文字のまとまり）」に分け、文字ごとの OCR の箱を添える */
  function textRuns(words, gapEm) {
    const sy = [];
    for (const w of words) {
      const syms = w.symbols && w.symbols.length ? w.symbols : [{ text: w.text, bbox: w.bbox }];
      syms.forEach((s, si) => {
        const t = norm(s.text);
        if (!t.trim() || isNoise(t)) return;
        // 1 つの箱に複数文字が入っていれば等分する
        const chars = [...t], wd = (s.bbox.x1 - s.bbox.x0) / chars.length;
        chars.forEach((c, i) => sy.push({ c, x0: s.bbox.x0 + i * wd, x1: s.bbox.x0 + (i + 1) * wd, wordStart: i === 0 && si === 0 }));
      });
    }
    const runs = []; let cur = null;
    sy.forEach((s, i) => {
      if (!cur || s.x0 - sy[i - 1].x1 > gapEm) { cur = { items: [] }; runs.push(cur); }
      // 英単語の間には空白を補う
      if (cur.items.length && s.wordStart && !CJK.test(s.c) && !CJK.test(cur.items[cur.items.length - 1].c)) cur.items.push({ c: ' ', space: true });
      cur.items.push(s);
    });
    // 区間内の位置（文字幅の重みの累積）
    for (const r of runs) { let p = 0; for (const it of r.items) { it.pos = p; it.w = weight(it.c); p += it.w; } r.len = p; }
    return runs;
  }

  // 行の両端（最初の文字の左端・最後の文字の右端）と、文字幅の重みの合計
  function extent(runs) {
    const real = runs.flatMap(r => r.items.filter(it => !it.space));
    const tot = runs.reduce((a, r) => a + r.len, 0);
    return real.length ? { x0: real[0].x0, x1: real[real.length - 1].x1, tot } : null;
  }

  /**
   * ページ全体の「1 文字の幅（em）」を推定する。
   * Tesseract は日本語 1 文字ごとの箱を行の中ほどで最大 1 文字ぶんずらすが、行の両端は正確。
   * そこで隙間のない行の「幅 ÷ 文字数」の中央値をとる
   */
  function estimateEm(lineWords, fallback) {
    const v = [];
    for (const words of lineWords) {
      const runs = textRuns(words, fallback * 1.2), e = extent(runs);
      if (runs.length === 1 && e && e.tot >= 4) v.push((e.x1 - e.x0) / e.tot);
    }
    const m = median(v);
    return isFinite(m) && m > 0 ? m : fallback;
  }

  /** 歌詞行の文字と、その位置（左端と幅）を求める */
  function layoutText(words, em) {
    let runs = textRuns(words, 1.2 * em);
    const e = extent(runs);
    if (!e) return { chars: [], left: [], width: [] };
    // 行の幅が文字数ぶんとほぼ同じなら隙間なし：両端の間を等間隔に割る
    const excess = (e.x1 - e.x0) - e.tot * em;
    if (runs.length > 1 && excess < 0.7 * em) {
      const merged = { items: [] }; let p = 0;
      runs.forEach(r => r.items.forEach(it => { it.pos = p; p += it.w; merged.items.push(it); }));
      merged.len = p; runs = [merged];
    }
    const chars = [], left = [], width = [];
    const n = runs.length;
    runs.forEach((r, ri) => {
      let a, unit = em;
      if (n === 1) { a = e.x0; unit = (e.x1 - e.x0) / r.len; }        // 隙間なし：実測の幅で割る
      else if (ri === 0) a = e.x0;                                     // 最初の区間は左端から
      else if (ri === n - 1) a = e.x1 - r.len * em;                    // 最後の区間は右端から
      else { const real = r.items.filter(it => !it.space); a = median(real.map(it => (it.x0 + it.x1) / 2 - (it.pos + it.w / 2) * em)); }
      if (ri > 0) {
        // 区間の間：日本語どうしなら詰める。英字が絡むなら空白 1 つ
        const pa = runs[ri - 1].items[runs[ri - 1].items.length - 1].c, pb = r.items[0].c;
        if (!(CJK.test(pa) && CJK.test(pb))) { chars.push(' '); left.push(runs[ri - 1].end); width.push(Math.max(1, a - runs[ri - 1].end)); }
      }
      for (const it of r.items) { chars.push(it.c); left.push(a + it.pos * unit); width.push(it.w * unit); }
      r.end = a + r.len * unit;
    });
    return { chars, left, width };
  }

  /** コード行と歌詞行を重ねて「[C]歌詞」にする */
  function mergeLine(chords, lay) {
    const { chars, left, width } = lay;
    const at = new Map(); // 文字の位置 → その前に入れるコード
    const tail = [];
    for (const ch of chords) {
      // コードの左端が、文字の左端から 3 割ほど内側までに入る文字に付ける
      let idx = -1;
      for (let i = 0; i < chars.length; i++) {
        if (chars[i] === ' ') continue;
        if (ch.x < left[i] + width[i] * 0.55) { idx = i; break; }
      }
      if (idx < 0) { tail.push(ch.name); continue; }
      if (!at.has(idx)) at.set(idx, []);
      at.get(idx).push(ch.name);
    }
    let out = '';
    chars.forEach((c, i) => { if (at.has(i)) out += at.get(i).map(n => '[' + n + ']').join(''); out += c; });
    out += tail.map(n => '[' + n + ']').join('');
    return out.replace(/\s+$/, '');
  }

  function cleanText(words) {
    const parts = [];
    for (const w of words) {
      const t = norm(w.text).trim();
      if (!t || isNoise(t)) continue;
      if (parts.length && !(CJK.test(parts[parts.length - 1].slice(-1)) && CJK.test(t[0]))) parts.push(' ');
      parts.push(t);
    }
    return parts.join('').replace(/\s+/g, ' ').trim();
  }

  /** 1 ページ（スクショ 1 枚）を譜面の行に */
  function pageToItems(page, isFirst, meta) {
    const lines = page.lines.map(l => ({ ...l, cls: classify(l), h: l.bbox.y1 - l.bbox.y0 })).sort((a, b) => a.bbox.y0 - b.bbox.y0);
    const isContent = l => l.cls.type === 'chords' || l.cls.type === 'section';
    const first = lines.findIndex(isContent);
    let last = -1; for (let i = lines.length - 1; i >= 0; i--) if (isContent(lines[i])) { last = i; break; }
    if (first < 0) return [];
    // 1 枚目：本文より前の行から曲名・歌手・カポを拾う
    if (isFirst) {
      const pre = lines.slice(0, first).filter(l => l.cls.type === 'text');
      for (const l of pre) {
        const t = norm(cleanText(l.cls.words));
        const cp = /(capo|カポ)\s*[:：]?\s*(\d+)/i.exec(t);
        if (cp) meta.capo = +cp[2]; else if (/no\s*capo|カポ\s*[:：]?\s*なし/i.test(t)) meta.capo = 0;
        const ky = /(key|キー)\s*[:：]\s*([A-G][#b]?m?)/i.exec(t);
        if (ky) meta.key = ky[2];
      }
      const cand = pre.filter(l => l.cls.words.length && l.conf > 50).sort((a, b) => b.h - a.h);
      if (cand.length) {
        meta.title = cleanText(cand[0].cls.words);
        const after = pre.filter(l => l.bbox.y0 > cand[0].bbox.y1).sort((a, b) => a.bbox.y0 - b.bbox.y0)[0];
        if (after) meta.artist = cleanText(after.cls.words).replace(/\s*(capo|カポ|key\s*[:：]|キー\s*[:：]|tuning|チューニング|原曲キー).*$/i, '').trim();
      }
    }
    // 本文の範囲：最初のコード／見出しから、最後のコード行の直下の歌詞まで
    let end = last;
    if (lines[last + 1] && lines[last + 1].cls.type === 'text' && lines[last].cls.type === 'chords' && lines[last + 1].bbox.y0 - lines[last].bbox.y1 < 1.6 * lines[last].h) end = last + 1;
    const body = lines.slice(first, end + 1);
    const items = [];
    // 1 文字の幅：歌詞行の高さ（字面は 1 文字幅の約 0.92 倍）を手がかりに、ページ全体で推定
    const texts = body.filter(l => l.cls.type === 'text');
    const hEm = (median(texts.map(l => l.h)) || 30) / 0.92;
    const emAll = estimateEm(texts.map(l => l.cls.words), hEm);
    for (let i = 0; i < body.length; i++) {
      const l = body[i], prev = body[i - 1];
      const gapBefore = prev ? l.bbox.y0 - prev.bbox.y1 : 0;
      const para = prev && gapBefore > 1.4 * Math.max(l.h, prev.h);
      if (l.cls.type === 'section') { items.push({ kind: 'section', text: l.cls.label, y: l.bbox.y0, para }); continue; }
      if (l.cls.type === 'chords') {
        const nx = body[i + 1];
        if (nx && nx.cls.type === 'text' && nx.bbox.y0 - l.bbox.y1 < 1.6 * l.h) {
          items.push({ kind: 'lyric', text: mergeLine(l.cls.chords, layoutText(nx.cls.words, emAll)), y: l.bbox.y0, para });
          i++;
        } else {
          items.push({ kind: 'chords', text: l.cls.chords.map(c => '[' + c.name + ']').join(' ') + (l.cls.rep > 1 ? ' ×' + l.cls.rep : ''), y: l.bbox.y0, para });
        }
        continue;
      }
      if (l.cls.type === 'text') {
        const t = cleanText(l.cls.words);
        if (t) items.push({ kind: 'lyric', text: t, y: l.bbox.y0, para });
      }
    }
    return items;
  }

  // 文字列の近さ（0〜1）
  function similar(a, b) {
    a = a.replace(/[\s\[\]]/g, ''); b = b.replace(/[\s\[\]]/g, '');
    if (!a.length && !b.length) return 1;
    const m = a.length, n = b.length; let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    return 1 - prev[n] / Math.max(m, n);
  }
  SH.similar = similar;

  /** 複数ページをつなぐ（スクロールで重なった行は 1 回だけ） */
  function joinPages(pages) {
    let acc = [];
    pages.forEach((items, pi) => {
      if (!pi || !acc.length) { acc = acc.concat(items); return; }
      let best = null;
      for (let dropTail = 0; dropTail <= 1; dropTail++) {
        for (let skip = 0; skip <= 2; skip++) {
          const A = acc.slice(0, acc.length - dropTail);
          for (let m = Math.min(A.length, items.length - skip); m >= 1; m--) {
            let ok = true;
            for (let k = 0; k < m && ok; k++) ok = similar(A[A.length - m + k].text, items[skip + k].text) >= 0.8;
            if (ok && (m >= 2 || items[skip].text.length >= 6)) { if (!best || m > best.m) best = { m, skip, dropTail }; break; }
          }
        }
      }
      if (best) { acc = acc.slice(0, acc.length - best.dropTail).concat(items.slice(best.skip + best.m)); }
      else acc = acc.concat(items);
    });
    return acc;
  }

  /**
   * @param {{lines:object[]}[]} pages スクショごとの OCR 結果
   * @returns {{text:string, meta:object, items:object[]}}
   */
  SH.fromOcr = function (pages) {
    const meta = { title: '', artist: '', capo: null, key: '' };
    const per = pages.map((p, i) => pageToItems(p, i === 0, meta));
    const items = joinPages(per);
    const out = [];
    if (meta.title) out.push('{title:' + meta.title + '}');
    if (meta.artist) out.push('{subtitle:' + meta.artist + '}');
    if (meta.key) out.push('{key:' + meta.key + '}');
    if (meta.capo) out.push('{comment:Capo ' + meta.capo + '}');
    items.forEach((it, i) => {
      if (it.kind === 'section') { if (out.length) out.push(''); out.push('{comment:' + it.text + '}'); return; }
      if (it.para && out.length && out[out.length - 1] !== '' && !(items[i - 1] && items[i - 1].kind === 'section')) out.push('');
      out.push(it.text);
    });
    return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n', meta, items };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = SH;
  G.Sheet = SH;
})(typeof globalThis !== 'undefined' ? globalThis : this);
