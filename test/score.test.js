// 譜割りのテスト（node --test test/）。音源は test/synth.js で合成する（歌詞も、このテストのために作ったもの）
'use strict';
const test = require('node:test'), assert = require('node:assert');
const path = require('path');
const FW = require(path.join(__dirname, '..', 'fuwari.js'));
const { song, fromBars } = require('./synth.js');

const PROG = ['C', 'G', 'Am', 'F'];
const analyze = (s, opt) => FW.analyze(s.x, s.sr, Object.assign({ side: FW.downsample(s.side, s.sr, 11025).y }, opt));

/**
 * 確認用の曲（120 BPM・8 ビート）：C G Am F を 5 回（20 小節）。
 *  - 8 小節目のあとに、2 拍の小節（F のまま）が 1 つ入る
 *  - 15 小節目の Am は、8 分音符 1 つ早く入る（食い）
 * 歌詞は 1 行 4 小節、1 小節に 4 文字（1 拍に 1 文字）
 */
function demo() {
  const list = [], lens = [];
  for (let i = 0; i < 20; i++) { list.push(PROG[i % 4]); lens.push(4); }
  list.splice(8, 0, 'F'); lens.splice(8, 0, 2);
  const b = fromBars(list, lens);
  const amBeat = b.heads[15]; // 2 拍の小節を数に入れて 16 番目＝もとの 15 小節目
  const am = b.events.find(e => e.beat === amBeat), g = b.events.find(e => e.beat === amBeat - 4);
  assert.strictEqual(am.chord, 'Am');
  am.beat -= 0.5; am.len += 0.5; g.len -= 0.5;
  const audio = song({ bpm: 120, events: b.events, beats: b.beats, drums: 'rock', bars: b.heads });
  const lyr = ['あさのひかりがまどからさしこんで', 'きょうもあたらしいいちにちがいま', 'ゆっくりとうごきだしているよ', 'みんなでうたをうたいましょうね', 'またあしたもここであいましょう'];
  const tokens = [], lines = [];
  let beat = 0;
  lyr.forEach((l, r) => {
    const cs = [...l]; let text = '';
    for (let k = 0; k < 4; k++) {
      text += '[' + PROG[k] + ']';
      cs.slice(4 * k, 4 * k + 4).forEach((c, i) => { const t = (beat + i) * 0.5; tokens.push({ t: c, s: t, e: t + 0.2 }); text += c; });
      beat += 4;
    }
    if (r === 1) beat += 2; // 2 行目のあとに 2 拍の小節
    lines.push(text);
  });
  return { audio, tokens, text: '{title:テストの歌}\n\n' + lines.join('\n') + '\n', shortBeat: 32 };
}
let cache = null;
async function prepared() {
  if (cache) return cache;
  const d = demo(), an = await analyze(d.audio), rec = FW.recognize(an, { beatsPerBar: 4 });
  return (cache = Object.assign(d, { an, rec }));
}
function convert(d, text, tokens) {
  const sheet = FW.parseSheet(text), lt = tokens ? FW.lyricTimes(sheet, tokens) : null;
  const res = FW.align(d.an, sheet, { beatsPerBar: 4, gaps: sheet.gaps, meter: d.rec.meter });
  return { out: FW.toChordWikiScore(res, sheet, { an: d.an, times: lt && lt.times }), res, sheet, lt };
}

test('テンポ：8 ビートの 120 を、付点 4 分（80）と取り違えない', async () => {
  const list = []; for (let i = 0; i < 24; i++) list.push(PROG[i % 4]);
  const b = fromBars(list);
  for (const bpm of [110, 120, 150]) {
    const an = await analyze(song({ bpm, events: b.events, beats: b.beats, drums: 'rock' }));
    assert.ok(Math.abs(an.bpm - bpm) < 2.5, bpm + ' → ' + an.bpm.toFixed(1));
  }
});

