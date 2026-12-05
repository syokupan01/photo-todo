// オフラインでも開けるように、アプリのファイルを端末に保存しておく。
// アプリを更新したら CACHE の番号を上げること（app.js の APP_VERSION も同じ番号に）。
const CACHE = 'photo-todo-v10';
const ASSETS = [
  './', 'index.html', 'style.css', 'app.js', 'db.js', 'recur.js',
  'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-512.png',
];

// GitHub Pages はファイルを10分間「使い回してよい」と返すため、
// 普通に取りに行くと古い版を受け取ることがある。必ずサーバーに確かめて取る（cache: 'reload' / 'no-cache'）。
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 電波があれば最新版を取り（保存もし直す）、ないときや遅いときは保存済みのファイルを使う
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = e.request.mode === 'navigate' ? './' : e.request;
    const hit = await cache.match(key, { ignoreSearch: true });
    const net = fetch(url.href, { cache: 'no-cache' }).then((res) => {
      if (res.ok) cache.put(key, res.clone());
      return res;
    });
    if (!hit) return net;
    // 4秒待っても返事がなければ、保存済みを使う（電波が弱いとき）
    const slow = new Promise((resolve) => setTimeout(() => resolve(hit), 4000));
    return Promise.race([net.catch(() => hit), slow]);
  })());
});
