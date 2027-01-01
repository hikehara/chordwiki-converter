/* 「ネットで調べる」：曲名とアーティスト名から、曲の情報（正しい曲名・アーティスト・作詞・作曲・年）を調べる。
 * ブラウザと Node の両方で動く。外部ライブラリなし。通信は io.getJSON（URL → JSON）に任せる。
 *
 * 調べる先（どれも無料で公開されている。送るのは曲名とアーティスト名だけ）
 *  - iTunes Search（Apple）：どの曲のことかを決める（正しい表記・アーティスト・発売年・収録アルバム）
 *  - ウィキペディア（日本語版。英字の曲名は英語版も）：曲の記事の頭の表と、収録曲の欄の「作詞・作曲」
 *  - MusicBrainz：アーティストの合う録音と、その曲（作品）に登録された作詞・作曲
 *
 * 要点
 *  - 曲名の飾り（「(Remastered 2009)」「[Live]」「feat. ○○」「01 」など）は外して探す
 *  - 同じ名前の別の曲を拾わないよう、アーティストが合うかを必ず確かめ、合い方で確からしさ（conf 3〜1）を付ける
 *  - 記事のない曲（アルバムの中の 1 曲、シングルの 2 曲目）は、アルバムやシングルの記事の収録曲の欄から読む
 *  - 「秋元康（作詞）・井上ヨシマサ（作曲）」「作詞：A　作曲：B」「{{hlist|A|B}}」など、書き方の違いを読み分ける
 *  - 年は、出どころごとの年のうち、いちばん早いもの（再発・ベスト盤の年を拾わないため）
 */
