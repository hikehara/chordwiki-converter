// 「ネットで調べる」（lookup.js）のテスト（node --test test/）。通信はしない：記事や検索結果は、このテストのために書いた見本
'use strict';
const test = require('node:test'), assert = require('node:assert');
const path = require('path');
const LK = require(path.join(__dirname, '..', 'lookup.js'));

test('曲名の飾りを外す（括弧の中が曲名の一部のときは残す）', () => {
  const c = LK.cleanTitle;
  assert.strictEqual(c('あおぞら (Remastered 2021)'), 'あおぞら');
  assert.strictEqual(c('01 あおぞら'), 'あおぞら');
  assert.strictEqual(c('1-03 あおぞら'), 'あおぞら');
  assert.strictEqual(c('あおぞら［Live］'), 'あおぞら');
  assert.strictEqual(c('Blue Sky - Remastered 2009'), 'Blue Sky');
  assert.strictEqual(c('Blue Sky feat. Someone'), 'Blue Sky');
  assert.strictEqual(c('あおぞら ～Album Mix～'), 'あおぞら');
  assert.strictEqual(c('Blue Sky［Official Video］'), 'Blue Sky');
  assert.strictEqual(c('I Want Sky (It\'s So Blue)'), 'I Want Sky (It\'s So Blue)');
  assert.strictEqual(c('366日'), '366日');
  assert.strictEqual(c('7 Years'), '7 Years');
});

test('曲名・アーティストの合い方', () => {
  assert.strictEqual(LK.titleLevel('Blue Sky (Remastered 2009)', 'Blue Sky'), 3);
  assert.strictEqual(LK.titleLevel('ＢＬＵＥ　ＳＫＹ', 'blue sky'), 3);
  assert.strictEqual(LK.titleLevel('あおぞら/ゆうやけ', 'ゆうやけ'), 3, '両 A 面の片方');
  assert.strictEqual(LK.titleLevel('あおぞら ～きみへ～', 'あおぞら'), 2, '副題が付いているだけ');
  assert.strictEqual(LK.titleLevel('Blue Sky Once More', 'Blue Sky'), 0, '別の曲');
  assert.strictEqual(LK.titleLevel('あおぞら電話', 'あおぞら'), 0);
  assert.ok(LK.artistHit('The Blue Birds', ['blue birds']));
  assert.ok(LK.artistHit('青', ['青']));
  assert.ok(!LK.artistHit('青山', ['青']), '1 文字の名前は、同じときだけ');
  assert.ok(LK.artistHit('青井そら & 山田うみ', ['青井そら']));
  assert.deepStrictEqual(LK.splitCombined('【MV】青井そら - Blue Sky'), { artist: '青井そら', title: 'Blue Sky' });
  assert.deepStrictEqual(LK.splitCombined('青井そら「あおぞら」'), { artist: '青井そら', title: 'あおぞら' });
});

