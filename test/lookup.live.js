// 「ネットで調べる」を、実際のデータベースに問い合わせて確かめる（手で動かす。自動テストには入れない）
//   node test/lookup.live.js                 … 下の曲の一覧を調べて、正解と比べる
//   node test/lookup.live.js "曲名" "アーティスト" … 1 曲だけ調べて、結果をそのまま出す
// 通信は curl（プロキシの設定は環境のものを使う）。同じ問い合わせは LOOKUP_CACHE のフォルダに覚えておく
'use strict';
const path = require('path'), fs = require('fs'), crypto = require('crypto'), { execFile } = require('child_process');
const LK = require(path.join(__dirname, '..', 'lookup.js'));
const CACHE = process.env.LOOKUP_CACHE || '';
const TRIES = 2; // 断られたときにやり直す回数（間をあけて、2 回まで）
let last = {};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function getJSON(url) {
  const f = CACHE && path.join(CACHE, crypto.createHash('sha1').update(url).digest('hex') + '.json');
  if (f && fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const host = new URL(url).host, gap = /itunes/.test(host) ? 5000 : /musicbrainz/.test(host) ? 1500 : 2000;
  let body = '';
  for (let n = 0; ; n++) {
    // 相手ごとに間をあける（公開の API は、続けて問い合わせると断られる）。断られたら、待ってやり直す
    const wait = (last[host] || 0) + gap - Date.now();
    last[host] = Math.max(Date.now(), last[host] || 0) + gap;
    if (wait > 0) await sleep(wait);
    try {
      body = await new Promise((res, rej) => execFile('curl', ['-sS', '-m', '25', '--fail', '-A', 'song-lookup-test/1.0 (manual accuracy check)', '-H', 'Accept: application/json', url], { maxBuffer: 64 * 1024 * 1024 }, (e, out) => e ? rej(new Error(host + ': ' + e.message.split('\n')[1])) : res(out)));
      break;
    } catch (e) {
      if (n >= TRIES || !/ (403|429|503)$/.test(e.message)) throw e;
    }
  }
  const j = JSON.parse(body);
  if (f) fs.writeFileSync(f, body);
  return j;
}
const io = { getJSON, sleep: async () => {}, log: e => process.env.LOOKUP_DEBUG && console.error('  !', e.message) };

// [曲名, アーティスト, 作詞, 作曲, 年]（正解。名前は、含まれていればよい。'' は確かめない）
const SONGS = [
  ['チェリー', 'スピッツ', '草野正宗', '草野正宗', '1996'],
  ['果てない空', '嵐', 'QQ', '100+', '2010'],
  ['糸', '中島みゆき', '中島みゆき', '中島みゆき', '1992'],
  ['Lemon', '米津玄師', '米津玄師', '米津玄師', '2018'],
  ['Pretender', 'Official髭男dism', '藤原聡', '藤原聡', '2019'],
  ['TSUNAMI', 'サザンオールスターズ', '桑田佳祐', '桑田佳祐', '2000'],
  ['ヘビーローテーション', 'AKB48', '秋元康', '山崎燿|山崎利明', '2010'],
  ['世界に一つだけの花', 'SMAP', '槇原敬之', '槇原敬之', '2002|2003'],
  ['木綿のハンカチーフ', '太田裕美', '松本隆', '筒美京平', '1975'],
  ['なごり雪', 'イルカ', '伊勢正三', '伊勢正三', '1974'],
  ['空も飛べるはず', 'スピッツ', '草野正宗', '草野正宗', '1994'],
  ['夜空ノムコウ', 'SMAP', 'スガシカオ', '川村結花', '1998'],
  ['ハナミズキ', '一青窈', '一青窈', 'マシコタツロウ', '2004'],
  ['丸の内サディスティック', '椎名林檎', '椎名林檎', '椎名林檎', '1999'],
  ['楓', 'スピッツ', '草野正宗', '草野正宗', '1998'],
  ['卒業写真', '荒井由実', '荒井由実|松任谷由実', '荒井由実|松任谷由実', '1975'],
  ['Yesterday', 'The Beatles', 'マッカートニー|McCartney', 'マッカートニー|McCartney', '1965'],
  ['Let It Be', 'ビートルズ', 'マッカートニー|McCartney', 'マッカートニー|McCartney', '1970'],
  ['Hotel California', 'Eagles', 'Henley|ヘンリー', 'Felder|フェルダー', '1976|1977'],
  ['Wonderwall', 'Oasis', 'Gallagher|ギャラガー', 'Gallagher|ギャラガー', '1995'],
  ['Tears in Heaven', 'Eric Clapton', 'Clapton|クラプトン', 'Clapton|クラプトン', '1991|1992'],
  ['チェリー (Remastered)', 'Spitz', '草野正宗', '草野正宗', '1996'],
  ['マリーゴールド', '', 'あいみょん', 'あいみょん', '2018'],
  ['米津玄師 - Lemon', '', '米津玄師', '米津玄師', '2018'],
  ['糸', '', '中島みゆき', '中島みゆき', '1992'],
  // 記事のない曲（アルバムの中の 1 曲・シングルの 2 曲目）
  ['猫になりたい', 'スピッツ', '草野正宗', '草野正宗', '1994'],
  ['彩り', 'Mr.Children', '桜井和寿', '桜井和寿', '2007'],
  ['星になれたら', 'Mr.Children', '桜井和寿', '桜井和寿|寺岡呼人', '1992'],
  // 別の人が歌っている曲（カバー）・作った人が自分でも歌っている曲
  ['糸', 'Bank Band', '中島みゆき', '中島みゆき', ''],
  ['やさしさに包まれたなら', '荒井由実', '荒井由実|松任谷由実', '荒井由実|松任谷由実', '1974'],
  // 作詞と作曲が別の人
  ['上を向いて歩こう', '坂本九', '永六輔', '中村八大', '1961'],
  ['赤いスイートピー', '松田聖子', '松本隆', '呉田軽穂|松任谷由実', '1982'],
  ['Stand by Me', 'Ben E. King', 'King|キング', 'Leiber|リーバー|Stoller|ストーラー', '1961'],
];
const ok = (got, want) => !want || want.split('|').some(w => LK.key(got).includes(LK.key(w)));
(async () => {
  if (process.argv[2]) { console.log(JSON.stringify(await LK.lookup({ title: process.argv[2], artist: process.argv[3] || '' }, io), null, 1)); return; }
  let good = 0, fields = 0, right = 0;
  for (const [title, artist, ly, co, yr] of SONGS) {
    const r = await LK.lookup({ title, artist }, io), f = [ok(r.lyricist, ly), ok(r.composer, co), ok(r.year, yr)];
    fields += 3; right += f.filter(Boolean).length; if (f.every(Boolean)) good++;
    console.log((f.every(Boolean) ? 'OK ' : 'NG ') + title + ' / ' + (artist || '（空）') + ' → ' + [r.lyricist, r.composer, r.year].map((v, i) => (f[i] ? '' : '✗') + (v || '—')).join(' | ') + '  [確度' + r.conf + (r.assumed ? '・見当' : '') + '] ' + r.sources.join('・') + (r.failed.length ? '  失敗:' + r.failed.join(',') : '') + (r.title ? '  ＝' + r.title + '／' + r.artist : ''));
  }
  console.log('\n全部合った曲 ' + good + '/' + SONGS.length + '　欄 ' + right + '/' + fields);
})();
