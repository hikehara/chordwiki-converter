// テスト用の合成音源（著作物は使わない）：コードの和音＋ベース＋ドラム（キック・スネア・ハイハット）
'use strict';
const NOTE = { C: 0, 'C#': 1, Db: 1, D: 2, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
const midiHz = m => 440 * Math.pow(2, (m - 69) / 12);
/** コード名（メジャー・マイナー・7th のみ）→ ベースの音と和音の音（Hz） */
function chordNotes(name) {
  const m = /^([A-G][#b]?)(m?)(7?)$/.exec(name);
  if (!m) throw new Error('unsupported chord ' + name);
  const r = NOTE[m[1]], iv = [0, m[2] ? 3 : 4, 7].concat(m[3] ? [10] : []);
  return { bass: midiHz(36 + r), tones: iv.map(i => midiHz(48 + ((r + i) % 12)) ).concat(iv.map(i => midiHz(60 + ((r + i) % 12)))) };
}
/**
 * @param {{bpm:number, sr?:number, events:{beat:number, len:number, chord:string}[], beats:number, drums?:'rock'|'click'|'none', seed?:number}} o
 *   events：コードを鳴らす位置（拍。0.5 刻みで 8 分音符）と長さ（拍）。beats：全体の拍数。drums：rock＝キック 1・3 拍、スネア 2・4 拍、ハイハット 8 分
 *   bars：小節の頭の拍（ドラムの「1 拍目」を決める。省くと 4 拍ごと）
 * @returns {{x:Float32Array, side:Float32Array, sr:number}} x：モノラル（左右の平均）、side：左右の差の半分（和音だけが入る。ドラムとベースは中央）
 */
function song(o) {
  const sr = o.sr || 22050, spb = 60 / o.bpm, n = Math.ceil((o.beats * spb + 0.5) * sr);
  const mid = new Float32Array(n), side = new Float32Array(n);
  let seed = o.seed || 12345;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return ((seed >>> 16) & 0x7fff) / 16384 - 1; };
  for (const e of o.events) {
    const c = chordNotes(e.chord), i0 = Math.round(e.beat * spb * sr), len = Math.round(e.len * spb * sr);
    for (let i = 0; i < len && i0 + i < n; i++) {
      const t = i / sr, env = Math.min(1, t / 0.004) * Math.min(1, (len - i) / (0.01 * sr)) * (0.55 + 0.45 * Math.exp(-t / 0.5));
      let b = 0.5 * (Math.sin(2 * Math.PI * c.bass * t) + 0.5 * Math.sin(4 * Math.PI * c.bass * t) + 0.25 * Math.sin(6 * Math.PI * c.bass * t));
      let v = 0; for (const f of c.tones) v += 0.16 * (Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(4 * Math.PI * f * t));
      mid[i0 + i] += env * (b + 0.6 * v); side[i0 + i] += env * 0.4 * v; // 和音は左右に広げ、ベースは中央
    }
  }
  const heads = o.bars || Array.from({ length: Math.ceil(o.beats / 4) }, (_, i) => 4 * i);
  const posOf = b => { let h = 0; for (const x of heads) if (x <= b + 1e-9) h = x; return b - h; };
  const hit = (beat, kind) => {
    const i0 = Math.round(beat * spb * sr);
    if (kind === 'kick') for (let i = 0; i < 0.12 * sr && i0 + i < n; i++) { const t = i / sr; mid[i0 + i] += 0.9 * Math.sin(2 * Math.PI * (55 + 60 * Math.exp(-t / 0.02)) * t) * Math.exp(-t / 0.045); }
    if (kind === 'snare') for (let i = 0; i < 0.12 * sr && i0 + i < n; i++) { const t = i / sr; mid[i0 + i] += (0.5 * rnd() + 0.45 * Math.sin(2 * Math.PI * 190 * t)) * Math.exp(-t / 0.04); }
    if (kind === 'hat') { let p = 0; for (let i = 0; i < 0.03 * sr && i0 + i < n; i++) { const w = rnd(), hp = w - p; p = w; mid[i0 + i] += 0.25 * hp * Math.exp(-i / (0.008 * sr)); } }
    if (kind === 'click') for (let i = 0; i < 260 && i0 + i < n; i++) mid[i0 + i] += 0.5 * rnd() * Math.exp(-i / 66);
  };
  if (o.drums !== 'none') for (let b = 0; b < o.beats; b += 0.5) {
    const p = posOf(b);
    if (o.drums === 'click') { if (Number.isInteger(b)) hit(b, 'click'); continue; }
    hit(b, 'hat');
    if (p === 0 || p === 2) hit(b, 'kick');
    if (p === 1 || p === 3) hit(b, 'snare');
  }
  let mx = 0; for (let i = 0; i < n; i++) mx = Math.max(mx, Math.abs(mid[i]));
  for (let i = 0; i < n; i++) { mid[i] *= 0.8 / mx; side[i] *= 0.8 / mx; }
  return { x: mid, side, sr };
}
/** 小節ごとのコード（'C' または ['C','G'] で半分ずつ）から events を作る。bars：小節の拍数（省くと 4） */
function fromBars(list, lens) {
  const events = [], heads = []; let b = 0;
  list.forEach((c, i) => {
    const L = lens ? lens[i] : 4; heads.push(b);
    if (Array.isArray(c)) c.forEach((x, k) => events.push({ beat: b + k * L / c.length, len: L / c.length, chord: x }));
    else events.push({ beat: b, len: L, chord: c });
    b += L;
  });
  return { events, heads, beats: b };
}
module.exports = { song, fromBars, chordNotes };