test('作詞・作曲の欄の書き方を読み分ける', () => {
  const p = (v, n) => { const c = LK.parseCreditValue(v, n); return [c.lyricist.join('、'), c.composer.join('、'), c.untagged.join('、')]; };
  assert.deepStrictEqual(p('[[青井そら]]'), ['', '', '青井そら']);
  assert.deepStrictEqual(p('[[青井そら]]（作詞）<br />[[山田うみ]]（作曲）'), ['青井そら', '山田うみ', ''], '名前のあとに役割');
  assert.deepStrictEqual(p('作詞：[[青井そら]]<br />作曲：[[山田うみ]]'), ['青井そら', '山田うみ', ''], '役割のあとに名前');
  assert.deepStrictEqual(p('[[青井そら]]（作詞・作曲）<br />[[川口みず]] & 青い鳥（編曲）'), ['青井そら', '青井そら', ''], '編曲は読み飛ばす');
  assert.deepStrictEqual(p('[[青井そら]]（作詞）<br>[[山田うみ]]（作曲・編曲）'), ['青井そら', '山田うみ', '']);
  assert.deepStrictEqual(p('[[青井そら]]（#1）<br />[[山田うみ]]（#2）'), ['', '', '青井そら'], '曲の番号：1 曲目の分');
  assert.deepStrictEqual(p('[[青井そら]]（#1）<br />[[山田うみ]]（#2）', 2), ['', '', '山田うみ']);
  assert.deepStrictEqual(p('{{hlist|[[Sora Aoi]]|[[Umi Yamada]]}}'), ['', '', 'Sora Aoi、Umi Yamada']);
  assert.deepStrictEqual(p('{{Plainlist|\n* [[Sora Aoi]]\n* [[Umi Yamada (producer)|Umi Yamada]]\n}}'), ['', '', 'Sora Aoi、Umi Yamada']);
  assert.deepStrictEqual(p('Sora Aoi (lyrics), Umi Yamada (music)'), ['Sora Aoi', 'Umi Yamada', '']);
  assert.deepStrictEqual(p('[[青井そら]]<ref>出典</ref>（[[青い鳥 (バンド)|青い鳥]]）'), ['', '', '青井そら'], '役割でない括弧');
  assert.deepStrictEqual(p('{{仮リンク|ソラ・アオイ|en|Sora Aoi}}、ウミ・ヤマダ'), ['', '', 'ソラ・アオイ、ウミ・ヤマダ'], '外国の人の名前の「・」では分けない');
});

const SINGLE = `{{Infobox Single
| Name = あおぞら
| Artist = [[青い鳥 (バンド)|青い鳥]]
| Album = [[そらいろ]]
| B-side = ゆうやけ
| Released = [[1996年]][[4月10日]]<br />[[2005年]]（再発）
| Genre = [[J-POP]]
| Writer = [[青井そら]]（作詞）<br />[[山田うみ]]（作曲）
| Producer = 川口みず
}}
「'''あおぞら'''」は、[[青い鳥 (バンド)|青い鳥]]の 3 作目のシングル。
== 収録曲 ==
# '''あおぞら''' [4:20]
#: 作詞：青井そら、作曲：山田うみ、編曲：川口みず
# '''ゆうやけ''' [3:58]
#: 作詞・作曲：山田うみ、編曲：青い鳥
`;
const ALBUM = `{{Infobox Album
| Name = そらいろ
| Type = studio
| Artist = 青い鳥
| Released = [[1997年]][[10月1日]]
}}
『'''そらいろ'''』は、青い鳥の 2 作目のアルバム。
== 収録曲 ==
全作詞・作曲：[[青井そら]]、全編曲：川口みず（特記以外）
# '''はじまり''' (1:02)
# '''あおぞら''' (4:20)
# '''ほしぞら''' (5:10)
#* 作詞：[[山田うみ]] / 作曲：[[青井そら]] / 編曲：青い鳥
# 「みずうみ」
#: （作詞・作曲：川口みず）
`;

test('記事の頭の表を読む', () => {
  const i = LK.pageInfo(SINGLE, 'あおぞら');
  assert.strictEqual(i.type, 'song');
  assert.strictEqual(i.name, 'あおぞら');
  assert.strictEqual(i.artist, '青い鳥');
  assert.deepStrictEqual([i.lyricist, i.composer], [['青井そら'], ['山田うみ']]);
  assert.strictEqual(i.year, '1996', '再発の年でなく、はじめの年');
  const en = LK.pageInfo(`{{Infobox song\n| name = Blue Sky\n| artist = [[The Blue Birds]]\n| released = {{Start date|1965|8|6|df=y}} (US)\n| writer = {{hlist|[[Sora Aoi]]|[[Umi Yamada]]}}\n}}\n"'''Blue Sky'''" is a song by the Blue Birds.`, 'Blue Sky');
  assert.deepStrictEqual([en.type, en.artist, en.lyricist.join('、'), en.composer.join('、'), en.year], ['song', 'The Blue Birds', 'Sora Aoi、Umi Yamada', 'Sora Aoi、Umi Yamada', '1965']);
  assert.strictEqual(LK.pageInfo(ALBUM, 'あおぞら').type, 'album');
});

