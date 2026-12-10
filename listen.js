// ChordWiki 変換ツール：再生中の音を聴き取る（YouTube の動画など）
//  - 動画を保存（ダウンロード）するのではなく、再生している音をその場で聴き取って、解析用の音源にする
//    ・パソコンの Chrome・Edge：タブの音をそのまま取り込む（画面共有の仕組み。音は劣化しない）
//    ・それ以外（iPhone・iPad・Safari など）：マイクで、スピーカーから出した音を聴き取る
//  - 聴き取った音は、この端末のメモリの中だけに置く（どこにも送らず、ファイルにも残さない）
//  - 画面の部品（ボタンや表示）は index.html が受け持つ。ここは、URL の読み取り・プレーヤーとのやり取り・録音だけ
(function (G) {
  'use strict';
  const L = {};

  // ---------------------------------------------------------------- URL と曲名
  /**
   * YouTube の URL（または動画 ID）から、動画 ID（11 文字）を取り出す。読めなければ null
   * 共有シートから貼り付けた「タイトル＋URL」の形でも、URL の部分を拾う
   */
  L.videoId = function (s) {
    s = String(s || '').trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
    const m = /https?:\/\/[^\s<>"']+/i.exec(s) || /(?:[a-z0-9-]+\.)*(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\/[^\s<>"']*/i.exec(s);
    if (!m) return null;
    let u;
    try { u = new URL(/^https?:\/\//i.test(m[0]) ? m[0] : 'https://' + m[0]); } catch (e) { return null; }
    const h = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
    const p = u.pathname.split('/').filter(Boolean);
    let id = null;
    if (h === 'youtu.be') id = p[0];
    else if (h === 'youtube.com' || h === 'youtube-nocookie.com') {
      if (p[0] === 'watch') id = u.searchParams.get('v');
      else if (['shorts', 'embed', 'live', 'v'].includes(p[0])) id = p[1];
    }
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  };

  /**
   * 動画のタイトルと投稿者名から、曲名とアーティストの見当をつける（「アーティスト - 曲名」「アーティスト『曲名』」「曲名 / アーティスト」の形）。
   * 当て推量なので、画面の入力欄で直せるようにしておく
   * @returns {{title:string, artist:string}}
   */
  L.songOf = function (title, author) {
    const BR = '\\[\\(【〔［（<＜', KET = '\\]\\)】〕］）>＞';
    const deco = new RegExp('[' + BR + '][^' + KET + ']*(official|music\\s*video|lyric|audio|video|full|\\bmv\\b|m/v|\\bpv\\b|\\bhd\\b|\\b4k\\b|公式|歌詞|フル|ミュージック|ビデオ|ライブ映像)[^' + KET + ']*[' + KET + ']', 'gi');
    let t = String(title || '').normalize('NFKC').replace(deco, ' ').replace(/\s+/g, ' ').trim();
    t = t.replace(/\s*(official\s*(music\s*)?video|music\s*video|official\s*audio|\bMV\b|\bM\/V\b)\s*$/i, '').trim();
    const artist = String(author || '').normalize('NFKC').replace(/\s*-\s*Topic$/i, '').replace(/\s*(official(\s*youtube)?(\s*channel)?|公式(チャンネル)?|VEVO)\s*$/i, '').trim();
    let m = /^(.*?)\s*[「『](.+?)[」』]/.exec(t);
    if (m && m[2].trim()) return { title: m[2].trim(), artist: m[1].trim() || artist };
    m = /^(.+?)\s+[-–—―|｜]\s+(.+)$/.exec(t); // 「アーティスト - 曲名」
    if (m) return { title: m[2].trim(), artist: m[1].trim() };
    m = /^(.+?)\s*[\/／]\s*(.+)$/.exec(t); // 「曲名 / アーティスト」
    if (m) return { title: m[1].trim(), artist: m[2].trim() };
    return { title: t, artist };
  };

  // ---------------------------------------------------------------- YouTube の埋め込みプレーヤー
  // プレーヤーは YouTube のページ（iframe）のまま置き、再生の指示と状態の受け取りだけを postMessage で行う
  // （YouTube のスクリプトをこのページの中では動かさない）。Cookie を使わない youtube-nocookie.com を使う
  L.EMBED_ORIGIN = 'https://www.youtube-nocookie.com';
  // iPhone・iPad アプリ版の中のページ（cwapp://app）には、埋め込みを直接置けない（YouTube に「どのページからの再生か」が
  // 伝わらず、エラー 153 になる）。そのときは、Web 版と同じ場所に置いた中継のページ（ytframe.html）を間に挟む
  /** プレーヤーの状態（playerState） */
  L.STATE = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };

  class Player {
    /**
     * @param {HTMLIFrameElement} frame
     * @param {{state?:(s:number)=>void, error?:(code:number)=>void, info?:(i:object)=>void}} on
     * @param {{via?:string}} [opts] via：中継のページ（ytframe.html）の URL。指定すると、埋め込みをその中に置く
     */
    constructor(frame, on, opts) {
      this.f = frame; this.on = on || {}; this.info = {}; this.ready = false; this.error = null; this.id = null; this._hs = 0;
      this.via = (opts && opts.via) || null;
      this.origin = this.via ? new URL(this.via).origin : L.EMBED_ORIGIN; // やり取りの相手（中継のページ、または埋め込みそのもの）
      this._msg = e => this._onMsg(e);
      G.addEventListener('message', this._msg);
    }
    load(id) {
      this.id = id; this.info = {}; this.ready = false; this.error = null;
      const o = G.location && /^https?:/.test(G.location.origin || '') ? '&origin=' + encodeURIComponent(G.location.origin) : '';
      this.f.src = this.via ? this.via + '?v=' + id : L.EMBED_ORIGIN + '/embed/' + id + '?enablejsapi=1&playsinline=1&rel=0' + o;
      // プレーヤーの準備ができるまで、「状態を知らせて」と呼びかけ続ける（読み込みの完了と前後するため）
      clearInterval(this._hs); let n = 0;
      this._hs = setInterval(() => {
        if (this.ready || ++n > 80) { clearInterval(this._hs); return; }
        this._send({ event: 'listening' });
      }, 250);
    }
    unload() { clearInterval(this._hs); this.id = null; this.ready = false; this.info = {}; this.f.removeAttribute('src'); try { this.f.src = 'about:blank'; } catch (e) { /* 何もしない */ } }
    destroy() { this.unload(); G.removeEventListener('message', this._msg); }
    _send(o) { try { this.f.contentWindow.postMessage(JSON.stringify(Object.assign({ id: 'cwyt', channel: 'widget' }, o)), this.origin); } catch (e) { /* まだ読み込み中 */ } }
    cmd(func, args) { this._send({ event: 'command', func, args: args || [] }); }
    play() { this.cmd('playVideo'); }
    pause() { this.cmd('pauseVideo'); }
    seek(t) { this.cmd('seekTo', [t, true]); }
    /** 再生の速さ（1＝標準）。聴き取りは標準の速さで行う（速くした音は、コードも小節も正しく聴き取れない） */
    setRate(r) { this.cmd('setPlaybackRate', [r]); }
    _onMsg(e) {
      if (e.origin !== this.origin || e.source !== this.f.contentWindow) return;
      let d = e.data;
      if (typeof d === 'string') { try { d = JSON.parse(d); } catch (x) { return; } }
      if (!d || typeof d !== 'object' || !d.event) return;
      if ((d.event === 'onReady' || d.event === 'initialDelivery') && !this.ready) {
        this.ready = true;
        for (const ev of ['onError', 'onStateChange']) this.cmd('addEventListener', [ev]);
      }
      if (d.event === 'onError') { this.error = d.info; if (this.on.error) this.on.error(d.info); return; }
      const prev = this.info.playerState;
      if (d.event === 'onStateChange' && typeof d.info === 'number') this.info.playerState = d.info;
      else if (d.info && typeof d.info === 'object') {
        const i = d.info;
        for (const k of ['playerState', 'currentTime', 'duration', 'playbackRate']) if (typeof i[k] === 'number' && isFinite(i[k])) this.info[k] = i[k];
        const v = i.videoData;
        if (v && typeof v === 'object') {
          if (typeof v.title === 'string' && v.title) this.info.title = v.title;
          if (typeof v.author === 'string' && v.author) this.info.author = v.author;
        }
      }
      if (this.on.info) this.on.info(this.info);
      if (this.info.playerState !== prev && this.on.state) this.on.state(this.info.playerState);
    }
  }
  L.Player = Player;

  // ---------------------------------------------------------------- 音の取り込み口
  const RAW = { echoCancellation: false, noiseSuppression: false, autoGainControl: false }; // 音楽をそのまま録る（通話向けの加工を切る）
  /**
   * この環境で使える取り込み方。
   * tab：タブの音を取り込めるのは、パソコンの Chromium 系（Chrome・Edge など）だけ。
   *   iPhone・iPad（どのブラウザも）・Android・Safari・Firefox は、画面共有の入口（getDisplayMedia）があっても、
   *   タブの音は取れない（許可の画面も出さずに断る）。入口の有無だけでは決めない
   */
  L.support = function () {
    const nav = G.navigator || {}, md = nav.mediaDevices, ua = nav.userAgent || '', uad = nav.userAgentData;
    const ios = /iPad|iPhone|iPod/.test(ua) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
    const mobile = ios || /Android/i.test(ua) || !!(uad && uad.mobile);
    const chromium = uad && uad.brands && uad.brands.length ? uad.brands.some(x => /Chromium/i.test(x.brand)) : /Chrome\/\d+/.test(ua) && !/Edge\/\d+/.test(ua);
    return { tab: !!(md && md.getDisplayMedia) && chromium && !mobile, mic: !!(md && md.getUserMedia), audio: !!(G.AudioContext || G.webkitAudioContext) };
  };
  /**
   * タブの音を取り込む（画面共有の仕組み）。thisTab：このページ自身（中の埋め込みプレーヤーの音）を取り込む
   * silent：取り込んでいる間、そのタブの音をスピーカーから出さない（音は、スピーカーに出す前のところで取り込むので、出さなくても取れる）
   * @returns {Promise<MediaStream>}
   */
  L.tabStream = function (thisTab, silent) {
    const o = { video: { frameRate: { ideal: 1, max: 5 } }, audio: Object.assign({ suppressLocalAudioPlayback: !!silent }, RAW), systemAudio: 'include' };
    if (thisTab) { o.preferCurrentTab = true; o.selfBrowserSurface = 'include'; }
    else o.selfBrowserSurface = 'exclude';
    return G.navigator.mediaDevices.getDisplayMedia(o);
  };
  /** マイクで聴き取る */
  L.micStream = function () { return G.navigator.mediaDevices.getUserMedia({ audio: Object.assign({ channelCount: { ideal: 2 } }, RAW) }); };

  // ---------------------------------------------------------------- 録音
  // 音声の処理スレッドで動く部品：左右の波形をまとめて、約 0.2 秒ぶんずつ画面側に渡す
  const TAP = 'class CwTap extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(16384);this.n=0;}' +
    'process(inputs){const i=inputs[0];if(i&&i[0]){const l=i[0],r=i[1]||l,b=this.b;let n=this.n;for(let k=0;k<l.length;k++){b[n++]=l[k];b[n++]=r[k];if(n===b.length){this.port.postMessage(b.slice(0));n=0;}}this.n=n;}return true;}}' +
    "registerProcessor('cw-tap',CwTap);";

  class Recorder {
    /**
     * @param {{threshold?:number, maxSec?:number, onLevel?:(rms:number, sec:number)=>void, onLimit?:()=>void}} opts
     *   threshold：これより大きい音を「鳴っている」とみなす（前後の無音を外すのと、鳴り終わりの判定に使う）
     */
    constructor(opts) {
      this.opts = opts || {};
      this.th = this.opts.threshold == null ? 5e-4 : this.opts.threshold;
      this.maxSec = this.opts.maxSec || 900;
      this.chunks = []; this.frames = 0; this.first = -1; this.last = -1; this.energy = 0; this.diff = 0;
      this.running = false; this.sr = 0;
    }
    /** ボタンを押した処理の中で呼ぶ（音声の処理を始めてよい、という許しを得るため） */
    prepare() {
      const AC = G.AudioContext || G.webkitAudioContext;
      if (!AC) throw new Error('このブラウザは音声の取り込みに対応していません');
      this.ctx = new AC();
      if (this.ctx.resume) this.ctx.resume().catch(() => {});
    }
    async start(stream) {
      const ctx = this.ctx;
      this.stream = stream; this.sr = ctx.sampleRate;
      this.src = ctx.createMediaStreamSource(stream);
      this.mute = ctx.createGain(); this.mute.gain.value = 0; this.mute.connect(ctx.destination); // 取り込んだ音は鳴らさない
      let node = null;
      if (ctx.audioWorklet && G.AudioWorkletNode) {
        try {
          const url = URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' }));
          try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
          node = new G.AudioWorkletNode(ctx, 'cw-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
          node.port.onmessage = e => this._block(e.data);
        } catch (e) { console.warn(e); node = null; }
      }
      if (!node) { // 古いブラウザ向け
        node = ctx.createScriptProcessor(8192, 2, 1);
        node.onaudioprocess = e => {
          const ib = e.inputBuffer, l = ib.getChannelData(0), r = ib.numberOfChannels > 1 ? ib.getChannelData(1) : l, b = new Float32Array(l.length * 2);
          for (let k = 0; k < l.length; k++) { b[2 * k] = l[k]; b[2 * k + 1] = r[k]; }
          this._block(b);
        };
      }
      this.node = node;
      this.src.connect(node); node.connect(this.mute);
      this.running = true;
      if (ctx.state === 'suspended' && ctx.resume) await ctx.resume().catch(() => {});
    }
    _block(b) {
      if (!this.running) return;
      const n = b.length >> 1, q = new Int16Array(b.length);
      let sq = 0, df = 0;
      for (let k = 0; k < b.length; k += 2) {
        const l = b[k], r = b[k + 1], d = l - r;
        sq += l * l + r * r; df += d * d;
        q[k] = l <= -1 ? -32768 : l >= 1 ? 32767 : Math.round(l * 32767);
        q[k + 1] = r <= -1 ? -32768 : r >= 1 ? 32767 : Math.round(r * 32767);
      }
      const rms = Math.sqrt(sq / (2 * n));
      if (rms > this.th) { if (this.first < 0) this.first = this.frames; this.last = this.frames + n; }
      this.energy += sq; this.diff += df;
      this.chunks.push(q); this.frames += n;
      if (this.opts.onLevel) this.opts.onLevel(rms, this.frames / this.sr);
      if (this.frames / this.sr >= this.maxSec && this.opts.onLimit) this.opts.onLimit();
    }
    /** ここまでに録った音を捨てる（取り込みは続ける） */
    reset() { this.chunks = []; this.frames = 0; this.first = -1; this.last = -1; this.energy = 0; this.diff = 0; }
    /** 録った長さ（秒） */
    get seconds() { return this.sr ? this.frames / this.sr : 0; }
    /** 音が鳴っていた長さ（秒）。まだ鳴っていなければ 0 */
    get soundSeconds() { return this.first < 0 ? 0 : (this.last - this.first) / this.sr; }
    /** 最後に音が鳴ってからの長さ（秒）。まだ鳴っていなければ 0 */
    get silentSeconds() { return this.first < 0 ? 0 : (this.frames - this.last) / this.sr; }
    stop() {
      this.running = false;
      try { this.src.disconnect(); this.node.disconnect(); } catch (e) { /* 何もしない */ }
      if (this.node && this.node.port) this.node.port.onmessage = null;
      if (this.node) this.node.onaudioprocess = null;
      try { this.stream.getTracks().forEach(t => t.stop()); } catch (e) { /* 何もしない */ }
      if (this.ctx && this.ctx.close) this.ctx.close().catch(() => {});
    }
    /**
     * 録った音を WAV のファイルにする。前後の無音は外す（trim=false なら外さない）。左右が同じならモノラルにする
     * @returns {{file:File, seconds:number, stereo:boolean}|null} 音が入っていなければ null
     */
    toFile(name, trim) {
      if (this.first < 0) return null;
      const a = trim === false ? 0 : Math.max(0, this.first - Math.round(0.5 * this.sr));
      const b = trim === false ? this.frames : Math.min(this.frames, this.last + Math.round(1.5 * this.sr));
      const n = b - a;
      if (n <= 0) return null;
      const stereo = this.diff > 1e-6 * this.energy, ch = stereo ? 2 : 1;
      const pcm = new Int16Array(n * ch);
      let pos = 0, w = 0;
      for (const q of this.chunks) {
        const len = q.length >> 1, s = Math.max(a, pos), e = Math.min(b, pos + len);
        if (e > s) {
          if (stereo) { pcm.set(q.subarray(2 * (s - pos), 2 * (e - pos)), w); w += 2 * (e - s); }
          else for (let k = s - pos; k < e - pos; k++) pcm[w++] = q[2 * k];
        }
        pos += len;
        if (pos >= b) break;
      }
      const h = new DataView(new ArrayBuffer(44)), bytes = pcm.length * 2, rate = Math.round(this.sr);
      const tag = (o, s) => { for (let i = 0; i < 4; i++) h.setUint8(o + i, s.charCodeAt(i)); };
      tag(0, 'RIFF'); h.setUint32(4, 36 + bytes, true); tag(8, 'WAVE'); tag(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, ch, true);
      h.setUint32(24, rate, true); h.setUint32(28, rate * ch * 2, true); h.setUint16(32, ch * 2, true); h.setUint16(34, 16, true); tag(36, 'data'); h.setUint32(40, bytes, true);
      const file = new File([h.buffer, pcm.buffer], name, { type: 'audio/wav', lastModified: Date.now() });
      this.chunks = []; // 録ったままの波形は手放す
      return { file, seconds: n / this.sr, stereo };
    }
  }
  L.Recorder = Recorder;

  if (typeof module !== 'undefined' && module.exports) module.exports = L;
  G.Listen = L;
})(typeof globalThis !== 'undefined' ? globalThis : this);
