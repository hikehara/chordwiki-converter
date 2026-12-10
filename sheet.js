/* 譜面の材料（スクショの読み取り結果・PDF の文字情報・テキスト）から、歌詞つきの ChordWiki 譜面を組み立てる。
 * ブラウザと Node の両方で動く。外部ライブラリなし。
 *
 *  - SH.fromOcr：スクショの読み取り結果（OCR）→ 譜面
 *  - SH.pagesFromPdfText：PDF の文字情報 → スクショの読み取り結果と同じ形のページ（→ SH.fromOcr へ）
 *  - SH.takeChordWikiText：PDF の中に ChordWiki の書式で書かれた行があれば、そのまま取り出す
 *  - SH.fromPlain：コード行＋歌詞行のテキスト → 譜面
 *  - SH.mergeSheets：複数の材料から作った譜面を 1 つにまとめる
 *  - SH.withMeta／SH.transpose：曲の情報の差し替えと移調
 *
 * 以下は、スクショの読み取り結果の扱い。
 *
 * 入力：ページ（スクショ 1 枚）ごとの行の配列
 *   { W, H, lines: [{ text, conf, bbox:{x0,y0,x1,y1}, ink:[[x0,x1],…],
 *                     words:[{ text, conf, bbox, symbols:[{text,bbox}] }] }] }
 *   （Tesseract.js の blocks → paragraphs → lines を平らにしたもの。ink は画像から測った
 *     「文字のまとまり」の左右端で、アプリが下ごしらえ後の画像から求めて添える）
 *
 * 要点
 *  - コード行（英字のコード名だけの行）と、そのすぐ下の歌詞行を組にする
 *  - Tesseract は日本語 1 文字ごとの位置を最大 1 文字ぶんずらすので、文字の位置は
 *    画像から測った「文字のまとまり」の左右端と文字数から計算し直す
 *  - コードを文字の上に置く流儀（左端そろえ・右端そろえ・中央）はサイトで違うので、
 *    ページごとに最もよく合う流儀を選ぶ（例：U-FRET は右端そろえ）
 *  - セクション見出し（[Verse]・サビ など）は {comment:…}、「×2」は繰り返し記号として残す
 *  - 設定画面などの UI の文字は、コード行や曲名と取り違えないようにする
 *  - どのページにもコード行がないときは、歌詞だけの材料（歌詞サイトのスクショなど）として、歌詞の行を読む
 *  - スクロールして撮った複数枚の重なり（同じ行）は 1 回だけにし、画面の端で欠けた版より
 *    欠けていない版を採る
 */
