const CACHE_NAME = "DER_STEP2_CACHE_v61";

const FILES_TO_CACHE = [
  "./",
  "./index.html",
  "./pilots.html",
  "./flights.html",
  "./quick-log.html",
  "./quick-log.js",
  "./quick-safety-banner.js",
  "./quick-log.css",
  "./backup.html",
  "./license.html",
  "./styles.css",
  "./db.js",
  "./aircraft.js",
  "./pilots.js",
  "./flights.js",
  "./wake-lock.js",
  "./summary.html",
  "./summary.js",
  "./all-flights.html",
  "./all-flights.js",
  "./flightTime.js",
  "./backup.js",
  "./license.js",
  "./parts.html",
  "./parts.js",
  "./app-theme.js",
  "./feature-access.js",
  "./license-page.js",
  "./pdf.html",
  "./pdf-export.js",
  "./pdf-core.js",
  "./pdf-glyphs.js",
  "./pdfmake.min.js",
  "./pdf-fonts.js",
  "./FONT-LICENSE.txt",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./apple-touch-icon.png"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      await Promise.all(
        FILES_TO_CACHE.map(async file => {
          const response = await fetch(file, {
            cache: "reload"
          });

          if (!response.ok) {
            throw new Error(
              `キャッシュ対象ファイルを取得できませんでした：${file}`
            );
          }

          await cache.put(file, response);
        })
      );
    })
  );

  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();

    // DER_STEP2_CACHE_ で始まる確認用キャッシュだけを整理する。STEP1側には触れない。
    await Promise.all(names
      .filter(name =>
        name.startsWith("DER_STEP2_CACHE_") &&
        name !== CACHE_NAME
      )
      .map(name => caches.delete(name))
    );

    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);

    // クエリ付きURL（pdf.html?form=2&inspection=… や index.html?editAircraft=…
    // など）でも precache 済みの素のURLに当たるよう、クエリを無視して照合する。
    const cached = await cache.match(event.request, { ignoreSearch: true });

    if (cached) return cached;

    try {
      const response = await fetch(event.request);

      if (
        response &&
        response.ok &&
        new URL(event.request.url).origin === self.location.origin
      ) {
        cache.put(event.request, response.clone());
      }

      return response;

    } catch (error) {
      return new Response(
        "オフラインです。保存済みのページを開けませんでした。",
        {
          status: 503,
          headers: {
            "Content-Type": "text/plain; charset=utf-8"
          }
        }
      );
    }
  })());
});