test('テンポ：速い 8 ビート（170）を、半分の速さで取らない。遅い 8 ビート（84）を、倍に取らない', async () => {
  const list = []; for (let i = 0; i < 48; i++) list.push(PROG[i % 4]);
  const b = fromBars(list);
  const fast = await analyze(song({ bpm: 170, events: b.events, beats: b.beats, drums: 'rock' }));
  assert.ok(Math.abs(fast.bpm - 170) < 3, '170 → ' + fast.bpm.toFixed(1));
  const slow = await analyze(song({ bpm: 84, events: b.events.filter(e => e.beat < 96), beats: 96, drums: 'rock' }));
  assert.ok(Math.abs(slow.bpm - 84) < 2, '84 → ' + slow.bpm.toFixed(1));
});

test('拍：音源の頭で鳴る拍から数える（自己テストと同じ形の音源）', async () => {
  const b = fromBars(['C', 'C', 'G', 'G', 'Am', 'Am', 'F', 'F']);
  const an = await analyze(song({ bpm: 100, events: b.events, beats: b.beats, drums: 'click' }));
  assert.ok(an.beats[0] < 0.05, 'first beat ' + an.beats[0]);
  const rec = FW.recognize(an, { beatsPerBar: 4 });
  assert.deepStrictEqual(rec.runs.map(r => r.name + ':' + (r.j1 - r.j0)).slice(0, 4), ['C:8', 'G:8', 'Am:8', 'F:8']);
  assert.strictEqual(rec.barStart, 0);
});

test('小節：4/4 の曲にはさまる 2 拍の小節を見つける', async () => {
  const d = await prepared();
  assert.ok(Math.abs(d.an.bpm - 120) < 2, 'bpm ' + d.an.bpm);
  assert.strictEqual(d.rec.meter.odd(), 1);
  const mt = d.rec.meter, i = mt.heads.findIndex((h, x) => x + 1 < mt.heads.length && h >= 0 && mt.len(x) === 2);
  assert.strictEqual(mt.heads[i], d.shortBeat);
});

test('書き出し：歌詞の中に小節線・食い・拍子の変わり目を書く', async () => {
  const d = await prepared();
  const { out } = convert(d, d.text, d.tokens);
  assert.strictEqual(out, [
    '{title:テストの歌}',
    '{c:BPM=120　4/4拍子　-：8分音符　←：8分シンコペーション}',
    '',
    '[|][C]あさのひ[|][G]かりがま[|][Am]どからさ[|][F]しこんで',
    '[|][C]きょうも[|][G]あたらし[|][Am]いいちに[|][F]ちがいま[(2/4)][|][----]',
    '[(4/4)][|][C]ゆっくり[|][G]とうごき[|][Am]だしてい[|][F]るよ',
    '[|][C]みんなで[|][G]うたをう[←][Am][|]たいまし[|][F]ょうね',
    '[|][C]またあし[|][G]たもここ[|][Am]であいま[|][F]しょう',
    '',
  ].join('\n'));
});

test('書き出し：歌の時刻がなくても、小節線の数と食いは同じ（置く文字は、コードの位置からの見当）', async () => {
  const d = await prepared();
  const a = convert(d, d.text, d.tokens).out, b = convert(d, d.text, null).out;
  const shape = t => t.split('\n').map(l => (l.match(/\[(\|\|?|←|\(\d\/\d\)|[-]+)\]/g) || []).join(''));
  assert.deepStrictEqual(shape(b), shape(a));
});

test('音源だけ：聴き取った譜面から同じ書き方で出力し、その出力を読み直しても変わらない', async () => {
  const d = await prepared();
  const g = FW.audioSheet(d.an, d.rec, d.tokens, { perLine: 4 });
  const first = convert(d, g.text, d.tokens).out;
  assert.match(first, /\[\(2\/4\)\]\[\|\]/);
  assert.match(first, /\[←\]\[Am\]/);
  for (const c of PROG) assert.ok(first.includes('[' + c + ']'), c);
  // 出力には譜割りの記号が入っているので、読み直すと「手で書いた譜割り」として、そのまま通る
  assert.strictEqual(convert(d, first, d.tokens).out, first);
});