test('収録曲の欄から、その曲の作詞・作曲を読む', () => {
  const t = (src, title) => { const c = LK.trackCredits(src, title); return c && [c.lyricist.join('、'), c.composer.join('、')]; };
  assert.deepStrictEqual(t(SINGLE, 'ゆうやけ'), ['山田うみ', '山田うみ'], '2 曲目の分（1 曲目の分を拾わない）');
  assert.deepStrictEqual(t(SINGLE, 'あおぞら'), ['青井そら', '山田うみ']);
  assert.deepStrictEqual(t(ALBUM, 'あおぞら'), ['青井そら', '青井そら'], '「全作詞・作曲」を使う');
  assert.deepStrictEqual(t(ALBUM, 'ほしぞら'), ['山田うみ', '青井そら'], '曲ごとに書いてあれば、そちら');
  assert.deepStrictEqual(t(ALBUM, 'みずうみ'), ['川口みず', '川口みず']);
  assert.strictEqual(t(ALBUM, 'ない曲'), null);
  const TL = `{{tracklist\n| all_lyrics = [[青井そら]]\n| title1 = はじまり\n| music1 = 山田うみ\n| title2 = あおぞら\n| music2 = [[川口みず]]\n| length2 = 4:20\n}}`;
  assert.deepStrictEqual(t(TL, 'あおぞら'), ['青井そら', '川口みず']);
  const TL2 = `{{tracklist\n| 1 = 全作詞: 青井そら、\n| all_music = 青井そら\n| title1 = [[はじまり (曲)|はじまり]]\n| title2 = [[そらいろ|あおぞら]]\n| music2 = 青井そら・[[山田うみ]]\n}}`;
  assert.deepStrictEqual(t(TL2, 'あおぞら'), ['青井そら', '青井そら、山田うみ'], '「全作詞」が見出しの欄に文字で書いてある・漢字の名前を「・」でつないである');
  assert.deepStrictEqual(t(TL2, 'はじまり'), ['青井そら', '青井そら']);
  const HALF = `== 収録曲 ==\n全作詞：青井そら\n# あおぞら\n#: 作曲：山田うみ\n`;
  assert.deepStrictEqual(t(HALF, 'あおぞら'), ['青井そら', '山田うみ'], '片方だけ書いてある曲は、もう片方を「全作詞」から');
  const TB = `{| class="wikitable"\n! # !! タイトル !! 作詞 !! 作曲 !! 時間\n|-\n| 1 || はじまり || 青井そら || 山田うみ || 1:02\n|-\n| 2 || 「あおぞら」 || [[川口みず]] || 山田うみ || 4:20\n|}`;
  assert.deepStrictEqual(t(TB, 'あおぞら'), ['川口みず', '山田うみ']);
});

