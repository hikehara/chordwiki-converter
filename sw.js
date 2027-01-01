// ChordWiki 変換ツールの Service Worker
//  - アプリ本体（index.html・fuwari.js・sheet.js など）は「ネットワーク優先」：開くたびに最新を取りにいき、
//    つながらないときだけキャッシュを使う（古い版が表示され続けないようにする）
//  - 読み取りの部品（vendor/：文字の読み取り 約13MB、PDF の読み取り 約2MB＋必要な分、歌詞の書き起こしの実行部品 約22MB）と
//    アイコンは「キャッシュ優先」：一度取れば取り直さない。版が上がっても引き継ぐ
//  - 歌詞の書き起こしのモデル（約 250MB）は、別のドメインから取り込み、書き起こしの部品が自分で保存する（ここでは扱わない）
const PREFIX = 'chordwiki-converter-';
const CACHE = PREFIX + 'v28';
const ASSETS = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png', './apple-touch-icon.png', './fuwari.js', './sheet.js', './listen.js', './lookup.js', './stt-worker.js'];
const isStatic = (url) => /\/vendor\//.test(url.pathname) || /\.(png|ico)$/.test(url.pathname);

self.addEventListener('install', (e) => {
  // ブラウザの HTTP キャッシュ（古い内容が残っていることがある）を通さずに取り直す
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(ASSETS.map((u) => fetch(new Request(u, { cache: 'reload' })).then((r) => {
        if (!r.ok) throw new Error('取得に失敗: ' + u);
        return c.put(u, r);
      }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // 同じドメインの別アプリのキャッシュは消さない（このアプリの古い版だけを片付ける）
    const old = (await caches.keys()).filter((k) => k.startsWith(PREFIX) && k !== CACHE);
    const cur = await caches.open(CACHE);
    for (const k of old) {
      const oc = await caches.open(k);
      for (const req of await oc.keys()) {
        // 読み取りの部品は新しい版へ引き継ぐ
        if (isStatic(new URL(req.url)) && !(await cur.match(req))) {
          const r = await oc.match(req);
          if (r) await cur.put(req, r);
        }
      }
      await caches.delete(k);
    }
    await self.clients.claim();
    // 古い版から上がったときは、開いている画面を新しい版で読み込み直す。
    // 読み込み直しの完了は待たない（待つと、この起動処理の完了を待つ読み込みと互いに待ち合って固まる）
    if (old.length) {
      const cs = await self.clients.matchAll({ type: 'window' });
      for (const c of cs) { try { c.navigate(c.url).catch(() => {}); } catch (err) { /* 対応していないブラウザでは次に開いたときに切り替わる */ } }
    }
  })());
});

const clean = (res) => (res.redirected ? new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers }) : res);

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (isStatic(url)) {
    e.respondWith(caches.open(CACHE).then((c) => c.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).then((res) => {
      if (res && res.ok) c.put(req, res.clone());
      return res;
    }))));
    return;
  }
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const cached = (await c.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? await c.match('./index.html') : undefined);
    const fromNet = fetch(new Request(req.url, { cache: 'no-cache' })).then((res) => {
      if (res && res.ok) c.put(req, clean(res.clone()));
      return clean(res);
    });
    if (!cached) return fromNet;
    // 4 秒待ってもつながらなければ、手元の版を使う
    try {
      const r = await Promise.race([fromNet, new Promise((ok) => setTimeout(() => ok(null), 4000))]);
      return r && r.ok ? r : cached;
    } catch (err) {
      return cached;
    }
  })());
});