(function (G) {
  'use strict';
  const LK = {};

  // ---------- 文字の比べ方
  const nfkc = s => String(s == null ? '' : s).normalize('NFKC');
  const hira = s => s.replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
  const PUNCT = /[\s\u3000・･'’‘`´"“”「」『』\-‐‑–—―〜~!?.。、,:;\/&+*☆★♪♡()\[\]【】<>〈〉《》=#]/g;
  /** 比べるための形：全角・半角、大文字・小文字、カタカナ・ひらがな、記号と空白の違いをならす */
  const key = LK.key = s => hira(nfkc(s).toLowerCase().replace(/\s+and\s+/g, '&')).replace(PUNCT, '');
  const akey = s => key(nfkc(s).replace(/^\s*the\s+/i, ''));
  const yearsIn = s => { const out = [], re = /(^|\D)((?:18|19|20)\d{2})(?!\d)/g; let m; while ((m = re.exec(String(s || '')))) out.push(+m[2]); return out; };
  const minYear = s => { const y = yearsIn(s); return y.length ? String(Math.min.apply(null, y)) : ''; };
  const uniq = a => a.filter((x, i) => x && a.findIndex(y => key(y) === key(x)) === i);
  const sameNames = (a, b) => { const x = (a || []).map(key).sort().join('|'), y = (b || []).map(key).sort().join('|'); return x === y; };

  // ---------- 曲名の飾りを外す
  const DECO = /re-?master|remix|\bmix\b|\bver(?:sion|\.)?(?![a-z])|\blive\b|\bedit\b|\bmono\b|\bstereo\b|deluxe|bonus|instrumental|karaoke|off\s*vocal|backing\s*track|acoustic|unplugged|\balbum\b|\bsingle\b|\bradio\b|tv\s*size|\bshort\b|\bfull\b|\boriginal\b|official|music\s*video|lyric|\bmv\b|\bpv\b|\baudio\b|\bhd\b|\b4k\b|\bfeat\b|\bft\b|featuring|\bwith\b|\bfrom\b|first\s*take|\bcover\b|カラオケ|インスト|ライブ|ライヴ|バージョン|ヴァージョン|リマスター|リミックス|弾き語り|アコースティック|ミュージック・?ビデオ|歌詞|主題歌|テーマ|挿入歌|オープニング|エンディング|収録|公式|フル|ショート|音源|カバー|歌ってみた|^\s*(?:19|20)\d{2}\s*$/i;
  const GROUPS = [['\\(', '\\)'], ['（', '）'], ['\\[', '\\]'], ['［', '］'], ['【', '】'], ['<', '>'], ['＜', '＞'], ['〈', '〉'], ['《', '》']];
  /** 「チェリー (Remastered 2021)」「01 チェリー」「Lemon feat. ○○」→ 曲名だけにする（括弧の中が曲名の一部のときは残す） */
  const cleanTitle = LK.cleanTitle = function (raw) {
    const src = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
    let t = src.replace(/^(?:\d{1,2}-)?0\d[\s._-]+(?=\S)/, '').replace(/^\d{1,2}\.\s+(?=\S)/, '');
    for (const [o, c] of GROUPS) t = t.replace(new RegExp('\\s*' + o + '([^' + o + c + ']*)' + c, 'g'), (m, inner) => DECO.test(nfkc(inner)) ? ' ' : m);
    t = t.replace(/\s*[~～〜]([^~～〜]*)[~～〜]\s*/g, (m, inner) => DECO.test(nfkc(inner)) ? ' ' : m);
    t = t.replace(/\s+[-–—]\s+([^-–—]*)$/, (m, tail) => DECO.test(nfkc(tail)) ? '' : m);
    t = t.replace(/\s+(?:feat\.?|featuring|ft\.)\s+.*$/i, '');
    return t.replace(/\s+/g, ' ').trim() || src;
  };
  /** 曲名の合い方：3＝同じ（飾りの違いだけ）、2＝副題が付いているだけ（「曲名 〜副題〜」）、0＝別の名前 */
  function titleLevel1(cand, want) {
    const c = cleanTitle(cand), a = key(c), b = key(want);
    if (!a || !b) return 0;
    if (a === b) return 3;
    for (const part of c.split(/\s*[\/／]\s*/)) if (key(part) === b) return 3; // 両 A 面「A/B」の片方
    const [s, l] = a.length < b.length ? [c, cleanTitle(want)] : [cleanTitle(want), c], sk = key(s);
    if (sk.length >= 2 && key(l).startsWith(sk)) {
      // 短いほうのあとに、副題のしるし（〜・－・括弧・コロン）が続く
      const n = nfkc(l); let i = 0, k = 0;
      while (i < n.length && k < sk.length) { k += key(n[i]).length; i++; }
      if (/^\s*[~〜\-–—―(\[【:]/.test(n.slice(i))) return 2;
    }
    return 0;
  }
  const titleLevel = LK.titleLevel = (cand, want) => Math.max.apply(null, [].concat(want).map(w => titleLevel1(cand, w)).concat(0));
  /** アーティストが合うか（「Mr.Children」と「ミスチル」のような別名は、aliases に入っていれば合う） */
  const artistHit = LK.artistHit = function (cand, aliases) {
    const c = akey(cand);
    if (!c) return false;
    return [].concat(aliases || []).some(a => {
      const k = akey(a);
      if (!k) return false;
      if (c === k) return true;
      const [s, l] = c.length < k.length ? [c, k] : [k, c];
      return s.length >= 2 && l.includes(s) && (s.length >= 3 || s.length / l.length >= 0.5);
    });
  };
  const textHasArtist = (text, aliases) => { const t = key(text); return [].concat(aliases || []).some(a => { const k = akey(a); return k && t.includes(k); }); };
  /** 「米津玄師 - Lemon」「米津玄師「Lemon」」のように、1 つの欄にまとめて入っているときの分け方（見当） */
  const splitCombined = LK.splitCombined = function (raw) {
    const t = cleanTitle(raw);
    let m = /^(.+?)\s*[「『]([^」』]+)[」』]/.exec(t);
    if (m && m[1].trim()) return { artist: m[1].trim(), title: m[2].trim() };
    m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(t);
    if (m) return { artist: m[1].trim(), title: m[2].trim() };
    return null;
  };

  // ---------- ウィキペディアの書式（ウィキテキスト）を読む
  const stripNoise = s => String(s || '').replace(/<!--[\s\S]*?-->/g, '').replace(/<ref[^>]*\/>/gi, '').replace(/<ref[\s\S]*?<\/ref>/gi, '').replace(/<\/?nowiki\s*\/?>/gi, '');
  /** {{ … }} をすべて見つける（入れ子も） */
  function findTemplates(src) {
    const out = [], st = [];
    for (let i = 0; i < src.length - 1; i++) {
      if (src[i] === '{' && src[i + 1] === '{') { st.push(i); i++; }
      else if (src[i] === '}' && src[i + 1] === '}' && st.length) { const s = st.pop(); out.push({ start: s, end: i + 2, depth: st.length, text: src.slice(s + 2, i) }); i++; }
    }
    return out.sort((a, b) => a.start - b.start);
  }
  /** {{ }} と [[ ]] の外にある区切り文字で分ける */
  function splitTop(text, sep) {
    const parts = []; let d = 0, cur = '';
    for (let i = 0; i < text.length; i++) {
      const two = text.substr(i, 2);
      if (two === '{{' || two === '[[') { d++; cur += two; i++; }
      else if ((two === '}}' || two === ']]') && d > 0) { d--; cur += two; i++; }
      else if (text[i] === sep && d === 0) { parts.push(cur); cur = ''; }
      else cur += text[i];
    }
    parts.push(cur);
    return parts;
  }
  function tplArgs(t) {
    const parts = splitTop(t.text, '|'), name = parts.shift().replace(/[_\s]+/g, ' ').trim(), named = {}, pos = [];
    for (const p of parts) {
      const m = /^\s*([^=\[\]{}<>|\n]{1,40}?)\s*=([\s\S]*)$/.exec(p);
      if (m) named[m[1].trim().toLowerCase()] = m[2].trim(); else pos.push(p.trim());
    }
    return { name, named, pos };
  }
  const LIST_TPL = /^(plain ?list|flat ?list|hlist[\w-]*|ubl|ublist|unbulleted list|bulleted list|collapsible list|cslist|csv|indented plainlist)$/i;
  const FIRST_TPL = /^(仮リンク|ill|interlanguage link|link-interwiki|ruby|読み仮名|読み仮名 ruby不使用|lang-[a-z-]+|abbr|illm)$/i;
  const LAST_TPL = /^(lang|langx|small|smaller|big|nowrap|nobr|nobold|no bold|normal|resize|font|color|nihongo|j)$/i;
  const DATE_TPL = /^(start ?date|start date and age|release date|film date|開始日|発売日|date|dts)$/i;
  /** 中の {{ }} を、名前や日付の文字に直す（知らないものは消す） */
  function expand(text) {
    const tops = findTemplates(text).filter(t => t.depth === 0);
    if (!tops.length) return text;
    let out = '', at = 0;
    for (const t of tops) {
      const a = tplArgs(t);
      let rep = '';
      if (LIST_TPL.test(a.name)) rep = '\n' + a.pos.map(expand).join('\n') + '\n';
      else if (FIRST_TPL.test(a.name)) rep = expand(a.pos[0] || '');
      else if (LAST_TPL.test(a.name)) rep = expand(a.pos[a.name.toLowerCase() === 'nihongo' ? 0 : a.pos.length - 1] || '');
      else if (DATE_TPL.test(a.name)) rep = a.pos.filter(p => /^\d+$/.test(p)).slice(0, 3).join('-');
      out += text.slice(at, t.start) + rep; at = t.end;
    }
    return out + text.slice(at);
  }
  /** ウィキテキストの値 → 行ごとの文字（リンク・太字・タグを外す。改行・<br>・箇条書きで行に分ける） */
  function plainItems(v) {
    let t = expand(stripNoise(v));
    t = t.replace(/\[\[(?:File|Image|ファイル|画像|Category|カテゴリ):[^\]]*\]\]/gi, '');
    t = t.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\[https?:\/\/\S+\s+([^\]]*)\]/g, '$1').replace(/\[https?:\/\/\S+\]/g, '');
    t = t.replace(/'{2,}/g, '').replace(/<\s*(?:br|\/li|\/p|\/div)\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
    t = t.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'");
    return t.split(/\n+/).map(x => x.replace(/^\s*[*#:;]+\s*/, '').replace(/[ \t\u3000]+/g, ' ').trim()).filter(Boolean);
  }
  const plainText = v => plainItems(v).join(' ');

  // ---------- 作詞・作曲の書き方を読み分ける
  const BAD_NAME = /^(他|ほか|その他|et al\.?|不明|未詳|なし|none|n\/a|various|[-—–−ー]+|[?？]+)$/i;
  function cleanName(s) {
    const t = String(s || '').replace(/^[\s:：・･\-–—=＝|｜*、,，]+|[\s:：・･\-–—=＝|｜*、,，]+$/g, '').replace(/^["“「『]+|["”」』]+$/g, '').trim();
    return !t || t.length > 50 || BAD_NAME.test(t) || /[=|{}\[\]]/.test(t) ? '' : t;
  }
  function splitNames(s) {
    const parts = String(s || '').split(/[、，,\/／;；\n]| & (?=[^&]* & )/), out = [];
    for (const p of parts) {
      const n = cleanName(p);
      if (!n) continue;
      // 「桜井和寿・寺岡呼人」：漢字・ひらがなの名前を「・」でつないだものは、2 人（「ジョン・レノン」のようなカタカナの名前は、分けない）
      const jp = n.split(/[・･]/).map(cleanName);
      if (jp.length > 1 && jp.every(x => x && /[\u3400-\u9fff\u3041-\u3096]/.test(x))) { for (const x of jp) out.push(x); continue; }
      if (/^(jr|sr|ii|iii)\.?$/i.test(n) && out.length) out[out.length - 1] += ', ' + n; else out.push(n);
    }
    return out;
  }
  const LABEL = /(作詞\s*[・･\/／&＆,、]?\s*作曲(?:\s*[・･\/／&＆,、]?\s*編曲)?|作曲\s*[・･\/／&＆,、]?\s*編曲|作詞者?|作曲者?|編曲者?|訳詞|日本語詞|英語詞|lyrics?\s*(?:&|and)\s*music|words\s*(?:&|and)\s*music|music\s*(?:&|and)\s*lyrics?|lyrics?(?:\s*by)?|words(?:\s*by)?|music(?:\s*by)?|writers?|written\s*by|songwriters?|compos(?:ers?|ed\s*by)|lyricists?|arrang\w*(?:\s*by)?|produc\w*(?:\s*by)?|プロデュース|ストリングス\S{0,6}?|ブラス\S{0,6}?|コーラス\S{0,6}?|弦編曲|管編曲|演奏|歌|ボーカル|ラップ詞?)\s*[:：]\s*/gi;
  const roleWords = s => {
    const t = nfkc(s).toLowerCase();
    const tr = /訳詞|日本語詞|英語詞|ラップ|rap|translat/.test(t) && !/作詞/.test(t);
    const ly = !tr && /作詞|詞曲|(^|[\s・\/、,&(])詞($|[\s・\/、,&)])|lyric|words|writ|songwriter/.test(t);
    const co = /作曲|詞曲|(^|[\s・\/、,&(])曲($|[\s・\/、,&)])|music|compos|writ|songwriter/.test(t);
    return { ly, co, other: !ly && !co && (tr || /編曲|arrang|produc|プロデュース|ストリングス|ブラス|コーラス|演奏|ボーカル|vocal|歌|strings|guitar|piano|ギター|ピアノ/.test(t)) };
  };
  /** 「作詞：A　作曲：B」「作詞・作曲：A、編曲：B」のように、役割が先に書いてある文字を読む */
  function parseLabeled(text) {
    const out = { lyricist: [], composer: [] };
    const t = String(text || '').replace(/(^|[\s\u3000、,，／\/(（・])詞(\s*[:：])/g, '$1作詞$2').replace(/(^|[\s\u3000、,，／\/(（・])曲(\s*[:：])/g, '$1作曲$2').replace(/詞\s*[・･\/／]\s*曲(\s*[:：])/g, '作詞・作曲$1');
    const marks = []; let m;
    LABEL.lastIndex = 0;
    while ((m = LABEL.exec(t))) marks.push({ label: m[1], from: m.index, to: LABEL.lastIndex });
    marks.forEach((k, i) => {
      const r = roleWords(k.label);
      if (!r.ly && !r.co) return;
      let v = t.slice(k.to, i + 1 < marks.length ? marks[i + 1].from : t.length);
      v = v.split(/\n|\s[\/／]\s|[／]|\s{2,}|\u3000| - | – /)[0];
      // 閉じ括弧だけが残る（「（作詞・作曲：A）」の A のあと）ときは、そこで切る
      const close = v.search(/[)）】\]]/), open = v.search(/[(（【\[]/);
      if (close >= 0 && (open < 0 || open > close)) v = v.slice(0, close);
      v = v.replace(/[（(][^（()）]*[)）]/g, '').replace(/[(（【\[].*$/, '');
      const names = splitNames(v.replace(/\s*[\/]\s*$/, ''));
      if (r.ly) for (const n of names) if (!out.lyricist.some(x => key(x) === key(n))) out.lyricist.push(n);
      if (r.co) for (const n of names) if (!out.composer.some(x => key(x) === key(n))) out.composer.push(n);
    });
    return out;
  }
  const HAS_LABEL = /(作詞|作曲|(^|[\s\u3000、,／\/(（・])[詞曲]|lyrics?|music|words|writers?|written by|compos\w+)\s*[:：]/i;
  /**
   * 記事の頭の表の欄の値を読む。役割ごとに分けて返す（untagged は、役割の書いていない名前）
   *  「A」「A<br>B」「{{hlist|A|B}}」「A（作詞）・B（作曲）」「A（#1）・B（#2）」「作詞：A<br>作曲：B」
   * trackNo：「#2」のように曲の番号が書いてあるとき、何番目の曲の分を読むか（シングルの表題曲は 1）
   */
  const parseCreditValue = LK.parseCreditValue = function (v, trackNo) {
    const out = { lyricist: [], composer: [], untagged: [] }, want = trackNo || 1;
    const add = (k, names) => { for (const n of names) if (!out[k].some(x => key(x) === key(n))) out[k].push(n); };
    for (const line of plainItems(v)) {
      if (HAS_LABEL.test(line)) { const c = parseLabeled(line); add('lyricist', c.lyricist); add('composer', c.composer); continue; }
      const re = /([^()（）]*)[（(]([^()（）]*)[)）]/g; let m, last = 0;
      while ((m = re.exec(line))) {
        last = re.lastIndex;
        const names = splitNames(m[1]), inner = nfkc(m[2]), r = roleWords(inner), tr = [];
        inner.replace(/(?:#|m-?|track\s*|トラック\s*)(\d{1,2})|(\d{1,2})\s*曲目/gi, (x, a, b) => { tr.push(+(a || b)); return x; });
        if (tr.length && !tr.includes(want)) continue; // ほかの曲の分
        if (r.other) continue;                          // 編曲・プロデュースなど
        if (r.ly) add('lyricist', names);
        if (r.co) add('composer', names);
        if (!r.ly && !r.co) add('untagged', names);     // 役割でない括弧（所属・読みなど）や、曲の番号だけ
      }
      add('untagged', splitNames(line.slice(last)));
    }
    return out;
  };
  const namesOf = (v, role, trackNo) => { const c = parseCreditValue(v, trackNo); return uniq((role === 'lyricist' ? c.lyricist : role === 'composer' ? c.composer : []).concat(c.untagged)); };

  // ---------- 記事の頭の表（Infobox）
  const F = {
    name: ['name', 'title', 'タイトル', '曲名', '名称'],
    artist: ['artist', 'アーティスト', '歌手', '歌唱', 'by'],
    lyricist: ['lyricist', 'lyrics', '作詞者', '作詞'],
    composer: ['composer', 'music', '作曲者', '作曲'],
    writer: ['writer', 'writers', 'songwriter', '作詞・作曲', '作詞作曲', '作詞作曲者'],
    released: ['released', 'リリース', '発売日', 'リリース日', '発表', 'published'],
  };
  const getArg = (a, keys) => { for (const k of keys) if (a.named[k] && plainText(a.named[k])) return a.named[k]; return ''; };
  const boxType = name => /^infobox\s+(single|song|楽曲|シングル|standard|anthem|national anthem|musical composition)/i.test(name) ? 'song' : /^infobox\s+(album|アルバム)/i.test(name) ? 'album' : '';
  /** 記事（頭の部分）から、種類（曲・アルバム）、表の中の曲名・アーティスト・作詞・作曲・年、書き出しの文を読む */
  const pageInfo = LK.pageInfo = function (src, title) {
    const s = stripNoise(src), ts = findTemplates(s);
    const boxes = ts.map(t => ({ t, a: tplArgs(t) })).map(x => Object.assign(x, { type: boxType(x.a.name) })).filter(x => x.type);
    // 表が 2 つ以上あるとき（両 A 面など）は、曲名の合うものを使う
    const box = boxes.find(x => title && titleLevel(plainText(getArg(x.a, F.name)), title) >= 2) || boxes[0];
    let lead = s, at = 0, cut = '';
    for (const t of ts.filter(t => t.depth === 0)) { cut += lead.slice(at, t.start); at = t.end; }
    lead = plainText((cut + lead.slice(at)).replace(/\n==[\s\S]*$/, '')).slice(0, 1200);
    const info = { type: '', name: '', artist: '', lyricist: [], composer: [], year: '', lead };
    if (!box) return info;
    const a = box.a, w = getArg(a, F.writer);
    info.type = box.type;
    info.name = plainText(getArg(a, F.name));
    info.artist = plainText(getArg(a, F.artist));
    info.lyricist = uniq(namesOf(getArg(a, F.lyricist), 'lyricist').concat(namesOf(w, 'lyricist')));
    info.composer = uniq(namesOf(getArg(a, F.composer), 'composer').concat(namesOf(w, 'composer')));
    info.year = minYear(plainText(getArg(a, F.released)));
    // 「Writer = A<br>B」のように、役割を書かずに 2 人以上並べてある：「作詞 A・作曲 B」なのか、2 人の共作なのかが、表からは分からない
    info.unclear = info.lyricist.length >= 2 && sameNames(info.lyricist, info.composer);
    return info;
  };

  // ---------- 収録曲の欄（記事の本文）から、その曲の作詞・作曲を読む
  function trackHead(raw) {
    const m = /'''(.+?)'''/.exec(raw) || /「([^」]+)」/.exec(raw) || /『([^』]+)』/.exec(raw) || /"([^"]+)"/.exec(raw) || /“([^”]+)”/.exec(raw);
    if (m) return plainText(m[1]);
    return plainText(raw).split(/\s*(?:[（(\[［<＜]|\s[-–—]\s|\d{1,2}[:：]\d{2})/)[0];
  }
  const GLOBAL_CREDIT = /全曲|全作詞|全作曲|全て|すべて|特記|以外|all (?:tracks|songs|lyrics|music)/i;
  function englishAll(txt) {
    const cut = v => splitNames(String(v || '').replace(/,?\s*(?:except|unless)\b.*$/i, '').replace(/\s+and\s+/gi, ', '));
    const w = /all (?:tracks|songs)(?: are| were)? written(?: and composed)? by ([^.;\n]+)/i.exec(txt);
    const l = /all lyrics(?: are| were)? written by ([^.;\n]+)/i.exec(txt), c = /all music(?: is| was)? (?:composed|written) by ([^.;\n]+)/i.exec(txt);
    const out = { lyricist: cut((l || w || [])[1]), composer: cut((c || w || [])[1]) };
    return out.lyricist.length || out.composer.length ? out : null;
  }
  const trackCredits = LK.trackCredits = function (src, title) {
    const s = stripNoise(src), none = c => !c || (!c.lyricist.length && !c.composer.length);
    // 1) {{tracklist}}（title1・lyrics1・music1・writer1、all_writing など）
    for (const t of findTemplates(s)) {
      const a = tplArgs(t);
      if (!/^(track ?list(ing)?|トラックリスト)$/i.test(a.name)) continue;
      const n = a.named;
      let idx = null;
      for (const k in n) { const m = /^title(\d+)$/.exec(k); if (m && titleLevel(trackHead(n[k]) || plainText(n[k]), title) >= 2) { idx = m[1]; break; } }
      if (idx == null) continue;
      const g = (k, role) => namesOf(n[k] || '', role);
      const ly = g('lyrics' + idx, 'lyricist'), co = g('music' + idx, 'composer'), w = g('writer' + idx, 'lyricist'), w2 = g('writer' + idx, 'composer');
      // 「全作詞: ○○」が、決まった欄（all_lyrics）でなく、見出しなどの欄に文字で書いてあることがある
      const head = { lyricist: [], composer: [] };
      for (const k in n) {
        if (/^(title|length|note|extra|lyrics|music|writer|arranger)\d+$|^all_/.test(k) || !/全(?:曲|作詞|作曲)/.test(n[k])) continue;
        const h = parseLabeled(plainText(n[k]).replace(/全曲\s*/g, '').replace(/全(?=作|編)/g, ''));
        head.lyricist = head.lyricist.concat(h.lyricist); head.composer = head.composer.concat(h.composer);
      }
      const c = {
        lyricist: ly.length ? ly : w.length ? w : uniq(g('all_lyrics', 'lyricist').concat(g('all_writing', 'lyricist'), head.lyricist)),
        composer: co.length ? co : w2.length ? w2 : uniq(g('all_music', 'composer').concat(g('all_writing', 'composer'), head.composer)),
      };
      if (!none(c)) return Object.assign(c, { how: 'tracklist' });
    }
    // 2) 箇条書き（# 「曲名」 のあとに、作詞・作曲の行が続く）。見出しのすぐ下の「全作詞・作曲：○○」は、書いていない曲に使う
    const lines = s.split('\n');
    let all = null, found = null;
    for (let i = 0; i < lines.length && !found; i++) {
      const L = lines[i];
      if (/^==[^=]/.test(L)) { all = null; continue; }
      const m = /^([#*;]+:*)\s*(.*)$/.exec(L);
      if ((!m || !/^[#;]/.test(m[1])) && GLOBAL_CREDIT.test(L)) {
        const txt = plainText(L), c = HAS_LABEL.test(txt.replace(/全(?=作|編)/g, '')) ? parseLabeled(txt.replace(/全曲\s*/g, '').replace(/全(?=作|編)/g, '')) : englishAll(txt);
        if (!none(c)) { all = c; continue; }
      }
      if (!m || titleLevel(trackHead(m[2]), title) < 2) continue;
      let block = plainText(m[2]);
      for (let j = i + 1; j < lines.length; j++) {
        const x = /^([#*;:]+)/.exec(lines[j]);
        if (!x || (x[1].length <= m[1].length && !/:$/.test(x[1]) && x[1][x[1].length - 1] !== '*' ) || (x[1] === m[1])) break;
        block += '\n' + plainText(lines[j]);
      }
      const c = parseLabeled(block);
      if (!none(c)) {
        // その曲に片方しか書いていないとき（「作曲：○○」だけ）、もう片方は「全作詞：○○」から
        if (all) { if (!c.lyricist.length) c.lyricist = all.lyricist; if (!c.composer.length) c.composer = all.composer; }
        found = Object.assign(c, { how: 'list' });
      } else if (!none(all)) found = Object.assign({}, all, { how: 'all' });
    }
    if (found) return found;
    // 3) 表（見出しに「作詞」「作曲」の列がある）
    for (const tb of ('\n' + s).split(/\n\{\|/).slice(1).map(x => x.split(/\n\|\}/)[0])) {
      let col = null;
      for (const row of tb.split(/\n\|-[^\n]*/)) {
        const cells = [];
        for (const line of row.split('\n')) {
          if (/^[!|]/.test(line) && !/^\|\+/.test(line)) for (const c of line.slice(1).split(/\|\||!!/)) cells.push(plainText(splitTop(c, '|').pop()));
          else if (cells.length && line.trim()) cells[cells.length - 1] += ' ' + plainText(line);
        }
        const ly = cells.findIndex(c => /^(作詞|lyrics?|writers?|words)/i.test(c)), co = cells.findIndex(c => /作曲|^music|^(writers?)/i.test(c));
        if (ly >= 0 || co >= 0) { col = { ly, co, n: cells.length }; continue; }
        if (!col || cells.length !== col.n) continue;
        if (!cells.some(c => titleLevel(trackHead(c) || c, title) >= 2)) continue;
        const c = { lyricist: col.ly >= 0 ? splitNames(cells[col.ly]) : [], composer: col.co >= 0 ? splitNames(cells[col.co]) : [] };
        if (!none(c)) return Object.assign(c, { how: 'table' });
      }
    }
    return null;
  };
  /** 収録曲の欄で見つからないとき：記事の本文の、はじめの「作詞・作曲：○○」（表題曲の分のことが多い） */
  function firstCredits(src) {
    for (const line of stripNoise(src).split('\n')) {
      if (!/作詞|作曲/.test(line)) continue;
      const txt = plainText(line);
      if (!HAS_LABEL.test(txt)) continue;
      const c = parseLabeled(txt.replace(/全曲\s*/g, '').replace(/全(?=作|編)/g, ''));
      if (c.lyricist.length || c.composer.length) return c;
    }
    return null;
  }

  // ---------- ウィキペディア
  const enc = encodeURIComponent;
  const baseTitle = t => String(t).replace(/\s*[（(][^（()）]*[)）]\s*$/, '');
  const parenOf = t => ((/[（(]([^（()）]*)[)）]\s*$/.exec(String(t)) || [])[1] || '').replace(/の(曲|楽曲|シングル|アルバム|歌)$|\s+(song|album|single|EP)$/i, '');
  function pagesOf(json) {
    const qy = (json && json.query) || {}, pages = Array.isArray(qy.pages) ? qy.pages : Object.values(qy.pages || {});
    return pages.filter(p => p && !p.missing && p.revisions).map(p => {
      const r = p.revisions[0] || {}, sl = (r.slots || {}).main || {};
      return { title: p.title, index: p.index == null ? 99 : p.index, text: sl.content != null ? sl.content : sl['*'] != null ? sl['*'] : r.content || r['*'] || '', ja: ((p.langlinks || []).find(l => l.lang === 'ja') || {}).title || ((p.langlinks || []).find(l => l.lang === 'ja') || {})['*'] || '' };
    });
  }
  /** 入れた名前が、言い換え（正規化・転送）のあと、どの記事に行き着いたか */
  function landed(json, names) {
    const qy = (json && json.query) || {}, out = new Set();
    for (let n of names) { for (const k of ['normalized', 'redirects']) for (const r of qy[k] || []) if (r.from === n) n = r.to; out.add(n); }
    return out;
  }
  function scorePage(p, info, q, direct) {
    const names = [baseTitle(p.title)].concat(info.name ? [info.name] : []);
    let ts = Math.max.apply(null, names.map(n => titleLevel(n, q.titles)));
    if (!ts && direct) ts = 3;
    // 洋楽は記事名が邦題のことがある：書き出しに原題があれば、合っているとみる（弱め）
    if (!ts && q.titles.some(t => key(t).length >= 3 && key(info.lead.slice(0, 400)).includes(key(t)))) ts = 1;
    let as = 0;
    // 入れたアーティストが、その曲を作った人（作詞・作曲）のときも、同じ曲とみる（作った人が自分でも歌っている曲）
    if (q.artists.length) as = artistHit(info.artist, q.artists) || artistHit(parenOf(p.title), q.artists) || info.lyricist.concat(info.composer).some(n => artistHit(n, q.artists)) ? 2 : textHasArtist(info.lead, q.artists) ? 1 : -1;
    // 確からしさ：3＝曲名もアーティストも合う、2＝曲名は合うがアーティストは書き出しにあるだけ（または入れていない）、1＝同じ名前の別の曲かもしれない
    let conf = 0;
    if (ts >= 2) conf = as === 2 ? 3 : as === -1 ? 1 : 2;
    else if (ts === 1) conf = as >= 1 ? 2 : q.artists.length ? 0 : 1;
    return { ts, as, conf };
  }
  async function wikipedia(lang, q, io) {
    const api = 'https://' + lang + '.wikipedia.org/w/api.php?format=json&formatversion=2&origin=*&action=query&prop=revisions' + (lang === 'en' ? '%7Clanglinks&lllang=ja&lllimit=max' : '') + '&rvprop=content&rvslots=main&redirects=1';
    // アーティストの書き方が 2 つ以上あるとき（スピッツ・spitz）は、その言語に合うものを先に使う
    const JP = /[\u3040-\u30ff\u3400-\u9fff]/, fits = a => JP.test(a) === (lang === 'ja');
    const arts = q.artists.filter(fits).concat(q.artists.filter(a => !fits(a))), artist = arts[0] || '', album = q.album || '';
    const probes = uniq(q.titles.flatMap(t => lang === 'ja'
      ? [t, t + ' (曲)', t + ' (楽曲)'].concat(arts.slice(0, 2).map(a => t + ' (' + a + 'の曲)'))
      : [t, t + ' (song)'].concat(arts.slice(0, 2).map(a => t + ' (' + a + ' song)'))));
    const albumProbes = album ? uniq(lang === 'ja' ? [album, album + ' (アルバム)'].concat(artist ? [album + ' (' + artist + 'のアルバム)'] : []) : [album, album + ' (album)'].concat(artist ? [album + ' (' + artist + ' album)'] : [])) : [];
    const res = await Promise.all([
      io.getJSON(api + '&rvsection=0&generator=search&gsrnamespace=0&gsrlimit=8&gsrsearch=' + enc((q.titles[0] + ' ' + artist).trim())),
      io.getJSON(api + '&rvsection=0&titles=' + enc(probes.concat(albumProbes).slice(0, 20).join('|'))),
    ].map(p => p.catch(e => e)));
    if (res.every(r => r instanceof Error)) throw res[0];
    const partial = res.find(r => r instanceof Error); // 片方だけ断られた：見つからなかったときは、つながらなかったと知らせる
    const direct = res[1] instanceof Error ? new Set() : landed(res[1], probes), seen = new Set(), cands = [];
    for (const r of res) if (!(r instanceof Error)) for (const p of pagesOf(r)) {
      if (seen.has(p.title) || !p.text) continue;
      seen.add(p.title);
      const info = pageInfo(p.text, q.titles), sc = scorePage(p, info, q, direct.has(p.title) && !!info.type);
      cands.push(Object.assign({ p, info }, sc));
    }
    const label = (page, extra) => (lang === 'en' ? 'ウィキペディア（英語版）' : 'ウィキペディア') + '「' + page + '」' + (extra || '');
    const full = async titles => pagesOf(await io.getJSON(api + '&titles=' + enc(titles.join('|'))));
    // 曲の記事
    const songs = cands.filter(c => c.conf > 0 && (c.info.type === 'song' || (c.ts >= 2 && (c.info.lyricist.length || c.info.composer.length)))).sort((a, b) => b.conf - a.conf || b.ts - a.ts || a.p.index - b.p.index);
    const best = songs[0];
    let out = null;
    if (best) {
      out = { src: 'wiki-' + lang, label: label(best.p.title), page: best.p.title, conf: best.conf, lyricist: best.info.lyricist, composer: best.info.composer, year: best.info.year, via: 'song', jaTitle: best.p.ja || '' };
      const unclear = lang === 'ja' && best.info.unclear;
      if (!out.lyricist.length || !out.composer.length || unclear) {
        // 頭の表に作詞・作曲がない記事（シングルの記事に多い）や、誰が作詞で誰が作曲かが表から分からない記事：本文の収録曲の欄を読む
        try {
          const text = ((await full([best.p.title]))[0] || {}).text || '', tc = trackCredits(text, q.titles), c = tc || firstCredits(text);
          if (unclear && tc && tc.lyricist.length && tc.composer.length) { out.lyricist = tc.lyricist; out.composer = tc.composer; }
          else if (c) { if (!out.lyricist.length) out.lyricist = c.lyricist; if (!out.composer.length) out.composer = c.composer; }
        } catch (e) { if (io.log) io.log(e); }
      }
    }
    if (out && out.conf >= 2 && (out.lyricist.length || out.composer.length)) return out;
    // 曲の記事がない（アルバムの中の 1 曲・シングルの 2 曲目）：アルバムやシングルの記事の、収録曲の欄から読む
    const okArtist = c => !q.artists.length ? albumProbes.some(a => key(baseTitle(c.p.title)) === key(a)) : c.as >= 1;
    let holders = cands.filter(c => c !== best && c.info.type && okArtist(c)).sort((a, b) => b.as - a.as || a.p.index - b.p.index).slice(0, 3);
    if (holders.length < 2 && q.artists.length) {
      try {
        const more = pagesOf(await io.getJSON(api + '&rvsection=0&generator=search&gsrnamespace=0&gsrlimit=6&gsrsearch=' + enc('"' + q.titles[0] + '" ' + artist)));
        for (const p of more) {
          if (seen.has(p.title) || !p.text) continue;
          seen.add(p.title);
          const info = pageInfo(p.text, q.titles), c = Object.assign({ p, info }, scorePage(p, info, q, false));
          if (c.info.type && okArtist(c)) holders.push(c);
        }
        holders = holders.sort((a, b) => b.as - a.as || a.p.index - b.p.index).slice(0, 3);
      } catch (e) { if (io.log) io.log(e); }
    }
    if (holders.length) {
      try {
        const texts = await full(holders.map(h => h.p.title));
        for (const h of holders) {
          const text = (texts.find(t => t.title === h.p.title) || {}).text || '', c = text && trackCredits(text, q.titles);
          if (!c) continue;
          const viaAlbum = { src: 'wiki-' + lang, label: label(h.p.title, 'の収録曲'), page: h.p.title, conf: h.as === 2 || !q.artists.length ? 2 : 1, lyricist: c.lyricist, composer: c.composer, year: h.info.year, via: 'album', jaTitle: '' };
          if (!out || viaAlbum.conf > out.conf || !(out.lyricist.length || out.composer.length)) { if (out && !viaAlbum.year) viaAlbum.year = out.conf >= viaAlbum.conf ? out.year : ''; out = viaAlbum; }
          break;
        }
      } catch (e) { if (io.log) io.log(e); }
    }
    if (out && (out.lyricist.length || out.composer.length || out.year)) return out;
    if (partial) throw partial;
    return null;
  }
  /** 記事の名前が分かっているとき（英語版の記事から、対応する日本語版の記事へ） */
  async function wikiPage(lang, page, q, io) {
    const api = 'https://' + lang + '.wikipedia.org/w/api.php?format=json&formatversion=2&origin=*&action=query&prop=revisions&rvprop=content&rvslots=main&redirects=1&titles=' + enc(page);
    const p = pagesOf(await io.getJSON(api))[0];
    if (!p || !p.text) return null;
    const info = pageInfo(p.text, q.titles);
    if (info.type !== 'song') return null;
    const out = { src: 'wiki-' + lang, label: 'ウィキペディア「' + p.title + '」', page: p.title, conf: 2, artistOk: artistHit(info.artist, q.artists) || artistHit(parenOf(p.title), q.artists), lyricist: info.lyricist, composer: info.composer, year: info.year, via: 'song', jaTitle: '' };
    if (!out.lyricist.length || !out.composer.length || info.unclear) {
      const tc = trackCredits(p.text, q.titles.concat(info.name ? [info.name] : [], [baseTitle(p.title)])), c = tc || firstCredits(p.text);
      if (info.unclear && tc && tc.lyricist.length && tc.composer.length) { out.lyricist = tc.lyricist; out.composer = tc.composer; }
      else if (c) { if (!out.lyricist.length) out.lyricist = c.lyricist; if (!out.composer.length) out.composer = c.composer; }
    }
    return out.lyricist.length || out.composer.length || out.year ? out : null;
  }

  // ---------- MusicBrainz
  async function musicbrainz(q, io) {
    const api = 'https://musicbrainz.org/ws/2/', quote = s => '"' + String(s).replace(/[\\"]/g, ' ') + '"';
    const names = r => (r['artist-credit'] || []).flatMap(c => [c.name, c.artist && c.artist.name, c.artist && c.artist['sort-name']].concat(((c.artist && c.artist.aliases) || []).map(a => a.name))).filter(Boolean);
    const yearOf = r => minYear(r['first-release-date'] || '');
    let more = false; // 録音が多くて、検索結果が途中までしか返っていない
    const search = async (withArtist, before) => {
      const tq = '(' + q.titles.slice(0, 2).map(t => 'recording:' + quote(t)).join(' OR ') + ')';
      const aq = withArtist && q.artists.length ? ' AND (' + q.artists.slice(0, 3).map(a => 'artist:' + quote(a) + ' OR artistname:' + quote(a)).join(' OR ') + ')' : '';
      const dq = before ? ' AND firstreleasedate:[1800 TO ' + (before - 1) + ']' : '';
      const rs = await io.getJSON(api + 'recording?fmt=json&limit=' + (aq ? 25 : 40) + '&query=' + enc(tq + aq + dq));
      more = (rs.count || 0) > (rs.recordings || []).length;
      return (rs.recordings || []).filter(r => (r.score == null || r.score >= 50) && titleLevel(r.title, q.titles) >= 2);
    };
    const mine = r => artistHit(names(r).join(' / '), q.artists) || names(r).some(n => artistHit(n, q.artists));
    let recs = await search(true), conf = q.artists.length ? 3 : 1;
    if (q.artists.length) recs = recs.filter(mine);
    // 録音の多い曲（ライブ盤・再発が何百もある曲）は、はじめの録音が検索結果に入っていないことがある：もっと早い年のものを探す（2 回まで）
    for (let n = 0; n < 2 && more && q.artists.length && recs.length; n++) {
      const y = recs.map(yearOf).filter(Boolean).sort()[0];
      if (!y) break;
      try {
        if (io.sleep) await io.sleep(1100);
        const older = (await search(true, +y)).filter(mine);
        if (!older.length) break;
        recs = recs.concat(older);
      } catch (e) { if (io.log) io.log(e); break; }
    }
    if (!recs.length && q.artists.length) {
      // アーティストの書き方が登録と違う（英字とカタカナなど）：曲名だけで探して、アーティストの合うものを選ぶ
      if (io.sleep) await io.sleep(1100);
      const all = await search(false);
      recs = all.filter(r => names(r).some(n => artistHit(n, q.artists)));
      if (!recs.length) { recs = all.filter(r => titleLevel(r.title, q.titles) === 3).slice(0, 1); conf = 1; }
    }
    if (!recs.length) return null;
    if (!q.artists.length) { // アーティストなし：いちばん上に出た曲と、同じアーティストの録音だけを使う
      const top = names(recs[0]);
      recs = recs.filter(r => names(r).some(n => artistHit(n, top)));
    }
    const order = recs.slice().sort((a, b) => titleLevel(b.title, q.titles) - titleLevel(a.title, q.titles) || (yearOf(a) || '9999').localeCompare(yearOf(b) || '9999'));
    const out = { src: 'musicbrainz', label: 'MusicBrainz', page: order[0].title, conf, lyricist: [], composer: [], year: order.map(yearOf).filter(Boolean).sort()[0] || '', via: 'song', artist: (names(order[0])[0] || '') };
    const add = (k, n) => { if (n && !out[k].some(x => key(x) === key(n))) out[k].push(n); };
    // 曲（作品）に登録された作詞・作曲。録音によっては曲に結び付いていないので、3 つまで順に見る
    for (const rec of order.filter((r, i, a) => !r.video && a.findIndex(x => x.id === r.id) === i).slice(0, 3)) {
      try {
        if (io.sleep) await io.sleep(1100);
        const d = await io.getJSON(api + 'recording/' + rec.id + '?fmt=json&inc=work-rels+work-level-rels+artist-rels');
        const rels = (d.relations || []).flatMap(r => r.work ? (r.work.relations || []) : [r]);
        for (const w of rels) {
          const n = w.artist && w.artist.name;
          if (w.type === 'lyricist' || w.type === 'writer') add('lyricist', n);
          if (w.type === 'composer' || w.type === 'writer') add('composer', n);
        }
        if (out.lyricist.length || out.composer.length) break;
      } catch (e) { if (io.log) io.log(e); break; }
    }
    return out.lyricist.length || out.composer.length || out.year ? out : null;
  }

  // ---------- iTunes Search：どの曲のことかを決める
  const JUNK = /カラオケ|オルゴール|karaoke|music\s*box|\bbgm\b|instrumental|インスト|\bcover|カバー|tribute|トリビュート|歌っちゃ王|着信|メロディ|melody|ピアノ|piano|オーケストラ|orchestra|made famous|originally performed|in the style of/i;
  const pickITunes = LK.pickITunes = function (results, raw) {
    const want = cleanTitle(raw.title), rk = key(raw.title), map = new Map();
    (results || []).forEach((r, i) => {
      if (!r || (r.kind && r.kind !== 'song') || !r.trackName || !r.artistName) return;
      let slug = ''; try { slug = decodeURIComponent((/\/artist\/([^\/?]+)\//.exec(r.artistViewUrl || '') || [])[1] || '').replace(/-/g, ' '); } catch (e) { /* 読めない名前は使わない */ }
      let level = titleLevel(r.trackName, want), artistOk = null;
      if (raw.artist) artistOk = artistHit(r.artistName, [raw.artist]) || artistHit(slug, [raw.artist]);
      else if (!level) {
        // 曲名の欄に「アーティスト - 曲名」とまとめて入っている：両方が含まれていれば、その曲
        const tk = key(cleanTitle(r.trackName)), ak = akey(r.artistName), sk = akey(slug);
        const a = ak && rk.includes(ak) ? ak : sk && rk.includes(sk) ? sk : '';
        if (tk.length >= 2 && a && rk.includes(tk) && tk.length + a.length >= rk.length * 0.7) { level = 3; artistOk = true; }
      }
      if (!level) return;
      const junk = JUNK.test(r.trackName.replace(cleanTitle(r.trackName), '')) || JUNK.test(r.artistName) || JUNK.test(r.collectionName || '');
      const id = key(cleanTitle(r.trackName)) + '|' + akey(r.artistName), y = minYear((r.releaseDate || '').slice(0, 4));
      let c = map.get(id);
      if (!c) { c = { title: cleanTitle(r.trackName), artist: r.artistName, alias: slug, year: '', album: '', rank: i, level, artistOk, junk, n: 0 }; map.set(id, c); }
      c.n++; c.level = Math.max(c.level, level); c.junk = c.junk && junk;
      if (y && (!c.year || y < c.year)) { c.year = y; c.album = String(r.collectionName || '').replace(/\s+-\s+(Single|EP)$/i, ''); }
    });
    let list = [...map.values()];
    if (raw.artist) list.sort((a, b) => (b.artistOk ? 1 : 0) - (a.artistOk ? 1 : 0) || b.level - a.level || a.rank - b.rank);
    else { if (list.some(c => !c.junk)) list = list.filter(c => !c.junk); list.sort((a, b) => b.level - a.level || a.rank - b.rank); }
    const best = list[0] && (raw.artist ? list[0].artistOk : true) ? list[0] : null;
    return { best, others: list.filter(c => c !== best).slice(0, 6), sure: !!best && (best.artistOk === true || list.filter(c => c.level === best.level).length === 1) };
  };
  async function itunes(raw, io) {
    const term = (cleanTitle(raw.title) + ' ' + (raw.artist || '')).trim();
    const d = await io.getJSON('https://itunes.apple.com/search?country=JP&lang=ja_jp&media=music&entity=song&limit=25&term=' + enc(term), 6000);
    return pickITunes(d.results, raw);
  }

  // ---------- まとめ
  const join = a => (a || []).join('、');
  /**
   * 曲の情報を調べる。
   *   input：{ title, artist }　io：{ getJSON(url, ms) → JSON, sleep(ms)（あれば）, log（あれば） }
   * 返り値：{ found, title, artist, lyricist, composer, year, conf（3〜1）, from:{lyricist,composer,year}, sources:[…],
   *           assumed（アーティストが空で、見当で決めた）, others:[{title,artist,year}]（同じ名前の別の曲）,
   *           alts:[{label,lyricist,composer,year}]（出どころで違う内容）, years:[{label,year}], failed:[…], reached }
   */
  LK.lookup = async function (input, io) {
    const raw = { title: String((input && input.title) || '').trim(), artist: String((input && input.artist) || '').trim() };
    const res = { found: false, title: '', artist: '', lyricist: '', composer: '', year: '', conf: 0, from: {}, sources: [], assumed: false, others: [], alts: [], years: [], failed: [], reached: 0 };
    if (!raw.title) return res;
    // 相手が混んでいて断られたとき（429・503）は、少し待って 1 回だけやり直す
    const get = io.getJSON;
    io = Object.assign({}, io, { getJSON: async (url, ms) => { try { return await get(url, ms); } catch (e) { if (!io.sleep || !/HTTP (429|503)/.test(String(e && e.message))) throw e; await io.sleep(1500); return get(url, ms); } } });
    const q = { titles: uniq([cleanTitle(raw.title)]), artists: raw.artist ? [raw.artist] : [], album: '' };
    // 1) どの曲のことか
    let it = null;
    try { it = await itunes(raw, io); res.reached++; } catch (e) { res.failed.push('iTunes'); if (io.log) io.log(e); }
    if (it && it.best) {
      const b = it.best;
      q.titles = uniq([b.title].concat(q.titles));
      q.artists = uniq(q.artists.concat([b.artist, b.alias]));
      q.album = key(b.album) === key(b.title) ? '' : b.album;
      res.title = b.title; res.artist = b.artist; res.assumed = !raw.artist && !it.sure;
      res.others = it.others.map(o => ({ title: o.title, artist: o.artist, year: o.year }));
    } else {
      if (it) res.others = it.others.map(o => ({ title: o.title, artist: o.artist, year: o.year }));
      const sp = !raw.artist && splitCombined(raw.title);
      if (sp) { q.titles = uniq([sp.title].concat(q.titles)); q.artists = [sp.artist]; }
    }
    // 2) 作詞・作曲・年
    const latin = q.titles.some(t => !/[\u3040-\u30ff\u3400-\u9fff]/.test(t));
    const run = (name, p) => p.then(r => { res.reached++; return r; }, e => { res.failed.push(name); if (io.log) io.log(e); return null; });
    let [wj, we, mb] = await Promise.all([
      run('ウィキペディア', wikipedia('ja', q, io)),
      latin ? run('ウィキペディア（英語版）', wikipedia('en', q, io)) : null,
      run('MusicBrainz', musicbrainz(q, io)),
    ]);
    // 英語版で確かに見つかった洋楽は、対応する日本語版の記事（邦題）も、同じ曲として読む
    // （カタカナで入れたアーティストは、英語版の記事とは合わないが、日本語版の記事と合えば、同じ曲と分かる）
    if (we && we.jaTitle && (!wj || wj.conf < 3)) {
      if (wj && wj.page === we.jaTitle) { const c = Math.max(wj.conf, we.conf); wj.conf = we.conf = c; }
      else {
        try {
          const x = await wikiPage('ja', we.jaTitle, q, io);
          if (x && (x.artistOk || we.conf >= 2)) { if (x.artistOk) we.conf = 3; x.conf = we.conf; if (!wj || wj.conf <= x.conf) wj = x; }
        } catch (e) { if (io.log) io.log(e); }
      }
    }
    const srcs = [wj, we, mb].filter(Boolean).sort((a, b) => b.conf - a.conf);
    for (const k of ['lyricist', 'composer']) {
      const s = srcs.find(x => x[k].length);
      if (s) { res[k] = join(s[k]); res.from[k] = s.label; res.conf = Math.max(res.conf, s.conf); }
    }
    // 年：確かな出どころの年のうち、いちばん早いもの
    const ys = srcs.filter(s => s.year).map(s => ({ label: s.label, year: s.year, conf: s.conf }));
    if (it && it.best && it.best.year) ys.push({ label: 'iTunes', year: it.best.year, conf: it.best.artistOk ? 3 : it.sure ? 2 : 1 });
    const top = Math.max.apply(null, ys.map(y => y.conf).concat(0)), good = ys.filter(y => y.conf >= Math.min(top, 2)).sort((a, b) => a.year.localeCompare(b.year));
    if (good.length) { res.year = good[0].year; res.from.year = good[0].label; res.conf = Math.max(res.conf, good[0].conf); }
    res.years = ys.map(y => ({ label: y.label, year: y.year }));
    res.sources = uniq([res.from.lyricist, res.from.composer, res.from.year].filter(Boolean));
    // 出どころで作詞・作曲が違うとき：選ばなかったほうも、候補として返す
    for (const s of srcs) {
      if (!s.lyricist.length && !s.composer.length) continue;
      const same = (!s.lyricist.length || sameNames(s.lyricist, res.lyricist.split('、'))) && (!s.composer.length || sameNames(s.composer, res.composer.split('、')));
      if (!same) res.alts.push({ label: s.label, lyricist: join(s.lyricist), composer: join(s.composer), year: s.year || res.year });
    }
    res.found = !!(res.lyricist || res.composer || res.year);
    return res;
  };

  LK._ = { findTemplates, tplArgs, plainItems, plainText, parseLabeled, wikipedia, musicbrainz, itunes, scorePage };
  if (typeof module !== 'undefined' && module.exports) module.exports = LK;
  G.SongLookup = LK;
})(typeof globalThis !== 'undefined' ? globalThis : this);