test('iTunes の検索結果から、どの曲のことかを決める', () => {
  const rs = [
    { kind: 'song', trackName: 'あおぞら (Remastered)', artistName: '青い鳥', collectionName: 'ベスト・オブ・青い鳥', releaseDate: '2017-07-05T12:00:00Z', artistViewUrl: 'https://music.apple.com/jp/artist/the-blue-birds/1?uo=4' },
    { kind: 'song', trackName: 'あおぞら', artistName: '青い鳥', collectionName: 'そらいろ', releaseDate: '1996-04-10T12:00:00Z', artistViewUrl: 'https://music.apple.com/jp/artist/the-blue-birds/1?uo=4' },
    { kind: 'song', trackName: 'あおぞら', artistName: '赤い花', collectionName: 'はなたば', releaseDate: '2008-01-01T12:00:00Z', artistViewUrl: 'https://music.apple.com/jp/artist/akai-hana/2?uo=4' },
    { kind: 'song', trackName: 'あおぞら (カラオケ)', artistName: 'カラオケ名人', collectionName: 'カラオケ', releaseDate: '2010-01-01T12:00:00Z' },
    { kind: 'song', trackName: 'あおぞらの下で', artistName: '青い鳥', collectionName: 'そらいろ', releaseDate: '1997-10-01T12:00:00Z' },
  ];
  let r = LK.pickITunes(rs, { title: 'あおぞら', artist: '青い鳥' });
  assert.deepStrictEqual([r.best.title, r.best.artist, r.best.year, r.best.album, r.sure], ['あおぞら', '青い鳥', '1996', 'そらいろ', true], 'いちばん早い年と、そのアルバム');
  assert.deepStrictEqual(r.others.map(o => o.artist), ['赤い花', 'カラオケ名人']);
  r = LK.pickITunes(rs, { title: 'あおぞら', artist: 'The Blue Birds' });
  assert.strictEqual(r.best.artist, '青い鳥', '英字で入れても、同じアーティストと分かる');
  r = LK.pickITunes(rs, { title: 'あおぞら', artist: '' });
  assert.deepStrictEqual([r.best.artist, r.sure, r.others.map(o => o.artist)], ['青い鳥', false, ['赤い花']], 'アーティストなし：見当（カラオケは外す）');
  r = LK.pickITunes(rs, { title: '【MV】青い鳥 - あおぞら', artist: '' });
  assert.deepStrictEqual([r.best.title, r.best.artist, r.sure], ['あおぞら', '青い鳥', true], '1 つの欄にまとめて入っているとき');
  r = LK.pickITunes(rs, { title: 'あおぞら', artist: '白い雲' });
  assert.strictEqual(r.best, null, 'アーティストの合うものがない');
});