test('歌のない小節：|[C]----　---- | の形で書き、最後の小節は白玉', async () => {
  const b = fromBars(['C', 'C', 'G', 'G', 'Am', 'Am', 'F', 'F', 'C']);
  const an = await analyze(song({ bpm: 100, events: b.events, beats: b.beats, drums: 'click' }));
  const rec = FW.recognize(an, { beatsPerBar: 4 });
  const sheet = FW.parseSheet('[C] [G] [Am] [F] [C]\n');
  const res = FW.align(an, sheet, { beatsPerBar: 4, gaps: sheet.gaps, meter: rec.meter });
  const out = FW.toChordWikiScore(res, sheet, { an, legend: false });
  assert.strictEqual(out, '|[C]----　---- |----　---- |[G]----　---- |----　---- |\n|[Am]----　---- |----　---- |[F]----　---- |----　---- |\n|[C]〇\n');
});

test('読み取り：手で書いた譜割りの行は、そのまま出す。曲の途中の {key:} も、その場所に残す', async () => {
  const d = await prepared();
  const hand = [
    '{title:テストの歌}',
    '{c:BPM=120　4/4拍子　-：8分音符　←：8分シンコペーション　>：アクセント　〇：白玉}',
    '{key:C}',
    '{c: [Verse 1] 4/4 kick beat}',
    'あさ[||][C]のひ(かり)[|][G][---]が[Am][-]ま[----]ど[|][F]から[←][C]さ[|][---]し[G][>]こん[N.C.][----]',
    '{key:G}',
    '{ci:Rock beat}',
    '|[C]----　---- |[G]----　[Am]---- | ----　---- |[F]〇',
  ];
  const sheet = FW.parseSheet(hand.join('\n') + '\n');
  assert.strictEqual(sheet.bpmHint, 120);
  assert.strictEqual(sheet.meta.key, 'C');
  assert.deepStrictEqual(sheet.lines.filter(l => l.fixed).map(l => l.raw), [hand[4], hand[7]]);
  assert.deepStrictEqual(sheet.blocks.map(b => b.chords.map(c => c.name).join(' ')), ['C G Am F C G', 'C G Am F']);
  assert.deepStrictEqual(sheet.gaps, [], '手で書いた行の前後には、補う枠を置かない');
  const res = FW.align(d.an, sheet, { beatsPerBar: 4, gaps: sheet.gaps, meter: d.rec.meter });
  const out = FW.toChordWikiScore(res, sheet, { an: d.an }).split('\n');
  for (const l of [hand[3], hand[4], hand[5], hand[6], hand[7]]) assert.ok(out.includes(l), l);
  assert.ok(out.includes('{c:BPM=120　4/4拍子　-：8分音符　←：8分シンコペーション　>：アクセント　〇：白玉}'));
});

test('前の版の書き方（歌詞の上に小節の行を置く）も、そのまま使える', async () => {
  const d = await prepared();
  const sheet = FW.parseSheet(d.text);
  const res = FW.align(d.an, sheet, { beatsPerBar: 4, gaps: sheet.gaps, meter: d.rec.meter });
  const out = FW.toChordWikiSheet(res, sheet, { perLine: 4, bars: 'row', barWidth: 'none' });
  assert.match(out, /^\| \[C\] \| \[G\] \| \[Am\] \| \[F\] \|$/m);
  // 読み直すと、上に添えた小節の行は外れて、歌詞の中のコードだけが残る
  assert.strictEqual(FW.parseSheet(out).blocks.length, sheet.blocks.length);
});

test('音源だけ（歌詞なし）：聴き取ったコード表から、小節を段落の途中で割らずに書く', async () => {
  const d = await prepared();
  const g = FW.audioSheet(d.an, d.rec, null, { perLine: 4 });
  const { out } = convert(d, g.text, null);
  const rows = out.split('\n').filter(l => /^\|/.test(l) || /----/.test(l));
  assert.ok(rows.length >= 5, out);
  for (const l of rows) assert.match(l, /^\|/, '行は小節線から始まる：' + l);
  assert.match(out, /\|\[\(2\/4\)\]\[F\]---- \|\[\(4\/4\)\]\[C\]----　---- \|/);
  assert.match(out, /\|\[F\]〇\n$/);
});