(function (G) {
  'use strict';
  const SH = {};
  const norm = s => String(s == null ? '' : s).normalize('NFKC').replace(/♯/g, '#').replace(/♭/g, 'b');
  const CHORD = /^[A-G][#b]?(maj|min|dim|aug|sus|add|omit|M|m|[#b+\-]?\d+|\+|-|°|ø|\(|\)|,)*(\/[A-G][#b]?)?$/;
  const CJK = /[぀-ヿ㐀-鿿豈-﫿ｦ-ﾟ々〆ー]/;
  const SECTION = /^(intro|verse|pre-?chorus|post-?chorus|chorus|bridge|interlude|instrumental|solo|outro|ending|hook|refrain|break|coda|イントロ|前奏|間奏|後奏|アウトロ|エンディング|[A-DＡ-Ｄ]メロ|サビ|大サビ|ラストサビ|落ちサビ|ブリッジ|バース|ヴァース|プリコーラス|プレコーラス|ポストコーラス|コーラス|インタールード|ギターソロ|ソロ|フック|リフレイン|ブレイク|コーダ)\s*\d*$/i;
  // サイトの UI に出てくる言葉（曲名・歌手と取り違えない）
  const UI = /ログイン|表示|設定|コード譜|ミュージック|ビデオ|ストローク|パターン|楽器|ギター|ウクレレ|ピアノ|ベース|パワーコード|簡単|押さえ|利き|マイコード|編集|機能|スクロール|デザイン|切り替え|作詞|作曲|編曲|検索|メニュー|評価|お気に入り|共有|広告|u-?fret|chords?\s*site|tuning|チューニング/i;

  /** OCR の読み誤りを直してコード名にする。コードでなければ null */
  function fixChord(tok) {
    let s = norm(tok).replace(/[|｜]/g, '').trim();
    s = s.replace(/[_~.,'"`。、]+$/, '');
    // 先頭が小文字で読まれた音名（c → C）は、大文字にしてコードになる場合だけ直す
    if (/^[a-g]/.test(s) && CHORD.test(s.charAt(0).toUpperCase() + s.slice(1))) s = s.charAt(0).toUpperCase() + s.slice(1);
    s = s.replace(/^[^A-G]+/, '');
    s = s.replace(/rn/g, 'm').replace(/^([A-G][#b]?)M(?=aj)/, '$1m').replace(/maji(?=\d)/, 'maj');
    // コード名の後半で、数字によく似た文字を数字に戻す（GT・GZ → G7、Fmé → Fm6、S → 5、O → 0）
    s = s.replace(/^([A-G][#b]?)([^\/]*)(\/.*)?$/, (all, root, mid, bass) => root + mid.replace(/[TZr]/g, '7').replace(/[éèë]/g, '6').replace(/S/g, '5').replace(/O/g, '0') + (bass || ''));
    s = s.replace(/^C[cC]+/, 'C');          // 太字の C が「CcC」と読まれる
    s = s.replace(/^([A-G])\1+(?![a-z])/, '$1'); // 「EE/G#」のような二重読み
    if (!s) return null;
    if (CHORD.test(s)) return s;
    const t = s.replace(/[^A-Za-z0-9#\/+\-()]/g, '');
    if (CHORD.test(t)) return t;
    // 分数コードの「/」が消えた読み誤り（GA → G/A）
    const sl = /^([A-G][#b]?)([A-G][#b]?)$/.exec(t);
    if (sl) return sl[1] + '/' + sl[2];
    // 末尾に余計な文字が付いた読み誤り（Ge → G など）は 2 文字まで削って試す
    for (let k = 1; k <= 2 && t.length - k >= 1; k++) if (CHORD.test(t.slice(0, -k))) return t.slice(0, -k);
    return null;
  }
  SH.fixChord = fixChord;
  const isCleanChord = tok => CHORD.test(norm(tok).replace(/[_~.,'"`]+$/, '').trim());
  const isNC = tok => /^N\.?C\.?$/i.test(norm(tok).trim());

  /** 「x2」「×2」「(×2)」などから繰り返し回数を取る */
  function repeatOf(tok) {
    const m = /^[(（]?\s*[x×X✕]\s*(\d)\s*[)）]?$|^[(（]?(\d)\s*[x×X✕][)）]?$/.exec(norm(tok).replace(/\s+/g, ''));
    return m ? +(m[1] || m[2]) : 0;
  }
  const isNoise = t => /^[_\-–—~"”“'’`.,。、・|｜:;*+†‡]+$/.test(norm(t));

  const CHORD_G = /[A-G][#b]?(?:maj|min|dim|aug|sus|add|omit|M|m|[#b+\-]?\d+|\+|-|°|ø|\(|\)|,)*(?:\/[A-G][#b]?)?/g;
  /** くっついて読まれたコード（「Em/GF」→ Em/G・F、「CGAmF」→ C・G・Am・F）を分ける。分けられなければ null */
  function splitMerged(t) {
    if (CJK.test(t) || CHORD.test(t)) return null;
    const parts = t.match(CHORD_G);
    if (!parts || parts.length < 2 || parts.join('') !== t) return null;
    if (parts.length === 2 && parts[0].length === 1 && parts[1][0] === parts[0]) return null; // 「EE/G#」は二重読み（E/G#）
    return parts;
  }

  /**
   * 「CcC_G」のように下線でつながった語や、くっついたコードを分ける（位置は文字ごとの箱、なければ文字数で按分）。
   * 音名 2 つだけの語（「FG」「GA」）は、「F G」の空白が消えたのか「G/A」の斜線が消えたのか文字だけでは決められない。
   * 画像の画素（inkFine）で、2 文字の間にはっきりした隙間があれば 2 つのコード、なければ分数コードとする
   */
  function splitWords(words, line) {
    const out = [];
    const fine = (line && line.inkFine) || null, lh = line ? Math.max(1, line.bbox.y1 - line.bbox.y0) : 0;
    for (const w of words) {
      let parts = norm(w.text).split(/_+/).filter(Boolean);
      if (parts.length === 1) {
        const sp = splitMerged(parts[0].replace(/[~.,'"`]+$/, ''));
        if (sp && sp.length === 2 && sp[0].length === 1 && sp[1].length === 1) {
          const rs = fine ? fine.filter(r => r[1] > w.bbox.x0 - 1 && r[0] < w.bbox.x1 + 1) : [];
          if (rs.length === 2 && rs[1][0] - rs[0][1] >= 0.18 * lh) {
            out.push({ ...w, text: sp[0], split: true, weakSplit: true, bbox: { ...w.bbox, x0: rs[0][0], x1: rs[0][1] }, symbols: [] });
            out.push({ ...w, text: sp[1], split: true, weakSplit: true, bbox: { ...w.bbox, x0: rs[1][0], x1: rs[1][1] }, symbols: [] });
            continue;
          }
        } else if (sp) parts = sp;
      }
      if (parts.length <= 1 || CJK.test(w.text)) { out.push(w); continue; }
      const raw = norm(w.text), total = raw.length, wd = (w.bbox.x1 - w.bbox.x0) / total;
      const weakSplit = parts.every(x => x.length === 1); // 「GED」のような 1 文字ずつの連結は、ボタンなどの読み違いでも起きる
      const syms = (w.symbols || []).length === total ? w.symbols : null;
      let off = 0;
      for (const p of parts) {
        const at = raw.indexOf(p, off); off = at + p.length;
        const bb = syms ? { x0: Math.min(...syms.slice(at, at + p.length).map(x => x.bbox.x0)), x1: Math.max(...syms.slice(at, at + p.length).map(x => x.bbox.x1)) }
          : { x0: w.bbox.x0 + at * wd, x1: w.bbox.x0 + (at + p.length) * wd };
        out.push({ ...w, text: p, split: true, weakSplit, bbox: { ...w.bbox, ...bb }, symbols: [] });
      }
    }
    return out;
  }

  /** 行の種類を判定する */
  function classify(line) {
    const words = splitWords(line.words.filter(w => w.text && w.text.trim() && !isNoise(w.text) && !SITEWORD.test(norm(w.text))), line);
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
    let chords = [], rep = 0, other = 0, unknown = [], cjk1 = 0, cjkLong = 0, clean = 0, cleanLong = 0;
    for (const w of words) {
      const r = repeatOf(w.text);
      if (r) { rep = r; continue; }
      if (isNC(w.text)) { chords.push({ name: 'N.C.', x: w.bbox.x0, x1: w.bbox.x1, nc: true }); clean++; cleanLong++; continue; }
      if (/^([\/%]|\|+|-)$/.test(norm(w.text))) continue;
      // 下の歌詞の 1 文字が紛れ込むことがある（「Dm7 G て C」など）
      if (CJK.test(w.text)) { if ([...norm(w.text)].length === 1) cjk1++; else cjkLong++; continue; }
      const c = fixChord(w.text);
      if (c) { chords.push({ name: c, x: w.bbox.x0, x1: w.bbox.x1 }); if (isCleanChord(w.text) && !w.weakSplit) { clean++; if (c.length >= 2) cleanLong++; } }
      else { other++; if (norm(w.text).replace(/[^A-Za-z0-9#]/g, '').length <= 4) unknown.push({ name: '?', x: w.bbox.x0, x1: w.bbox.x1 }); }
    }
    // コード行の条件：正しいコード名として読めた語が 1 つ以上あり（設定画面の「OFF」などを除く）、
    // 大半がコード。読めない短い語は [?] として残す
    const fewCjk = !cjkLong && cjk1 <= Math.floor(chords.length / 3);
    const enoughClean = clean >= 1 && (clean * 2 >= chords.length || chords.length >= 3);
    if (chords.length && fewCjk && enoughClean && (other <= Math.floor(chords.length / 4) || (other === unknown.length && other <= Math.ceil(chords.length / 2)))) {
      const all = chords.concat(other ? unknown : []).sort((a, b) => a.x - b.x);
      // strong：コード行だと言い切れる行（きれいなコード名が 2 つ以上、または Dm7 のような 2 文字以上のコード名）。
      // 「A」「C」1 文字だけの行は、設定画面のアイコンなどの読み違いでも起きるので、単独では信用しない
      return { type: 'chords', chords: all, rep, clean, cleanLong, strong: (clean >= 2 || cleanLong >= 1) && (other === 0 || clean >= 3), allClean: clean === all.length };
    }
    return { type: 'text', words };
  }

  const weight = c => (c === ' ' ? 0.3 : CJK.test(c) || /[^\x00-\x7f]/.test(c) ? 1 : 0.55);
  const median = a => { if (!a.length) return NaN; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

  /** 歌詞行の両端に付いた雑音（ボタンの記号・「(6」など）を落とす */
  function trimEdgeJunk(words, em) {
    const ws = words.slice().sort((a, b) => a.bbox.x0 - b.bbox.x0);
    const cjkCount = ws.reduce((a, w) => a + [...norm(w.text)].filter(c => CJK.test(c)).length, 0);
    if (cjkCount < 3) return ws;
    const junk = w => !CJK.test(w.text) && [...norm(w.text).trim()].length <= 3;
    // 記号や数字だけの語は少しの隙間でも、英字は大きな隙間があるときだけ落とす
    const gapNeed = w => (/[A-Za-z]/.test(norm(w.text)) ? 1.2 : 0.4) * em;
    while (ws.length > 1 && junk(ws[ws.length - 1]) && ws[ws.length - 1].bbox.x0 - ws[ws.length - 2].bbox.x1 > gapNeed(ws[ws.length - 1])) ws.pop();
    while (ws.length > 1 && junk(ws[0]) && ws[1].bbox.x0 - ws[0].bbox.x1 > gapNeed(ws[0])) ws.shift();
    return ws;
  }

  /** 歌詞行の文字を並べ、OCR の文字ごとの箱（おおよその位置）を添える */
  function textItems(words) {
    const items = [];
    for (const w of words) {
      const syms = w.symbols && w.symbols.length ? w.symbols : [{ text: w.text, bbox: w.bbox }];
      syms.forEach((s, si) => {
        const t = norm(s.text);
        if (!t.trim() || isNoise(t)) return;
        const chars = [...t], wd = (s.bbox.x1 - s.bbox.x0) / chars.length;
        chars.forEach((c, i) => {
          // 英単語の間には空白を補う
          if (i === 0 && si === 0 && items.length && !CJK.test(c) && !CJK.test(items[items.length - 1].c) && items[items.length - 1].c !== ' ') items.push({ c: ' ', space: true });
          items.push({ c, x0: s.bbox.x0 + i * wd, x1: s.bbox.x0 + (i + 1) * wd });
        });
      });
    }
    items.forEach(it => { it.w = weight(it.c); });
    return items;
  }

  /**
   * 画像から測った「文字のまとまり（ink）」に文字を割り当て、文字の位置を求める。
   * まとまりの幅と文字数が合い、OCR のおおよその位置とも矛盾しない分け方を動的計画法で選ぶ
   */
  function layoutInk(items, ink, em) {
    const real = items.filter(it => !it.space);
    if (!real.length || !ink || !ink.length) return null;
    const L = real[0].x0 - 1.0 * em, R = real[real.length - 1].x1 + 1.0 * em;
    const runs = ink.filter(r => r[1] > L && r[0] < R);
    if (!runs.length) return null;
    const n = items.length, K = runs.length;
    const P = [0]; for (const it of items) P.push(P[P.length - 1] + it.w);
    // 文字 k が区間 r の外側（半文字以上）にあるか
    const outside = runs.map(r => { const o = [0]; items.forEach(it => o.push(o[o.length - 1] + (it.space ? 0 : ((it.x0 + it.x1) / 2 < r[0] - 0.6 * em || (it.x0 + it.x1) / 2 > r[1] + 0.6 * em) ? 1 : 0))); return o; });
    const cost = (r, i, j) => {
      const W = (runs[r][1] - runs[r][0]) / em;
      if (i === j) return 1.0 + 0.5 * W;                // 文字のない区間（ボタンなどの雑音）
      const dev = W - (P[j] - P[i]);
      return dev * dev + 0.5 * (outside[r][j] - outside[r][i]);
    };
    const INF = 1e18, dp = Array.from({ length: K + 1 }, () => new Float64Array(n + 1).fill(INF)), bk = Array.from({ length: K + 1 }, () => new Int32Array(n + 1));
    dp[0][0] = 0;
    for (let r = 1; r <= K; r++) for (let j = 0; j <= n; j++) for (let i = 0; i <= j; i++) {
      if (dp[r - 1][i] >= INF) continue;
      const v = dp[r - 1][i] + cost(r - 1, i, j);
      if (v < dp[r][j]) { dp[r][j] = v; bk[r][j] = i; }
    }
    const groups = []; let j = n;
    for (let r = K; r >= 1; r--) { const i = bk[r][j]; groups.unshift({ run: runs[r - 1], i, j }); j = i; }
    const chars = [], left = [], width = [];
    let prevEnd = null, prevC = null;
    for (const g of groups) {
      let i = g.i, jj = g.j;
      while (i < jj && items[i].space) i++;
      while (jj > i && items[jj - 1].space) jj--;
      if (i >= jj) continue;
      const tot = P[jj] - P[i], unit = (g.run[1] - g.run[0]) / tot;
      if (prevC !== null && !(CJK.test(prevC) && CJK.test(items[i].c))) { chars.push(' '); left.push(prevEnd); width.push(Math.max(1, g.run[0] - prevEnd)); }
      for (let k = i; k < jj; k++) { chars.push(items[k].c); left.push(g.run[0] + (P[k] - P[i]) * unit); width.push(items[k].w * unit); }
      prevEnd = g.run[1]; prevC = items[jj - 1].c;
    }
    return chars.length ? { chars, left, width } : null;
  }

  /** 画像の情報がないときの位置の求め方：行の両端の間を等間隔に（隙間は前後の端に合わせる） */
  function layoutPlain(items, em) {
    const real = items.filter(it => !it.space);
    if (!real.length) return { chars: [], left: [], width: [] };
    const runs = []; let cur = null;
    items.forEach((it, k) => {
      const prevReal = cur && cur.items.filter(x => !x.space).slice(-1)[0];
      if (!cur || (!it.space && prevReal && it.x0 - prevReal.x1 > 1.2 * em)) { cur = { items: [] }; runs.push(cur); }
      cur.items.push(it);
    });
    for (const r of runs) { let p = 0; for (const it of r.items) { it.pos = p; p += it.w; } r.len = p; }
    const x0 = real[0].x0, x1 = real[real.length - 1].x1, tot = runs.reduce((a, r) => a + r.len, 0);
    let rs = runs;
    if (runs.length > 1 && (x1 - x0) - tot * em < 0.7 * em) {
      const merged = { items: [] }; let p = 0;
      runs.forEach(r => r.items.forEach(it => { it.pos = p; p += it.w; merged.items.push(it); }));
      merged.len = p; rs = [merged];
    }
    const chars = [], left = [], width = [], n = rs.length;
    rs.forEach((r, ri) => {
      let a, unit = em;
      if (n === 1) { a = x0; unit = (x1 - x0) / r.len; }
      else if (ri === 0) a = x0;
      else if (ri === n - 1) a = x1 - r.len * em;
      else { const rr = r.items.filter(it => !it.space); a = median(rr.map(it => (it.x0 + it.x1) / 2 - (it.pos + it.w / 2) * em)); }
      if (ri > 0) {
        const pa = rs[ri - 1].items[rs[ri - 1].items.length - 1].c, pb = r.items[0].c;
        if (!(CJK.test(pa) && CJK.test(pb))) { chars.push(' '); left.push(rs[ri - 1].end); width.push(Math.max(1, a - rs[ri - 1].end)); }
      }
      for (const it of r.items) { chars.push(it.c); left.push(a + it.pos * unit); width.push(it.w * unit); }
      r.end = a + r.len * unit;
    });
    return { chars, left, width };
  }

  function layoutText(line, em) {
    // 行の端の雑音を落としたあとの語（cls.words）を使う
    const items = textItems(line.cls ? line.cls.words : line.words);
    return layoutInk(items, line.ink, em) || layoutPlain(items, em);
  }

  // コードを文字の上に置く流儀：left（コードの左端＝文字の左端）、right（右端どうし）、center
  const CONV = ['left', 'right', 'center'];
  function nearest(ch, lay, conv) {
    const { chars, left, width } = lay;
    const cx = conv === 'left' ? ch.x : conv === 'right' ? ch.x1 : (ch.x + ch.x1) / 2;
    let bi = -1, bd = Infinity;
    for (let i = 0; i < chars.length; i++) {
      if (chars[i] === ' ') continue;
      const t = conv === 'left' ? left[i] : conv === 'right' ? left[i] + width[i] : left[i] + width[i] / 2;
      const d = Math.abs(cx - t);
      if (d < bd) { bd = d; bi = i; }
    }
    return { i: bi, d: bd };
  }

  /** コード行と歌詞行を重ねて「[C]歌詞」にする */
  function mergeLine(chords, lay, conv, em) {
    const { chars, left, width } = lay;
    const at = new Map(), tail = [];
    let lastI = -1; for (let i = chars.length - 1; i >= 0; i--) if (chars[i] !== ' ') { lastI = i; break; }
    const lastRight = lastI >= 0 ? left[lastI] + width[lastI] : -Infinity;
    for (const ch of chords) {
      // 歌詞の終わりより先にあるコードは行末に
      const beyond = conv === 'left' ? ch.x > lastRight - 0.3 * em : conv === 'right' ? ch.x1 > lastRight + 0.6 * em : (ch.x + ch.x1) / 2 > lastRight + 0.3 * em;
      const nr = nearest(ch, lay, conv);
      // 歌詞の終わりよりずっと右にある読めない語は、画面のボタンなどの雑音として捨てる
      if (ch.name === '?' && ch.x > lastRight + 1.5 * em) continue;
      if (nr.i < 0 || beyond) { tail.push(ch.name); continue; }
      if (!at.has(nr.i)) at.set(nr.i, []);
      at.get(nr.i).push(ch.name);
    }
    let out = '';
    chars.forEach((c, i) => { if (at.has(i)) out += at.get(i).map(n => '[' + n + ']').join(''); out += c; });
    out += tail.map(n => '[' + n + ']').join('');
    return out.replace(/\s+$/, '');
  }

  const SITEWORD = /ufret|chordwiki|ultimate-?guitar|https?:|www\.|\.jp$|\.com$/i;
  function cleanText(words) {
    const parts = [];
    for (const w of words) {
      const t = norm(w.text).trim();
      if (!t || isNoise(t) || SITEWORD.test(t)) continue;
      if (parts.length && !(CJK.test(parts[parts.length - 1].slice(-1)) && CJK.test(t[0]))) parts.push(' ');
      parts.push(t);
    }
    return parts.join('').replace(/\s+/g, ' ').trim();
  }

  /** 1 枚目から曲名・歌手・カポ・キーを拾う（UI の言葉を含む行は使わない） */
  function readMeta(lines, meta) {
    const texts = lines.filter(l => l.cls.type === 'text');
    for (const l of texts) {
      const t = norm(cleanText(l.cls.words));
      const cp = /(capo|カポ)\s*[:：]?\s*(\d+)/i.exec(t);
      if (cp) meta.capo = +cp[2]; else if (/no\s*capo|カポ\s*[:：]?\s*なし/i.test(t)) meta.capo = 0;
      const ky = /(key|キー)\s*[:：]\s*([A-G][#b]?m?)/i.exec(t);
      if (ky) meta.key = ky[2];
      // 「作詞：○○　作曲：○○」の表示（歌詞サイトやコード譜サイトの、曲名の近くにある）
      if (/作詞|作曲/.test(t) && l.conf > 50) { const c = SH.parseCredits(t); for (const k of ['lyricist', 'composer']) if (c[k] && !meta[k] && c[k].length <= 40) meta[k] = c[k]; }
    }
    const stripMeta = t => t.replace(/\s*(capo|カポ|key\s*[:：]|キー\s*[:：]|tuning|チューニング|原曲キー).*$/i, '').trim();
    const ok = l => { const t = stripMeta(cleanText(l.cls.words)); return l.conf > 50 && t.length >= 1 && !/[:：]/.test(t) && !UI.test(t) && !/^[\d\s.%?]+$/.test(t); };
    const titleLike = l => { const t = stripMeta(cleanText(l.cls.words)); return ok(l) && l.conf >= 60 && ([...t].filter(c => CJK.test(c)).length >= 2 || (t.match(/[A-Za-z]{3,}/g) || []).length >= 1); };
    const cand = texts.filter(titleLike).sort((a, b) => a.bbox.y0 - b.bbox.y0);
    if (!cand.length) return;
    meta.title = cleanText(cand[0].cls.words).replace(/\s*[☆★♡♥].*$/, '');
    const after = texts.filter(l => l.bbox.y0 > cand[0].bbox.y1 && l.bbox.y0 - cand[0].bbox.y1 < 3 * cand[0].h).sort((a, b) => a.bbox.y0 - b.bbox.y0).find(ok);
    if (after) {
      const a = cleanText(after.cls.words).replace(/\s*(capo|カポ|key\s*[:：]|キー\s*[:：]|tuning|チューニング|原曲キー).*$/i, '').replace(/\s*[☆★♡♥].*$/, '').trim();
      // かな 1 文字や記号だけのものは読み違いとみなして使わない（間違った歌手名を書くより空のほうがよい）
      if (a && !/^[\u3040-\u30ff]$/.test(a) && /[\u3040-\u30ff\u3400-\u9fffA-Za-z]/.test(a) && after.conf >= 60) meta.artist = a;
    }
  }

  // 歌詞のページで、歌詞でない行（作詞・作曲の表示やサイトの文字）
  const CREDIT = /作詞|作曲|編曲|ログイン|会員|検索|メニュー|お気に入り|広告|ランキング|シェア|ツイート|コピー|歌ネット|j-?lyric|うたまっぷ|jasrac|無断|©|[:：]/i;
  /**
   * 歌詞だけのページ（歌詞サイトのスクショなど。コード行がない）：同じ大きさの文字で続く、いちばん長いまとまりを歌詞として読む。
   * 曲名・ボタン・広告などは、文字の大きさが違うか、離れているので入らない
   * @returns {{first:number, items:object[]}|null}
   */
  function lyricsPage(lines, H) {
    const cand = lines.map(l => {
      if (l.cls.type === 'section') return { sec: true };
      if (l.cls.type !== 'text' && l.cls.type !== 'chords') return null;
      const t = l.cls.type === 'text' ? cleanText(l.cls.words) : norm(l.text || '').trim();
      const letters = [...t].filter(c => CJK.test(c) || /[A-Za-z]/.test(c)).length;
      return !t || letters < 2 || l.conf < 40 || CREDIT.test(t) || SITEWORD.test(t) ? null : { t };
    });
    const hs = lines.filter((l, i) => cand[i] && !cand[i].sec).map(l => l.h);
    if (hs.length < 4) return null;
    const hM = median(hs), ok = i => cand[i] && (cand[i].sec || (lines[i].h >= 0.7 * hM && lines[i].h <= 1.45 * hM));
    let best = null, cur = null;
    for (let i = 0; i < lines.length; i++) {
      if (!ok(i)) continue;
      if (cur && lines[i].bbox.y0 - lines[cur.end].bbox.y1 < 4 * hM) cur.end = i; else cur = { start: i, end: i, n: 0 };
      if (!cand[i].sec) cur.n++;
      if (!best || cur.n > best.n) best = { ...cur };
    }
    if (!best || best.n < 4) return null;
    const idx = []; for (let i = best.start; i <= best.end; i++) if (ok(i)) idx.push(i);
    const gaps = []; for (let k = 1; k < idx.length; k++) gaps.push(lines[idx[k]].bbox.y0 - lines[idx[k - 1]].bbox.y1);
    const usual = median(gaps.filter(g => g > 0)) || 0;
    const items = idx.map((i, k) => {
      const l = lines[i], prev = k ? lines[idx[k - 1]] : null;
      const para = !!prev && l.bbox.y0 - prev.bbox.y1 > Math.max(1.4 * Math.max(l.h, prev.h), 1.7 * usual);
      const base = { y: l.bbox.y0, yRel: l.bbox.y0 / H, para };
      return cand[i].sec ? { kind: 'section', text: l.cls.label, ...base } : { kind: 'lyric', text: cand[i].t, ...base };
    });
    return { first: best.start, items };
  }

  /** 1 ページ（スクショ 1 枚）を譜面の行に。lyricsMode：コード行のないページを、歌詞のページとして読む */
  function pageToItems(page, isFirst, meta, lyricsMode) {
    // 暗い地に明るい文字の行（サイトのヘッダーや色付きのボタン）は、譜面でも曲名でもないので使わない
    const Hpx = page.H || 0;
    const lines = page.lines.filter(l => !l.dark && !(Hpx && l.bbox.y1 >= Hpx * 0.994)).map(l => ({ ...l, cls: classify(l), h: l.bbox.y1 - l.bbox.y0 })).sort((a, b) => a.bbox.y0 - b.bbox.y0);
    const H = page.H || Math.max(1, ...lines.map(l => l.bbox.y1));
    // 譜面のページか：確かなコード行が 2 行以上あること（1 行だけなら、確かなコード名が 3 つ以上並び、
    // 2 文字以上のコード名を含むか、すぐ下に歌詞があること）。
    // 設定画面など譜面でないスクショは、曲名などを拾うだけで本文には使わない
    const strongIdx = []; lines.forEach((l, i) => { if (l.cls.type === 'chords' && l.cls.strong) strongIdx.push(i); });
    const lyricBelow = i => { const n = lines[i + 1]; return !!n && n.cls.type === 'text' && n.bbox.y0 - lines[i].bbox.y1 < 1.6 * lines[i].h && [...norm(n.text)].filter(c => CJK.test(c) || /[A-Za-z]/.test(c)).length >= 4; };
    const isScore = strongIdx.length >= 2 || (strongIdx.length === 1 && lines[strongIdx[0]].cls.clean >= 3 && (lines[strongIdx[0]].cls.cleanLong >= 1 || lyricBelow(strongIdx[0])));
    if (!isScore) {
      const ly = lyricsMode ? lyricsPage(lines, H) : null;
      if (ly) { if (isFirst) readMeta(lines.slice(0, ly.first), meta); return ly.items; }
      if (isFirst) readMeta(lines, meta);
      return [];
    }
    // 本文の範囲：最初の確かなコード行から、最後の確かなコード行（とその直下の歌詞）まで。
    // その外側は、すぐ隣に続く見出し・きれいなコード行だけを加える（画面上部や下部の UI の文字を入れない）
    const hRef = median(strongIdx.map(i => lines[i].h)) || 30;
    const near = (a, b) => lines[b].bbox.y0 - lines[a].bbox.y1 < 4 * hRef;
    const pairedBelow = i => lines[i + 1] && lines[i + 1].cls.type === 'text' && lines[i].cls.type === 'chords' && lines[i + 1].bbox.y0 - lines[i].bbox.y1 < 1.6 * lines[i].h;
    let first = strongIdx[0], end = strongIdx[strongIdx.length - 1];
    if (pairedBelow(end)) end++;
    for (;;) { // 上へ
      const p = first - 1;
      if (p >= 0 && near(p, first) && (lines[p].cls.type === 'section' || (lines[p].cls.type === 'chords' && lines[p].cls.allClean))) { first = p; continue; }
      if (p >= 1 && lines[p].cls.type === 'text' && lines[p - 1].cls.type === 'chords' && lines[p - 1].cls.allClean && pairedBelow(p - 1) && near(p, first)) { first = p - 1; continue; }
      break;
    }
    for (;;) { // 下へ
      const n = end + 1;
      if (n < lines.length && near(end, n) && lines[n].cls.type === 'chords' && lines[n].cls.allClean) { end = pairedBelow(n) ? n + 1 : n; continue; }
      break;
    }
    if (isFirst) readMeta(lines.slice(0, first), meta);
    const body = lines.slice(first, end + 1);
    // 1 文字の幅（em）：画像から測った文字のまとまりの幅の合計 ÷ 文字数の、行ごとの中央値。
    // 行の枠の高さはボタンが重なると大きく狂うので使わない（文字の箱の高さ→行の高さは予備）
    const texts = body.filter(l => l.cls.type === 'text');
    const em = (() => {
      const v = [];
      for (const l of texts) {
        const items = textItems(l.cls.words).filter(it => !it.space);
        const nC = items.filter(it => CJK.test(it.c)).length;
        if (nC < 4 || !l.ink || !l.ink.length) continue;
        const pad = Math.max(8, items[0].x1 - items[0].x0);
        const L = items[0].x0 - pad, R = items[items.length - 1].x1 + pad;
        const wsum = l.ink.filter(r => r[1] > L && r[0] < R).reduce((a, r) => a + r[1] - r[0], 0);
        const wt = items.reduce((a, it) => a + it.w, 0);
        if (wsum > 0 && wt > 0) v.push(wsum / wt);
      }
      if (v.length) return median(v);
      const sh = texts.flatMap(l => l.cls.words.flatMap(w => w.symbols || [])).filter(s => CJK.test(s.text)).map(s => s.bbox.y1 - s.bbox.y0);
      if (sh.length >= 5) return median(sh) / 0.88;
      return (median(texts.map(l => l.h)) || 30) / 0.92;
    })();
    texts.forEach(l => { l.cls.words = trimEdgeJunk(l.cls.words, em); });
    // コード行と歌詞行の組を先に作り、コードの置き方の流儀をページ単位で決める
    const pairs = [];
    for (let i = 0; i < body.length; i++) {
      const l = body[i], nx = body[i + 1];
      if (l.cls.type === 'chords' && nx && nx.cls.type === 'text' && nx.bbox.y0 - l.bbox.y1 < 1.6 * l.h) pairs.push({ i, lay: layoutText(nx, em), chords: l.cls.chords });
    }
    const score = {}; CONV.forEach(c => { score[c] = 0; });
    for (const p of pairs) for (const ch of p.chords) {
      if (!p.lay.chars.length) continue;
      for (const c of CONV) score[c] += Math.min(1.5, nearest(ch, p.lay, c).d / em);
    }
    const conv = pairs.length ? CONV.slice().sort((a, b) => score[a] - score[b])[0] : 'left';
    const pairAt = new Map(pairs.map(p => [p.i, p]));
    // 段落の区切り：そのページの普段の行間よりはっきり広いところ（行間の広いサイトでも空行だらけにしない）
    const gaps = []; for (let i = 1; i < body.length; i++) if (!(pairAt.has(i - 1))) gaps.push(body[i].bbox.y0 - body[i - 1].bbox.y1);
    const usual = median(gaps.filter(g => g > 0)) || 0;
    const items = [];
    const hasCjkLyrics = texts.filter(l => CJK.test(l.text)).length * 2 >= texts.length;
    for (let i = 0; i < body.length; i++) {
      const l = body[i], prev = body[i - 1];
      const gapBefore = prev ? l.bbox.y0 - prev.bbox.y1 : 0;
      const para = prev && gapBefore > Math.max(1.4 * Math.max(l.h, prev.h), 1.7 * usual);
      const base = { y: l.bbox.y0, yRel: l.bbox.y0 / H, para };
      if (l.cls.type === 'section') { items.push({ kind: 'section', text: l.cls.label, ...base }); continue; }
      if (l.cls.type === 'chords') {
        const p = pairAt.get(i);
        if (p) {
          let text = mergeLine(p.chords, p.lay, conv, em), unread = false;
          if (hasCjkLyrics && !CJK.test(text.replace(/\[[^\]]*\]/g, ''))) { text = p.chords.map(c => '[' + c.name + ']').join('…') + '…'; unread = true; }
          items.push({ kind: 'lyric', text, unread, ...base }); i++;
        }
        else items.push({ kind: 'chords', text: l.cls.chords.map(c => '[' + c.name + ']').join(' ') + (l.cls.rep > 1 ? ' ×' + l.cls.rep : ''), ...base });
        continue;
      }
      if (l.cls.type === 'text') {
        const t = cleanText(l.cls.words);
        const letters = [...t].filter(c => CJK.test(c) || /[A-Za-z]/.test(c)).length;
        const junk = !t || UI.test(t) || letters < 2 || (hasCjkLyrics && !CJK.test(t) && t.length <= 12);
        if (!junk) items.push({ kind: 'lyric', text: t, ...base });
      }
    }
    items.conv = conv;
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
  /** 2 つの行が同じ行か（スクショの重なりの判定）。歌詞が似ているか、下端の帯などで歌詞が欠けていてもコードの並びが同じなら同じ行とみなす */
  function sameLine(a, b) {
    if (similar(a, b) >= 0.75) return true;
    const ch = t => (t.match(/\[[^\]]*\]/g) || []).join('');
    const ly = t => t.replace(/\[[^\]]*\]/g, '');
    const ca = ch(a), cb = ch(b);
    return ca === cb && (ca.match(/\[/g) || []).length >= 2 && similar(ly(a), ly(b)) >= 0.4;
  }

  // 画面の端からの近さ（上の固定ヘッダーや下の帯で欠けやすい）
  const safety = it => Math.min(it.yRel - 0.12, 0.88 - it.yRel);

  /** 複数ページをつなぐ（スクロールで重なった行は 1 回だけ。欠けていない版を採る） */
  function joinPages(pages) {
    let acc = [];
    pages.forEach((items, pi) => {
      if (!pi || !acc.length) { acc = acc.concat(items); return; }
      let best = null;
      for (let dropTail = 0; dropTail <= 2; dropTail++) {
        if (dropTail >= acc.length || (dropTail && !(acc[acc.length - dropTail].yRel > 0.7))) break;
        for (let skip = 0; skip <= 3; skip++) {
          if (skip && !(items[skip - 1] && items[skip - 1].yRel < 0.35)) break;
          const A = acc.slice(0, acc.length - dropTail);
          for (let m = Math.min(A.length, items.length - skip); m >= 1; m--) {
            let ok = true;
            for (let k = 0; k < m && ok; k++) ok = sameLine(A[A.length - m + k].text, items[skip + k].text);
            if (ok && (m >= 2 || items[skip].text.length >= 6)) { if (!best || m > best.m) best = { m, skip, dropTail }; break; }
          }
        }
      }
      if (best) {
        const A = acc.slice(0, acc.length - best.dropTail);
        // 重なった行は、画面の端から遠い（欠けていない）ほうを採る
        for (let k = 0; k < best.m; k++) {
          const a = A[A.length - best.m + k], b = items[best.skip + k];
          if (safety(b) > safety(a)) A[A.length - best.m + k] = { ...b, para: a.para };
        }
        acc = A.concat(items.slice(best.skip + best.m));
      } else acc = acc.concat(items);
    });
    return acc;
  }

  /**
   * 画像（下ごしらえ後のグレー、文字が濃い）から、1 行の「インクの区間（文字のまとまり）」を求める。
   * 縦の範囲は、明示（line.yr）＞日本語の文字の箱の中央値＞行の枠の順に決める（ボタンが重なって
   * 行の枠が縦に広がっても、上下の行の画素を拾わない）。
   * 1 文字幅（≒高さ/0.92）の 0.4 倍未満の隙間はつなぎ、0.15 倍未満の点は捨てる
   * @param {Uint8Array|Uint8ClampedArray} gray 1 画素 1 値（0〜255）
   */
  SH.lineInk = function (gray, W, H, line, fine) {
    const b = line.bbox;
    let y0 = b.y0, y1 = b.y1;
    const sy = line.words.flatMap(w => w.symbols || []).filter(s => CJK.test(s.text));
    if (line.yr) { y0 = line.yr[0]; y1 = line.yr[1]; }
    else if (sy.length >= 2) { y0 = median(sy.map(s => s.bbox.y0)); y1 = median(sy.map(s => s.bbox.y1)); }
    y0 = Math.max(0, Math.floor(y0)); y1 = Math.min(H, Math.ceil(y1));
    if (y1 <= y0) return [];
    const em = Math.max(1, (y1 - y0) / 0.92);
    const xa = Math.max(0, Math.floor(b.x0 - em)), xb = Math.min(W, Math.ceil(b.x1 + em));
    const runs = [];
    let start = -1;
    for (let x = xa; x <= xb; x++) {
      let ink = false;
      if (x < xb) for (let y = y0; y < y1; y++) if (gray[y * W + x] < 128) { ink = true; break; }
      if (ink && start < 0) start = x;
      else if (!ink && start >= 0) { runs.push([start, x]); start = -1; }
    }
    if (fine) return runs; // 文字 1 つずつの区間（つながない）
    const merged = [];
    for (const r of runs) { if (merged.length && r[0] - merged[merged.length - 1][1] < 0.4 * em) merged[merged.length - 1][1] = r[1]; else merged.push(r.slice()); }
    return merged.filter(r => r[1] - r[0] >= 0.15 * em);
  };

  /** 行の地が暗いか（暗い地に明るい文字＝ヘッダーや色付きボタン）。行の枠の中の画素の中央値で判定する */
  SH.lineDark = function (gray, W, H, line) {
    const b = line.bbox, x0 = Math.max(0, Math.floor(b.x0)), x1 = Math.min(W, Math.ceil(b.x1)), y0 = Math.max(0, Math.floor(b.y0)), y1 = Math.min(H, Math.ceil(b.y1));
    if (x1 <= x0 || y1 <= y0) return false;
    const hist = new Uint32Array(256); let n = 0;
    const sx = Math.max(1, Math.floor((x1 - x0) / 200)), sy = Math.max(1, Math.floor((y1 - y0) / 40));
    for (let y = y0; y < y1; y += sy) for (let x = x0; x < x1; x += sx) { hist[gray[y * W + x]]++; n++; }
    let acc = 0, med = 0; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc * 2 >= n) { med = v; break; } }
    return med < 100;
  };

  /** アプリから 1 ページ分の行に、画像から測った情報（ink・inkFine・dark）を添える */
  SH.annotate = function (page, gray) {
    const W = page.W, H = page.H;
    for (const l of page.lines) {
      l.dark = SH.lineDark(gray, W, H, l);
      l.ink = SH.lineInk(gray, W, H, l);
      l.inkFine = SH.lineInk(gray, W, H, l, true);
    }
    return page;
  };

  /**
   * 読み直したほうがよい歌詞行と、切り出す範囲を返す（日本語のみ・1 行の設定で読み直すため）。
   * 対象：読み取りの確からしさが低い行、日本語の中に英字の塊が混ざった行、ボタン等が重なって縦に広がった行。
   * コード行は対象外。範囲は、縦＝普段の行の高さ、横＝文字のまとまりから大きく離れた塊（ボタン）を除いた幅
   * @param {{lines:object[], W:number, H:number}} page
   * @param {(line:object)=>number[][]} inkOf 行のインクの区間を返す関数（[[x0,x1],…]）
   */
  SH.retryTargets = function (page, inkOf) {
    const lines = page.lines;
    const hs = lines.filter(l => CJK.test(l.text)).map(l => l.bbox.y1 - l.bbox.y0);
    const hTyp = median(hs) || 40;
    const cls = lines.map(l => classify(l));
    const nText = cls.filter(c => c.type === 'text').length, nCjk = lines.filter((l, i) => cls[i].type === 'text' && CJK.test(l.text)).length;
    const mostlyCjk = nCjk * 2 >= nText && nCjk >= 3;
    const out = [];
    lines.forEach((l, idx) => {
      const t = norm(l.text), h = l.bbox.y1 - l.bbox.y0;
      const cjk = [...t].filter(c => CJK.test(c)).length, latin = (t.match(/[A-Za-z]{2,}/g) || []).length;
      if (l.dark || cls[idx].type === 'chords') return;
      if (!cjk) {
        // 日本語の歌詞のページで、コード行のすぐ下にあるのに日本語が 1 文字もない行（歌詞がまるごと化けた跡）
        const below = mostlyCjk && latin > 0 && lines.some((u, j) => cls[j].type === 'chords' && cls[j].strong && l.bbox.y0 - u.bbox.y1 >= -0.3 * hTyp && l.bbox.y0 - u.bbox.y1 < 1.6 * hTyp);
        if (!below) return;
      }
      const tall = h > 1.6 * hTyp;
      // 日本語の行に英字を含む語が混ざる（「い5H」など、日本語が化けた跡）
      const mixed = cjk >= 3 && l.words.some(w => !CJK.test(w.text) && /[A-Za-z]/.test(norm(w.text)));
      // 画像には文字のまとまりがあるのに、読み取った文字がない（1 文字まるごと読み漏らした跡）
      const syms = l.words.flatMap(w => (w.symbols && w.symbols.length ? w.symbols : [w]));
      const gapInk = inkOf ? (inkOf(l) || []).some(r => r[1] - r[0] >= 0.5 * hTyp && r[0] < l.bbox.x1 && r[1] > l.bbox.x0 - 2 * hTyp &&
        r[0] < 0.8 * (page.W || 1e9) && !syms.some(s => { const c = (s.bbox.x0 + s.bbox.x1) / 2; return c >= r[0] - 0.2 * hTyp && c <= r[1] + 0.2 * hTyp; })) : false;
      if (!(l.conf < 70 || latin > 0 || tall || mixed || gapInk)) return;
      // 縦：日本語の文字の箱（3 つ以上あれば）から。なければ行の上端から普段の高さぶん
      const sy = l.words.flatMap(w => w.symbols || []).filter(s => CJK.test(s.text));
      // （ボタンが重なって行の枠が広がっていても、文字の箱は文字の位置にあるので、そちらを優先）
      let y0 = l.bbox.y0, y1 = l.bbox.y0 + hTyp;
      if (sy.length >= 2) { y0 = median(sy.map(s => s.bbox.y0)); y1 = median(sy.map(s => s.bbox.y1)); }
      const pad = 0.3 * hTyp;
      // 横：インクの区間を左から順につなぐ。画面の右端付近（幅の 8 割より右）に 3 文字ぶん以上離れて
      // ある塊（歯車などの浮いたボタン）の手前で止める（歌詞の中の大きな隙間では止めない）
      let x0 = l.bbox.x0, x1 = l.bbox.x1;
      const ink = (inkOf && inkOf({ ...l, yr: [y0, y1] })) || [];
      if (ink.length) {
        x0 = ink[0][0]; x1 = ink[0][1];
        for (let k = 1; k < ink.length; k++) { if (ink[k][0] - x1 > 3 * hTyp && ink[k][0] > 0.8 * (page.W || 1e9)) break; x1 = ink[k][1]; }
      }
      out.push({ index: idx, rect: { x0: Math.max(0, x0 - pad), y0: Math.max(0, y0 - pad), x1: Math.min(page.W || 1e9, x1 + pad), y1: Math.min(page.H || 1e9, y1 + pad) }, conf: l.conf });
    });
    return out;
  };

  /**
   * 読み直した結果で行を置き換える（切り出した範囲の左上を足して、元の画像の座標に戻す）。
   * 読み直しのほうが確からしく、日本語を含むときだけ置き換える
   * @returns {boolean} 置き換えたか
   */
  SH.applyRetry = function (line, data, rect, minGain) {
    const words = [];
    for (const b of data.blocks || []) for (const p of b.paragraphs) for (const ln of p.lines) for (const w of ln.words) words.push(w);
    const text = words.map(w => w.text).join(' ');
    const conf = data.confidence != null ? data.confidence : 0;
    // 日本語の文字数が減らず（歌詞を取りこぼさない）、確からしさが上がるか英字の化けが減ったときだけ採用
    const cjkN = t => [...norm(t)].filter(c => CJK.test(c)).length, latinN = t => (norm(t).match(/[A-Za-z]{2,}/g) || []).length;
    if (!CJK.test(text) || cjkN(text) < cjkN(line.text) - 1 || conf < 60) return false;
    if (!cjkN(line.text) && cjkN(text) >= 2) { /* 丸ごと化けていた行：採用 */ } else {
    // 日本語の行に混ざった、英字・数字・記号の語（「B®」「HA」「5H」など、日本語が化けた跡）の数
    // （行の端の雑音は別に落とすので、日本語の語にはさまれたものだけを数える）
    const junkN = t => {
      const ws = norm(t).split(/\s+/).filter(Boolean);
      const a = ws.findIndex(w => CJK.test(w)); let b = -1; for (let i = ws.length - 1; i >= 0; i--) if (CJK.test(ws[i])) { b = i; break; }
      return a < 0 ? 0 : ws.slice(a + 1, b).filter(w => !CJK.test(w) && /[A-Za-z0-9®©@#$%&*]/.test(w)).length;
    };
    const oc = line.conf || 0;
    const better = conf >= oc + (minGain == null ? 10 : minGain)
      || (latinN(text) < latinN(line.text) && cjkN(text) >= cjkN(line.text))
      || (junkN(text) < junkN(line.text) && cjkN(text) >= cjkN(line.text) && conf >= 50)
      || (cjkN(text) > cjkN(line.text) && conf >= oc - 10); // 読み漏らした文字を拾えた
    if (!better) return false;
    }
    const mv = bb => ({ x0: bb.x0 + rect.x0, x1: bb.x1 + rect.x0, y0: bb.y0 + rect.y0, y1: bb.y1 + rect.y0 });
    line.words = words.map(w => ({ text: w.text, conf: w.confidence, bbox: mv(w.bbox), symbols: (w.symbols || []).map(s => ({ text: s.text, bbox: mv(s.bbox) })) }));
    line.text = text; line.conf = conf;
    const xs0 = line.words.map(w => w.bbox.x0), xs1 = line.words.map(w => w.bbox.x1);
    line.bbox = { x0: Math.min(...xs0), x1: Math.max(...xs1), y0: Math.min(...line.words.map(w => w.bbox.y0)), y1: Math.max(...line.words.map(w => w.bbox.y1)) };
    line.retried = true;
    return true;
  };

  /**
   * @param {{lines:object[], W?:number, H?:number}[]} pages スクショごとの OCR 結果
   * @param {{join?:'overlap'|'concat'}} [opts] join：ページのつなぎ方。overlap（既定）＝スクロールして撮った
   *   重なりを 1 回分にまとめる。concat＝そのまま順につなぐ（PDF のページは重ならないので、こちらを使う）
   * @returns {{text:string, meta:object, items:object[], conv:string[]}}
   */
  SH.fromOcr = function (pages, opts) {
    const meta = { title: '', artist: '', capo: null, key: '', lyricist: '', composer: '' };
    let per = pages.map((p, i) => pageToItems(p, i === 0, meta));
    // どのページにもコード行がないとき：歌詞だけの材料（歌詞サイトのスクショなど）として読む
    if (per.every(x => !x.length)) {
      const m2 = { title: '', artist: '', capo: null, key: '', lyricist: '', composer: '' };
      const per2 = pages.map((p, i) => pageToItems(p, i === 0, m2, true));
      if (per2.some(x => x.length)) { per = per2; Object.assign(meta, m2); }
    }
    const chordSeq = t => (t.match(/\[[^\]]*\]/g) || []).join('');
    const items = opts && opts.join === 'concat' ? per.reduce((a, x, i) => {
      x = x.slice();
      // 印刷でページの境目にかかった行は、次のページに送られたうえで、前のページの下端にもコードの段だけが
      // 描かれることがある。同じコードの並びが「前のページの最後」と「次のページの最初」にあれば、前のほうを除く
      if (a.length && x.length) {
        const last = a[a.length - 1], first = x[0], cs = chordSeq(last.text);
        if (cs && cs === chordSeq(first.text) && last.yRel > 0.85 && first.yRel < 0.08 && (last.kind === 'chords' || last.text === first.text)) a = a.slice(0, -1);
      }
      if (i && x.length) x[0] = { ...x[0], para: true };
      return a.concat(x);
    }, []) : joinPages(per);
    const out = [];
    if (meta.title) out.push('{title:' + meta.title + '}');
    if (meta.artist) out.push('{subtitle:' + meta.artist + '}');
    if (SH.formatCredits(meta)) out.push('{comment:' + SH.formatCredits(meta) + '}');
    if (meta.key) out.push('{key:' + meta.key + '}');
    if (meta.capo) out.push('{comment:Capo ' + meta.capo + '}');
    items.forEach((it, i) => {
      if (it.kind === 'section') { if (out.length) out.push(''); out.push('{comment:' + it.text + '}'); return; }
      if (it.para && out.length && out[out.length - 1] !== '' && !(items[i - 1] && items[i - 1].kind === 'section')) out.push('');
      out.push(it.text);
    });
    return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n', meta, items, conv: per.map(p => p.conv || null) };
  };

  // ================================================================ テキストの譜面（コード行＋歌詞行）
  // コード行のすぐ下の歌詞行に、コードを文字位置（全角=2・半角=1）に合わせて差し込む。
  // 変換の手順は、最初の版（Artifact 版）の「譜面を変換」と同じ
  const cw = ch => { const c = ch.codePointAt(0); if (c >= 0xff61 && c <= 0xff9f) return 1; return c > 0xff ? 2 : 1; };
  const PCH = /^[A-G][#b♯♭]?(maj|min|dim|aug|sus|add|m|M|[#b♯♭]\d+|\d|\+|-|°|ø|\(|\))*(\/[A-G][#b♯♭]?)?$/;
  const PMISC = /^[\/|｜()（）×xX＊*\d~〜・.。、適当回繰り返し]+$/;
  function ptokens(line) { const out = []; let col = 0, cur = '', start = 0; for (const ch of line) { if (/\s/.test(ch)) { if (cur) { out.push({ t: cur, col: start }); cur = ''; } } else { if (!cur) start = col; cur += ch; } col += cw(ch); } if (cur) out.push({ t: cur, col: start }); return out; }
  function isChordLine(line) { const tk = ptokens(line); if (!tk.length) return false; let n = 0; for (const k of tk) { const t = norm(k.t); if (PCH.test(t)) n++; else if (!PMISC.test(t)) return false; } return n > 0; }
  const pfmt = k => { const t = norm(k.t); return PCH.test(t) ? '[' + t + ']' : t; };
  function pmerge(cl, ly) { const tk = ptokens(cl); const chars = [...ly.replace(/\s+$/, '')]; let out = '', col = 0, i = 0; for (const ch of chars) { while (i < tk.length && tk[i].col <= col) { out += pfmt(tk[i]); i++; } out += ch; col += cw(ch); } while (i < tk.length) { out += pfmt(tk[i]); i++; } return out; }
  const plines = text => String(text == null ? '' : text).replace(/\r/g, '').split('\n').map(l => l.replace(/[ ​]/g, ' '));

  /** コード行（コード名だけの行）＋歌詞行の形で書かれた行があるか */
  SH.hasChordLines = text => plines(text).some(isChordLine);

  /** 「[Verse 1]」「【サビ】」「バース」のような、見出しだけの行（括弧はあってもなくてもよい）なら見出しの名前を返す */
  function sectionOf(line) {
    const m = /^[\[【]\s*([^\]】]+?)\s*[\]】]$/.exec(norm(line).trim());
    const label = m ? m[1] : norm(line).trim().replace(/[:：]$/, '').trim();
    return label && SECTION.test(label) ? label : null;
  }
  /**
   * コード行＋歌詞行の譜面を ChordWiki の書式（[C]歌詞）にする。
   * すでに [C]歌詞 の形の行や {title:…} などの行は、そのまま残す（コード行を重ねて差し込まない）。
   * 見出しだけの行（[Verse 1]・[Chorus]・【サビ】・バース など）は、コードや歌詞と取り違えないよう {comment:…} にする
   */
  SH.fromPlain = function (text) {
    const L = plines(text), out = [];
    for (let i = 0; i < L.length; i++) {
      const l = L[i];
      if (!l.trim()) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
      const sec = sectionOf(l);
      if (sec) { out.push('{comment:' + sec + '}'); continue; }
      if (isChordLine(l)) {
        const nx = L[i + 1];
        const lyric = nx !== undefined && nx.trim() && !isChordLine(nx) && !/[\[【{]/.test(nx);
        if (lyric) { out.push(pmerge(l, nx)); i++; } else out.push(ptokens(l).map(pfmt).join(' '));
      }
      else out.push(l.trim());
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  };

  // ================================================================ 曲の情報（曲名・歌手・キー・カポ）と移調
  const DIRECTIVE = /^\{\s*([a-z_]+)\s*:\s*(.*?)\s*\}$/i;
  /** 行が曲の情報なら { k:'title'|'artist'|'key'|'capo', v } を返す */
  // ---- 作詞・作曲・年（{comment:作詞：A　作曲：B（2010年）} の形で譜面に書く）
  const CREDIT_LABEL = /(作詞\s*[・･\/&＆]?\s*作曲|作詞|作曲|編曲)\s*[:：]?\s*/g;
  const YEAR = /((?:19|20)\d{2})\s*年/;
  /** 「作詞：A　作曲：B（2010年）」「作詞・作曲：A」「2010年」のような文字列かどうか */
  SH.isCredit = v => /^\s*(作詞|作曲)/.test(norm(String(v || ''))) || /^\s*[（(]?\s*(19|20)\d{2}\s*年\s*[)）]?\s*$/.test(norm(String(v || '')));
  /** 作詞・作曲・年を読む（「編曲」は読み飛ばす） */
  SH.parseCredits = function (t) {
    const text = norm(String(t || '')).replace(/\s+/g, ' ').trim(), out = { lyricist: '', composer: '', year: '' };
    const y = YEAR.exec(text) || /[（(]\s*((?:19|20)\d{2})\s*[)）]/.exec(text);
    if (y) out.year = y[1];
    const marks = []; let m;
    CREDIT_LABEL.lastIndex = 0;
    while ((m = CREDIT_LABEL.exec(text))) marks.push({ label: m[1].replace(/\s+/g, ''), from: m.index, to: CREDIT_LABEL.lastIndex });
    marks.forEach((k, i) => {
      let v = text.slice(k.to, i + 1 < marks.length ? marks[i + 1].from : text.length);
      v = v.replace(/[（(]\s*(?:19|20)\d{2}\s*年?\s*[)）]/g, '').replace(/(?:19|20)\d{2}\s*年.*$/, '').replace(/^[\s:：\/／・,、]+|[\s:：\/／・,、|｜]+$/g, '').trim();
      if (!v) return;
      if (/作詞.*作曲/.test(k.label)) { if (!out.lyricist) out.lyricist = v; if (!out.composer) out.composer = v; }
      else if (k.label === '作詞') { if (!out.lyricist) out.lyricist = v; }
      else if (k.label === '作曲') { if (!out.composer) out.composer = v; }
    });
    return out;
  };
  /** 作詞・作曲・年を、譜面に書く 1 行の形にする（どれもなければ空） */
  SH.formatCredits = function (c) {
    const ly = String(c && c.lyricist || '').trim(), co = String(c && c.composer || '').trim(), yr = (/(19|20)\d{2}/.exec(norm(String(c && c.year || ''))) || [''])[0];
    const who = ly && co ? (ly === co ? '作詞・作曲：' + ly : '作詞：' + ly + '　作曲：' + co) : ly ? '作詞：' + ly : co ? '作曲：' + co : '';
    return who ? who + (yr ? '（' + yr + '年）' : '') : yr ? yr + '年' : '';
  };

  function metaOf(line) {
    const d = DIRECTIVE.exec(String(line).trim());
    if (!d) return null;
    const k = d[1].toLowerCase(), v = d[2];
    if (k === 'title' || k === 't') return { k: 'title', v };
    if (k === 'subtitle' || k === 'st') return { k: 'artist', v };
    if (k === 'key') return { k: 'key', v };
    if (k === 'comment' || k === 'c') {
      const cp = /(?:capo|カポ)\s*[:：]?\s*(\d+)/i.exec(norm(v));
      if (cp) return { k: 'capo', v: cp[1] };
      const dn = /^半音\s*(\d+)\s*下げ$/.exec(norm(v).trim());
      if (dn) return { k: 'tune', v: dn[1] };
      if (SH.isCredit(v)) return { k: 'credit', v };
    }
    return null;
  }
  /** 譜面に書いてある曲の情報を読む */
  SH.readMetaText = function (text) {
    const m = { title: '', artist: '', key: '', capo: '', lyricist: '', composer: '', year: '' };
    for (const line of plines(text)) {
      const x = metaOf(line);
      if (x && x.k === 'credit') { const c = SH.parseCredits(x.v); for (const k of ['lyricist', 'composer', 'year']) if (!m[k]) m[k] = c[k]; }
      else if (x && x.k in m && !m[x.k]) m[x.k] = x.v;
    }
    return m;
  };
  /**
   * 曲の情報を差し替えた譜面を返す。空の項目は、譜面に書いてあるものをそのまま使う。
   * 何も指定がなければ、譜面には手を付けない。
   * 作詞・作曲・年は、{comment:作詞：A　作曲：B（2010年）} の 1 行にまとめて、アーティストの下に書く
   * @param {string} text
   * @param {{title?:string, artist?:string, key?:string, capo?:string|number, lyricist?:string, composer?:string, year?:string|number}} f
   */
  SH.withMeta = function (text, f) {
    f = f || {};
    const val = k => (f[k] == null ? '' : norm(String(f[k])).trim());
    const NAMES = ['title', 'artist', 'lyricist', 'composer'];
    if (!['title', 'artist', 'key', 'capo', 'lyricist', 'composer', 'year'].some(val)) return text;
    const cur = { title: '', artist: '', key: '', capo: '', lyricist: '', composer: '', year: '' }, body = [];
    for (const line of plines(text)) {
      const x = metaOf(line);
      if (x && x.k === 'credit') { const c = SH.parseCredits(x.v); for (const k of ['lyricist', 'composer', 'year']) if (!cur[k]) cur[k] = c[k]; continue; }
      if (x && x.k in cur) { if (!cur[x.k]) cur[x.k] = x.v; continue; }
      body.push(line);
    }
    for (const k of Object.keys(cur)) if (val(k)) cur[k] = NAMES.includes(k) ? String(f[k]).trim() : val(k);
    const head = [], credit = SH.formatCredits(cur);
    if (cur.title) head.push('{title:' + cur.title + '}');
    if (cur.artist) head.push('{subtitle:' + cur.artist + '}');
    if (credit) head.push('{comment:' + credit + '}');
    if (cur.key) head.push('{key:' + cur.key + '}');
    if (parseInt(cur.capo, 10) > 0) head.push('{comment:Capo ' + parseInt(cur.capo, 10) + '}');
    const rest = body.join('\n').replace(/^\n+/, '');
    return (head.length ? head.join('\n') + '\n\n' : '') + rest;
  };

  const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const PITCH = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
  function shiftName(name, n) {
    const tp = x => { const i = PITCH[x]; return i === undefined ? x : FLAT[(i + n + 120) % 12]; };
    return name.replace(/^([A-G][#b]?)/, m => tp(m)).replace(/\/([A-G][#b]?)$/, (m, r) => '/' + tp(r));
  }
  /**
   * 譜面のコードを n 半音上げる（フラット表記）。キーも移し、カポ（半音下げ）の行は外す。
   * 「原曲キーで出力する」用：カポ n の形で書かれた譜面を、実際に鳴っている高さの名前にする
   */
  SH.transpose = function (text, n) {
    n = ((Math.round(n) % 12) + 12) % 12;
    if (!n) return text;
    const out = [];
    for (const line of String(text).replace(/\r/g, '').split('\n')) {
      const x = metaOf(line);
      if (x && (x.k === 'capo' || x.k === 'tune')) continue;
      if (x && x.k === 'key') { out.push('{key:' + shiftName(norm(x.v), n) + '}'); continue; }
      if (DIRECTIVE.test(line.trim())) { out.push(line); continue; }
      out.push(line.replace(/\[([^\]]+)\]/g, (all, c) => { const t = norm(c).trim(); return CHORD.test(t) || PCH.test(t) ? '[' + shiftName(t, n) + ']' : all; }));
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
  };

  // ================================================================ PDF の文字情報
  /**
   * PDF から取り出した文字（文字のまとまりと位置）を、スクショの読み取り結果と同じ形のページにする。
   * こうしておくと、コード行と歌詞行の組み合わせ・コードの位置合わせ・曲名の読み取りに、スクショと同じ手順が使える。
   * 文字の位置は PDF に書いてあるものなので、スクショより正確に合う。
   * 2 段組のページは、左の段・右の段の順に分ける
   * @param {{str:string, x:number, y:number, w:number, h:number}[]} runs
   *   x＝左端、y＝文字の下の線（ベースライン。ページの上端が 0）、w＝幅、h＝文字の大きさ
   * @param {number} W ページの幅
   * @param {number} H ページの高さ
   * @returns {{W:number, H:number, lines:object[]}[]}
   */
  SH.pagesFromPdfText = function (runs, W, H) {
    // 同じ文字を少しずらして 2 度描いた太字（擬似ボールド）は 1 回分にする
    const seen = [], rs = [];
    for (const r of runs || []) {
      const str = String(r.str == null ? '' : r.str);
      if (!str.trim() || !(r.h > 0)) continue;
      if (seen.some(q => q.str === str && Math.abs(q.x - r.x) < 0.12 * r.h && Math.abs(q.y - r.y) < 0.12 * r.h)) continue;
      const wt = [...str].reduce((a, c) => a + weight(c), 0) || 1;
      const run = { str, x: r.x, y: r.y, h: r.h, w: r.w > 0 ? r.w : wt * r.h };
      seen.push(run); rs.push(run);
    }
    if (!rs.length) return [];
    // 行に分ける：ベースラインが近いものを同じ行に
    const toLines = list => {
      const sorted = list.slice().sort((a, b) => a.y - b.y || a.x - b.x), lines = [];
      for (const r of sorted) {
        const ln = lines[lines.length - 1];
        if (ln && Math.abs(r.y - ln.y) <= 0.35 * Math.max(r.h, ln.h)) { ln.runs.push(r); ln.y = median(ln.runs.map(q => q.y)); ln.h = median(ln.runs.map(q => q.h)); }
        else lines.push({ y: r.y, h: r.h, runs: [r] });
      }
      return lines;
    };
    // 2 段組：ページの中ほどに、どの行の文字もかからない縦の帯があり、その右側の行の左端がそろっている
    const all = toLines(rs);
    let split = null;
    if (all.length >= 8 && W > 0) {
      const N = 240, cover = new Uint16Array(N);
      for (const ln of all) {
        const hit = new Uint8Array(N);
        for (const r of ln.runs) { const a = Math.max(0, Math.floor(r.x / W * N)), b = Math.min(N - 1, Math.floor((r.x + r.w) / W * N)); for (let i = a; i <= b; i++) hit[i] = 1; }
        for (let i = 0; i < N; i++) cover[i] += hit[i];
      }
      const allow = Math.max(1, Math.floor(all.length * 0.06)); // 段をまたぐ見出しなど
      let best = null, st = -1;
      for (let i = Math.floor(N * 0.3); i <= Math.ceil(N * 0.7); i++) {
        const free = i < Math.ceil(N * 0.7) && cover[i] <= allow;
        if (free && st < 0) st = i;
        else if (!free && st >= 0) { if (!best || i - st > best[1] - best[0]) best = [st, i]; st = -1; }
      }
      if (best && best[1] - best[0] >= N * 0.025) {
        const gx = (best[0] + best[1]) / 2 / N * W;
        const firstRight = all.map(ln => ln.runs.filter(r => r.x >= gx).map(r => r.x)).filter(a => a.length).map(a => Math.min(...a));
        const nLeft = all.filter(ln => ln.runs.some(r => r.x + r.w <= gx)).length;
        if (firstRight.length >= 4 && nLeft >= 4) {
          const edge = Math.min(...firstRight);
          if (firstRight.filter(x => x - edge < 0.02 * W).length * 2 >= firstRight.length) split = gx;
        }
      }
    }
    const build = list => {
      const lines = [];
      for (const ln of toLines(list)) {
        // 文字ごとの位置：まとまりの幅を、文字の幅の比（全角 1・半角 0.55・空白 0.3）で分ける
        const chars = [];
        for (const r of ln.runs.slice().sort((a, b) => a.x - b.x)) {
          const cs = [...r.str], tot = cs.reduce((a, c) => a + weight(c), 0) || 1; let acc = 0;
          for (const c of cs) { const x0 = r.x + r.w * acc / tot; acc += weight(c); chars.push({ c, x0, x1: r.x + r.w * acc / tot }); }
        }
        const h = ln.h, y0 = ln.y - 0.82 * h, y1 = ln.y + 0.10 * h, sy0 = ln.y - 0.80 * h, sy1 = ln.y + 0.08 * h;
        const words = []; let cur = null, prev = null;
        for (const ch of chars) {
          if (!ch.c.trim()) { cur = null; continue; }
          if (!cur || (prev && ch.x0 - prev.x1 > 0.25 * h)) { cur = { text: '', conf: 100, bbox: { x0: ch.x0, y0, x1: ch.x1, y1 }, symbols: [] }; words.push(cur); }
          cur.text += ch.c; cur.bbox.x1 = Math.max(cur.bbox.x1, ch.x1);
          cur.symbols.push({ text: ch.c, bbox: { x0: ch.x0, y0: sy0, x1: ch.x1, y1: sy1 } });
          prev = ch;
        }
        if (!words.length) continue;
        // 文字のまとまり（空白で切れた区間）の左右端
        const ink = [];
        for (const w of words) { if (ink.length && w.bbox.x0 - ink[ink.length - 1][1] < 0.4 * h) ink[ink.length - 1][1] = w.bbox.x1; else ink.push([w.bbox.x0, w.bbox.x1]); }
        lines.push({ text: words.map(w => w.text).join(' '), conf: 100, bbox: { x0: words[0].bbox.x0, y0, x1: Math.max(...words.map(w => w.bbox.x1)), y1 }, words, ink });
      }
      return { W, H, lines, pdf: true };
    };
    if (split == null) return [build(rs)];
    // 段をまたぐ行（見出しなど）は左の段に入れる
    const left = [], right = [];
    for (const ln of all) {
      const crosses = ln.runs.some(r => r.x < split && r.x + r.w > split);
      for (const r of ln.runs) (crosses || r.x + r.w / 2 < split ? left : right).push(r);
    }
    return [build(left), build(right)].filter(pg => pg.lines.length);
  };

  // ================================================================ PDF の中の ChordWiki 形式のテキスト
  const bracketChords = t => (norm(t).match(/\[([^\]]+)\]/g) || []).filter(b => { const c = b.slice(1, -1).trim(); return c === '?' || isNC(c) || CHORD.test(c) || PCH.test(c); });
  /**
   * PDF のページの中から、ChordWiki の書式で書かれた行のまとまり（[C]歌詞・{title:…}・| [C] | [G] | が、
   * 同じ左端・同じ文字の大きさで 3 行以上並んだところ）を取り出す。
   * そういう行は位置から組み立て直す必要がなく、書いてあるとおりに使える。たとえば ChordWiki の編集画面を
   * 印刷した PDF では、プレビューには歌詞が印刷されないが、編集欄に写っている分には歌詞が入っている
   * @param {{W:number, H:number, lines:object[]}[]} pages SH.pagesFromPdfText の結果
   * @returns {{pages:object[], text:string, lines:number}} pages：取り出した行を除いたページ。text：取り出したテキスト
   */
  SH.takeChordWikiText = function (pages) {
    const outPages = [], texts = []; let count = 0;
    for (const pg of pages || []) {
      const ls = pg.lines || [], hOf = l => l.bbox.y1 - l.bbox.y0;
      const near = (a, b) => Math.abs(a.bbox.x0 - b.bbox.x0) < 1.2 * hOf(b) && Math.abs(hOf(a) - hOf(b)) < 0.15 * hOf(b);
      const cand = ls.filter(l => { const t = norm(l.text).trim(); return DIRECTIVE.test(t) || bracketChords(t).length > 0; });
      const gone = new Set(), seen = new Set();
      for (const c of cand) {
        if (seen.has(c)) continue;
        const grp = cand.filter(d => near(d, c));
        grp.forEach(d => seen.add(d));
        if (grp.length < 3) continue;
        // まとまりの縦の範囲にある、同じ左端・同じ大きさの行（括弧のない歌詞だけの行や見出しも含む）
        const y0 = Math.min(...grp.map(d => d.bbox.y0)), y1 = Math.max(...grp.map(d => d.bbox.y1));
        const mem = ls.filter(l => !gone.has(l) && near(l, c) && l.bbox.y0 >= y0 - 0.2 * hOf(c) && l.bbox.y1 <= y1 + 0.2 * hOf(c)).sort((a, b) => a.bbox.y0 - b.bbox.y0);
        const gaps = []; for (let i = 1; i < mem.length; i++) gaps.push(mem[i].bbox.y0 - mem[i - 1].bbox.y0);
        const pitch = median(gaps) || hOf(c) * 1.5;
        const rows = [];
        mem.forEach((l, i) => {
          if (i && l.bbox.y0 - mem[i - 1].bbox.y0 > 1.5 * pitch) rows.push('');
          const t = l.words.map(w => w.text).join(' '), sec = sectionOf(t);
          rows.push(sec ? '{comment:' + sec + '}' : t); // 見出しだけの行（「バース」など）は見出しに
          gone.add(l);
        });
        texts.push(rows.join('\n')); count += mem.length;
      }
      outPages.push(gone.size ? { ...pg, lines: ls.filter(l => !gone.has(l)) } : pg);
    }
    return { pages: outPages, text: texts.join('\n\n'), lines: count };
  };

  // ================================================================ 複数の材料をまとめる
  const lyricOf = t => norm(t).replace(/\[[^\]]*\]/g, '').replace(/[\s|｜]/g, '');
  const chordsOf = t => (norm(t).match(/\[[^\]]*\]/g) || []);
  /** 2 つの行が同じ内容か（別の材料どうしの突き合わせ）。歌詞があれば歌詞で、コードだけの行はコードの並びで比べる */
  function sameContent(a, b) {
    const da = DIRECTIVE.exec(a.trim()), db = DIRECTIVE.exec(b.trim());
    if (da || db) return !!(da && db) && da[1].toLowerCase() === db[1].toLowerCase() && similar(da[2], db[2]) >= 0.75;
    const la = lyricOf(a), lb = lyricOf(b);
    if (la.length >= 3 || lb.length >= 3) return la.length >= 3 && lb.length >= 3 && similar(la, lb) >= 0.75;
    const ca = chordsOf(a).join(''), cb = chordsOf(b).join('');
    return ca === cb && chordsOf(a).length >= 2;
  }
  const realChords = t => chordsOf(t).filter(c => c !== '[?]').length;

  /**
   * 複数の材料（テキスト・PDF・スクショ）から作った譜面を、1 つの譜面にまとめる。
   *  - 曲の情報（曲名・歌手・キー・カポ）は、先に出てきたものを使う
   *  - 一方の内容がもう一方にほぼ含まれているとき（少ないほうの材料の 8 割以上の行が、同じ順番で相手にもある）は、
   *    同じ曲を別の形で渡されたものとみて、行を突き合わせて 1 回分にまとめる。同じ行は、コードが多く書かれている
   *    材料のものを採る（コードのない行は、もう一方から補う）
   *  - 一方がコードだけ（歌詞なし）で、もう一方の歌詞つきの行と同じコードの並びを持つときは、その区間を
   *    歌詞つきの行で置き換える（行の区切り方が違っていてもよい。コードの並びで照らし合わせる）
   *  - 前の材料の終わりと次の材料の始まりが同じ行なら、その重なりを 1 回分にする
   *  - どちらでもなければ、選んだ順につなぐ（1 番と 2 番を別々に渡したときなど。サビが同じでも混ぜない）
   * @param {string[]} texts ChordWiki の書式の譜面
   * @returns {{text:string, merged:number}} merged：突き合わせて 1 回分にした行の数
   */
  SH.mergeSheets = function (texts) {
    const meta = { title: '', artist: '', key: '', capo: '' };
    const parts = [];
    for (const t of texts || []) {
      const rows = []; let blank = false;
      for (const line of String(t == null ? '' : t).replace(/\r/g, '').split('\n')) {
        const x = metaOf(line);
        if (x && x.k in meta) { if (!meta[x.k]) meta[x.k] = x.v; continue; }
        if (!line.trim()) { blank = rows.length > 0; continue; }
        rows.push({ text: line.replace(/\s+$/, ''), blank }); blank = false;
      }
      if (rows.length) parts.push(rows);
    }
    // コードの並びでの照らし合わせ（歌詞つきの行 × コードだけの行）
    const isDir = t => DIRECTIVE.test(t.trim());
    const hasLyric = r => !isDir(r.text) && /[\u3040-\u9fffA-Za-z]/.test(lyricOf(r.text).replace(/[(（]?[x×X✕]\d[)）]?/g, ''));
    const toks = rows => { const o = []; rows.forEach((r, i) => { if (!isDir(r.text)) for (const b of chordsOf(r.text)) { const c = b.slice(1, -1).trim(); if (c && c !== '?') o.push({ c, i }); } }); return o; };
    const findSeq = (hay, nee) => { outer: for (let p = 0; p + nee.length <= hay.length; p++) { for (let k = 0; k < nee.length; k++) if (hay[p + k].c !== nee[k].c) continue outer; return p; } return -1; };
    /** X のコードだけの区間（歌詞なし）を、同じコードの並びを持つ Y（歌詞つき）の行で置き換える。できなければ null */
    const overlay = (X, Y) => {
      const tx = toks(X), ty = toks(Y);
      if (ty.length < 4 || ty.length > tx.length || !Y.some(hasLyric)) return null;
      const p = findSeq(tx, ty);
      if (p < 0) return null;
      let r0 = tx[p].i; const r1 = tx[p + ty.length - 1].i;
      if (X.slice(r0, r1 + 1).some(hasLyric)) return null;
      // 区間のすぐ上にある見出しが、Y の先頭の見出しと同じなら、それも置き換える（見出しを二重にしない）
      const lead0 = tx.some((t, k) => k < p && t.i === r0);
      const heads = []; for (const r of Y) { if (isDir(r.text)) heads.push(r.text); else break; }
      while (!lead0 && r0 > 0 && isDir(X[r0 - 1].text) && heads.some(h => sameContent(h, X[r0 - 1].text))) r0--;
      const name = t => '[' + t.c + ']';
      const lead = tx.filter((t, k) => k < p && t.i === tx[p].i).map(name), tail = tx.filter((t, k) => k >= p + ty.length && t.i === r1).map(name);
      const out = X.slice(0, r0);
      if (lead.length) out.push({ text: lead.join(' '), blank: X[r0].blank });
      Y.forEach((r, k) => out.push(k === 0 && !lead.length ? { ...r, blank: r.blank || X[r0].blank } : r));
      if (tail.length) out.push({ text: tail.join(' '), blank: false });
      return { rows: out.concat(X.slice(r1 + 1)), n: r1 - r0 + 1 };
    };
    /** コードだけの Y が、X のコードの並びにそっくり含まれるか（足すものがない） */
    const inside = (X, Y) => { const ty = toks(Y); return ty.length >= 4 && !Y.some(hasLyric) && findSeq(toks(X), ty) >= 0; };
    let acc = [], merged = 0;
    for (const B of parts) {
      if (!acc.length) { acc = B.slice(); continue; }
      const laid = overlay(acc, B) || overlay(B, acc);
      if (laid) { acc = laid.rows; merged += laid.n; continue; }
      if (inside(acc, B)) { merged += B.length; continue; }
      if (inside(B, acc)) { merged += acc.length; acc = B.slice(); continue; }
      const A = acc, n = A.length, m = B.length;
      // 最長共通部分列（同じ内容の行を、順番を保って対応づける）
      const same = Array.from({ length: n }, (_, i) => B.map(b => sameContent(A[i].text, b.text)));
      const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = same[i][j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
      const pairs = [];
      for (let i = 0, j = 0; i < n && j < m;) { if (same[i][j]) { pairs.push([i, j]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++; }
      if (pairs.length >= 2 && pairs.length >= 0.8 * Math.min(n, m)) {
        // 同じ曲の内容：行を突き合わせる。対応のついた行は、コードの多い材料のものを採る
        const ca = pairs.reduce((s, [i]) => s + realChords(A[i].text), 0), cb = pairs.reduce((s, [, j]) => s + realChords(B[j].text), 0);
        const preferB = cb > ca;
        const pick = (a, b) => {
          const na = realChords(a.text), nb = realChords(b.text);
          const useB = na === 0 && nb > 0 ? true : nb === 0 && na > 0 ? false : preferB;
          merged++;
          return { text: useB ? b.text : a.text, blank: a.blank || b.blank };
        };
        const out = []; let i = 0, j = 0;
        for (const [pi, pj] of pairs.concat([[n, m]])) {
          // 対応のつかなかった行：数が同じなら、読み違いで食い違っただけの同じ行とみて 1 回分にする
          if (pi - i === pj - j) while (i < pi) out.push(pick(A[i++], B[j++]));
          while (i < pi) out.push(A[i++]);
          while (j < pj) out.push(B[j++]);
          if (pi < n) { out.push(pick(A[pi], B[pj])); i = pi + 1; j = pj + 1; }
        }
        acc = out; continue;
      }
      // 前の終わりと次の始まりの重なり
      let ov = 0;
      for (let k = Math.min(n, m); k >= 1 && !ov; k--) {
        let ok = true;
        for (let q = 0; q < k && ok; q++) ok = sameContent(A[n - k + q].text, B[q].text);
        if (ok && (k >= 2 || lyricOf(B[0].text).length >= 6)) ov = k;
      }
      merged += ov;
      const rest = B.slice(ov);
      if (rest.length) rest[0] = { ...rest[0], blank: true };
      acc = A.concat(rest);
    }
    const head = [];
    if (meta.title) head.push('{title:' + meta.title + '}');
    if (meta.artist) head.push('{subtitle:' + meta.artist + '}');
    if (meta.key) head.push('{key:' + meta.key + '}');
    if (parseInt(meta.capo, 10) > 0) head.push('{comment:Capo ' + parseInt(meta.capo, 10) + '}');
    const body = [];
    acc.forEach((r, i) => { if (r.blank && i) body.push(''); body.push(r.text); });
    const text = (head.concat(head.length && body.length ? [''] : [], body)).join('\n');
    return { text: text ? text + '\n' : '', merged };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = SH;
  G.Sheet = SH;
})(typeof globalThis !== 'undefined' ? globalThis : this);