// ---- 通信のまね：URL を見て、見本を返す
const wikiPages = (pages, extra) => Object.assign({ query: Object.assign({ pages: pages.map((p, i) => ({ pageid: i + 1, title: p.title, index: i + 1, revisions: [{ slots: { main: { content: p.text } } }], langlinks: p.ja ? [{ lang: 'ja', title: p.ja }] : undefined })) }, extra || {}) });
function fakeIO(world) {
  const calls = [];
  return {
    calls,
    getJSON: async url => {
      const u = new URL(url), host = u.host, sp = u.searchParams;
      calls.push(host);
      if (world.down && world.down.includes(host)) throw new Error('HTTP 503');
      if (host === 'itunes.apple.com') return { results: world.itunes || [] };
      if (/wikipedia/.test(host)) {
        const all = (world[host] || []), sec0 = sp.get('rvsection') === '0', cut = p => ({ title: p.title, ja: p.ja, text: sec0 ? p.text.split(/\n==/)[0] : p.text });
        if (sp.get('generator')) { const qs = sp.get('gsrsearch').replace(/"/g, '').split(/\s+/); return wikiPages(all.filter(p => qs.every(w => p.text.includes(w) || p.title.includes(w))).map(cut)); }
        const names = sp.get('titles').split('|');
        return wikiPages(all.filter(p => names.includes(p.title)).map(cut));
      }
      if (host === 'musicbrainz.org') {
        if (/\/recording\/[^?]+\?/.test(url)) return (world.mbWork || {})[/recording\/([^?]+)/.exec(url)[1]] || { relations: [] };
        const qy = sp.get('query'), before = /firstreleasedate:\[1800 TO (\d+)\]/.exec(qy);
        // 見本の検索は、新しい録音から先に、limit 件だけ返す（録音の多い曲で、はじめの録音が入らないことのまね）
        const hit = (world.mb || []).filter(r => (!/artist:/.test(qy) || r['artist-credit'].some(c => qy.includes('"' + c.name + '"'))) && (!before || +r['first-release-date'].slice(0, 4) <= +before[1]));
        return { count: hit.length, recordings: hit.slice(0, world.mbLimit || 99) };
      }
      throw new Error('知らない相手：' + host);
    },
  };
}
const IT = [
  { kind: 'song', trackName: 'あおぞら', artistName: '青い鳥', collectionName: 'そらいろ', releaseDate: '1996-04-10T12:00:00Z', artistViewUrl: 'https://music.apple.com/jp/artist/the-blue-birds/1?uo=4' },
  { kind: 'song', trackName: 'ゆうやけ', artistName: '青い鳥', collectionName: 'あおぞら - Single', releaseDate: '1996-04-10T12:00:00Z', artistViewUrl: 'https://music.apple.com/jp/artist/the-blue-birds/1?uo=4' },
  { kind: 'song', trackName: 'ほしぞら', artistName: '青い鳥', collectionName: 'そらいろ', releaseDate: '1997-10-01T12:00:00Z', artistViewUrl: 'https://music.apple.com/jp/artist/the-blue-birds/1?uo=4' },
  { kind: 'song', trackName: 'あおぞら', artistName: '赤い花', collectionName: 'はなたば', releaseDate: '2008-01-01T12:00:00Z' },
];
const OTHER = `{{Infobox Single\n| Name = あおぞら\n| Artist = [[赤い花]]\n| Released = [[2008年]]\n| Writer = 花田はな\n}}\n「'''あおぞら'''」は、赤い花のシングル。`;
const JA = [{ title: 'あおぞら (赤い花の曲)', text: OTHER }, { title: 'あおぞら (青い鳥の曲)', text: SINGLE }, { title: 'そらいろ', text: ALBUM }, { title: 'あおぞら', text: '\'\'\'青空\'\'\'（あおぞら）は、晴れた日の空。青い鳥や赤い花の曲名にもなっている。' }];

test('調べる：同じ名前の別の曲ではなく、アーティストの合う曲を選ぶ', async () => {
  const io = fakeIO({ itunes: IT, 'ja.wikipedia.org': JA, mb: [] });
  const r = await LK.lookup({ title: 'あおぞら', artist: '青い鳥' }, io);
  assert.deepStrictEqual([r.found, r.lyricist, r.composer, r.year, r.conf], [true, '青井そら', '山田うみ', '1996', 3]);
  assert.match(r.sources[0], /あおぞら \(青い鳥の曲\)/);
  assert.deepStrictEqual(r.others.map(o => o.artist), ['赤い花'], '同じ名前の別の曲は、候補として返す');
  const r2 = await LK.lookup({ title: 'あおぞら', artist: '赤い花' }, io);
  assert.deepStrictEqual([r2.lyricist, r2.composer, r2.year], ['花田はな', '花田はな', '2008']);
});

test('調べる：記事のない曲は、シングル・アルバムの記事の収録曲の欄から読む', async () => {
  const io = fakeIO({ itunes: IT, 'ja.wikipedia.org': JA, mb: [] });
  let r = await LK.lookup({ title: 'ゆうやけ', artist: '青い鳥' }, io);
  assert.deepStrictEqual([r.lyricist, r.composer, r.year], ['山田うみ', '山田うみ', '1996'], 'シングルの 2 曲目');
  assert.match(r.from.lyricist, /の収録曲$/);
  r = await LK.lookup({ title: 'ほしぞら', artist: '青い鳥' }, io);
  assert.deepStrictEqual([r.lyricist, r.composer, r.year], ['山田うみ', '青井そら', '1997'], 'アルバムの中の 1 曲');
});

test('調べる：アーティストが空のときは、見当で決めて、そう知らせる', async () => {
  const io = fakeIO({ itunes: IT, 'ja.wikipedia.org': JA, mb: [] });
  const r = await LK.lookup({ title: 'あおぞら', artist: '' }, io);
  assert.deepStrictEqual([r.title, r.artist, r.assumed, r.lyricist, r.year], ['あおぞら', '青い鳥', true, '青井そら', '1996']);
});

test('調べる：MusicBrainz の曲（作品）の登録と、出どころで違うときの候補', async () => {
  const mb = [
    { id: 'r-live', score: 100, title: 'あおぞら (live)', 'first-release-date': '2001-03-01', 'artist-credit': [{ name: '青い鳥', artist: { name: '青い鳥', 'sort-name': 'Aoi Tori' } }] },
    { id: 'r-1', score: 100, title: 'あおぞら', 'first-release-date': '1996-04-10', 'artist-credit': [{ name: '青い鳥', artist: { name: '青い鳥', 'sort-name': 'Aoi Tori' } }] },
    { id: 'r-x', score: 100, title: 'あおぞら', 'first-release-date': '1972', 'artist-credit': [{ name: '黒い森', artist: { name: '黒い森', 'sort-name': 'Kuroi Mori' } }] },
  ];
  const mbWork = { 'r-1': { relations: [{ type: 'performance', work: { relations: [{ type: 'lyricist', artist: { name: '青井そら' } }, { type: 'composer', artist: { name: '川口みず' } }, { type: 'arranger', artist: { name: '誰か' } }] } }] } };
  // ウィキペディアにつながらないとき：MusicBrainz だけで答える（別のアーティストの 1972 年は拾わない）
  let r = await LK.lookup({ title: 'あおぞら', artist: '青い鳥' }, fakeIO({ itunes: IT, mb, mbWork, down: ['ja.wikipedia.org'] }));
  assert.deepStrictEqual([r.lyricist, r.composer, r.year, r.failed], ['青井そら', '川口みず', '1996', ['ウィキペディア']]);
  // 両方あるとき：ウィキペディアを使い、違う内容は候補にする
  r = await LK.lookup({ title: 'あおぞら', artist: '青い鳥' }, fakeIO({ itunes: IT, 'ja.wikipedia.org': JA, mb, mbWork }));
  assert.deepStrictEqual([r.lyricist, r.composer], ['青井そら', '山田うみ']);
  assert.deepStrictEqual(r.alts.map(a => [a.label, a.lyricist, a.composer]), [['MusicBrainz', '青井そら', '川口みず']]);
});

test('調べる：英字の曲名は英語版も見て、対応する日本語版の記事（邦題）を読む', async () => {
  const EN = [{ title: 'Blue Sky (The Blue Birds song)', ja: 'ブルー・スカイ (ブルー・バーズの曲)', text: `{{Infobox song\n| name = Blue Sky\n| artist = [[The Blue Birds]]\n| released = {{Start date|1965|8|6}}\n| writer = {{hlist|[[Sora Aoi]]|[[Umi Yamada]]}}\n}}\n"'''Blue Sky'''" is a song by the Blue Birds.` }];
  const JA2 = [{ title: 'ブルー・スカイ (ブルー・バーズの曲)', text: `{{Infobox Song\n| Name = ブルー・スカイ\n| Artist = [[ブルー・バーズ]]\n| Released = 1965年8月6日\n| Writer = [[ソラ・アオイ]]<br />[[ウミ・ヤマダ]]\n}}\n「'''ブルー・スカイ'''」は、ブルー・バーズの楽曲。` }];
  const r = await LK.lookup({ title: 'Blue Sky', artist: 'The Blue Birds' }, fakeIO({ itunes: [], 'en.wikipedia.org': EN, 'ja.wikipedia.org': JA2, mb: [] }));
  assert.deepStrictEqual([r.lyricist, r.composer, r.year, r.conf], ['ソラ・アオイ、ウミ・ヤマダ', 'ソラ・アオイ、ウミ・ヤマダ', '1965', 3]);
  assert.deepStrictEqual(r.alts.map(a => a.lyricist), ['Sora Aoi、Umi Yamada'], '英語版の書き方も候補に出す');
});

test('調べる：どこにもつながらない・見つからない', async () => {
  let r = await LK.lookup({ title: 'あおぞら', artist: '青い鳥' }, fakeIO({ down: ['itunes.apple.com', 'ja.wikipedia.org', 'musicbrainz.org'] }));
  assert.deepStrictEqual([r.found, r.reached, r.failed.length], [false, 0, 3]);
  r = await LK.lookup({ title: 'どこにもない曲', artist: '青い鳥' }, fakeIO({ itunes: IT, 'ja.wikipedia.org': JA, mb: [] }));
  assert.deepStrictEqual([r.found, r.reached > 0], [false, true]);
});

test('調べる：録音の多い曲は、検索結果に入っていない、はじめの録音の年まで探す', async () => {
  const rec = (id, y) => ({ id, score: 100, title: 'Blue Sky', 'first-release-date': y, 'artist-credit': [{ name: 'The Blue Birds', artist: { name: 'The Blue Birds' } }] });
  const mb = [rec('r3', '2009-09-09'), rec('r2', '1987-02-26'), rec('r1', '1965-08-06')];
  const r = await LK.lookup({ title: 'Blue Sky', artist: 'The Blue Birds' }, fakeIO({ itunes: [], mb, mbLimit: 1, mbWork: { r1: { relations: [{ work: { relations: [{ type: 'writer', artist: { name: 'Sora Aoi' } }] } }] } } }));
  assert.deepStrictEqual([r.year, r.lyricist, r.composer], ['1965', 'Sora Aoi', 'Sora Aoi']);
});

test('調べる：カタカナで入れたアーティストは、英語版から行き着いた日本語版の記事で確かめる', async () => {
  const EN = [{ title: 'Blue Sky (song)', ja: 'ブルー・スカイ (曲)', text: `{{Infobox song\n| name = Blue Sky\n| artist = [[The Blue Birds]]\n| released = 1965\n| songwriter = [[Sora Aoi]]\n}}\n"'''Blue Sky'''" is a song.` }];
  const JA2 = [{ title: 'ブルー・スカイ (曲)', text: `{{Infobox Single\n| Name = ブルー・スカイ\n| Artist = [[ブルー・バーズ]]\n| Released = 1965年\n| Writer = [[ソラ・アオイ]]\n}}\n「'''ブルー・スカイ'''」は楽曲。` }];
  const r = await LK.lookup({ title: 'Blue Sky', artist: 'ブルー・バーズ' }, fakeIO({ itunes: [], 'en.wikipedia.org': EN, 'ja.wikipedia.org': JA2, mb: [] }));
  assert.deepStrictEqual([r.lyricist, r.year, r.conf], ['ソラ・アオイ', '1965', 3]);
  // 日本語版の記事のアーティストも違うときは、確かとはしない
  const r2 = await LK.lookup({ title: 'Blue Sky', artist: 'べつのバンド' }, fakeIO({ itunes: [], 'en.wikipedia.org': EN, 'ja.wikipedia.org': JA2, mb: [] }));
  assert.ok(r2.conf <= 1);
});

test('調べる：頭の表に役割なしで 2 人並んでいるときは、収録曲の欄で、誰が作詞で誰が作曲かを確かめる', async () => {
  const PAGE = `{{Infobox Single\n| Name = ゆうぐれ\n| Artist = [[青い鳥]]\n| Released = 1999年\n| Writer = [[青井そら]]<br />[[山田うみ]]\n}}\n「'''ゆうぐれ'''」は、青い鳥のシングル。\n== 収録曲 ==\n# '''ゆうぐれ'''\n#: 作詞：青井そら / 作曲：山田うみ / 編曲：青い鳥\n`;
  const io = fakeIO({ itunes: [], 'ja.wikipedia.org': [{ title: 'ゆうぐれ (青い鳥の曲)', text: PAGE }], mb: [] });
  const r = await LK.lookup({ title: 'ゆうぐれ', artist: '青い鳥' }, io);
  assert.deepStrictEqual([r.lyricist, r.composer, r.year], ['青井そら', '山田うみ', '1999']);
  // 収録曲の欄に書いていなければ、表のとおり（2 人の共作）
  const io2 = fakeIO({ itunes: [], 'ja.wikipedia.org': [{ title: 'ゆうぐれ (青い鳥の曲)', text: PAGE.split('== 収録曲')[0] }], mb: [] });
  const r2 = await LK.lookup({ title: 'ゆうぐれ', artist: '青い鳥' }, io2);
  assert.deepStrictEqual([r2.lyricist, r2.composer], ['青井そら、山田うみ', '青井そら、山田うみ']);
});
