const CACHE_NAME = "DER_STEP2_CACHE_v77";

const FILES_TO_CACHE = [
  "./",
  "./index.html",
  "./pilots.html",
  "./flight-entry-v6.html",
  "./quick-log-v4.css",
  "./flight-entry-v5.html",
  "./flight-entry-v4.html",
  "./flight-entry-v3.html",
  "./flights.html",
  "./flights-v2.html",
  "./quick-log.html",
  "./quick-prep-v3.html",
  "./quick-flight-v3.html",
  "./quick-log-v3.js",
  "./quick-log-v3.css",
  "./quick-log-v2.html",
  "./quick-log-v2.js",
  "./quick-log-v2.css",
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
  "./backup-core.js",
  "./backup-license-test.html",
  "./backup-license-test.js",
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
    }).then(() => self.skipWaiting())
  );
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
    const url = new URL(event.request.url);
    const sameOrigin = url.origin === self.location.origin;
    const isHtml = event.request.mode === "navigate" || /\.html?$/i.test(url.pathname);
    const isScriptOrStyle = /\.(?:js|mjs|css)$/i.test(url.pathname);
    const networkFirst = sameOrigin && (isHtml || isScriptOrStyle);
    if (networkFirst) {
      try {
        const response = await fetch(event.request, { cache: "no-store" });
        if (response && response.ok) await cache.put(event.request, response.clone());
        return response;
      } catch (error) {
        const cached = await cache.match(event.request, { ignoreSearch: true });
        if (cached) return cached;
        return new Response("オフラインです。保存済みのページを開けませんでした。", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      }
    }
    const cached = await cache.match(event.request, { ignoreSearch: true });
    if (cached) return cached;
    try {
      const response = await fetch(event.request);
      if (response && response.ok && sameOrigin) await cache.put(event.request, response.clone());
      return response;
    } catch (error) {
      return new Response("オフラインです。保存済みのページを開けませんでした。", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
  })());
});
