// Offline support: the app shell is cached on install. Redirected responses are stored as
// plain copies (browsers refuse to serve a redirected response to a navigation), and
// navigations go network-first, falling back to the cached "./".

const VERSION = 'dv-1.6.0';
const ASSETS = [
  './',
  './manifest.webmanifest',
  './icons/icon.svg',
  './fonts/fonts.css',
  './fonts/geist-latin.woff2',
  './fonts/geist-latin-ext.woff2',
  './fonts/geist-mono-latin.woff2',
  './fonts/geist-mono-latin-ext.woff2',
  './src/boot.js',
  './styles/base.css',
  './styles/app.css',
  './styles/panels.css',
  './styles/canvas-views.css',
  './src/core/context.js',
  './src/core/dialects/common.js',
  './src/core/dialects/mysql.js',
  './src/core/dialects/postgres.js',
  './src/core/dialects/sqlite.js',
  './src/core/diff.js',
  './src/core/diff-enums.js',
  './src/core/diff-order.js',
  './src/core/geometry.js',
  './src/core/import/alter.js',
  './src/core/import/catalog.js',
  './src/core/import/columns.js',
  './src/core/import/ddl.js',
  './src/core/import/plpgsql.js',
  './src/core/import/report.js',
  './src/core/import/lexer.js',
  './src/core/import/replay.js',
  './src/core/layout.js',
  './src/core/lint.js',
  './src/core/model.js',
  './src/core/names.js',
  './src/core/pgtypes.js',
  './src/core/project.js',
  './src/core/quick.js',
  './src/core/relate.js',
  './src/core/sqlgen.js',
  './src/core/types.js',
  './src/core/zip.js',
  './src/ui/actions.js',
  './src/ui/app.js',
  './src/ui/canvas.js',
  './src/ui/viewport.js',
  './src/ui/view.js',
  './src/ui/focus-bar.js',
  './src/ui/canvas-edit.js',
  './src/ui/dialogs.js',
  './src/ui/dom.js',
  './src/ui/editor.js',
  './src/ui/keynav.js',
  './src/ui/export-image.js',
  './src/ui/home.js',
  './src/ui/link-hint.js',
  './src/ui/minimap.js',
  './src/ui/panels/changes.js',
  './src/ui/panels/doctor.js',
  './src/ui/panels/inspector.js',
  './src/ui/panels/overview.js',
  './src/ui/panels/versions.js',
  './src/ui/relate-dialog.js',
  './src/ui/render-svg.js',
  './src/ui/sample.js',
  './src/ui/state.js',
  './src/ui/store.js',
  './src/ui/type-picker.js',
];

/** A response safe to store: OK, and rebuilt if it came through a redirect. */
async function storable(res) {
  if (!res || !res.ok) return null;
  if (!res.redirected) return res;
  const body = await res.blob();
  return new Response(body, { status: 200, headers: res.headers });
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await Promise.all(ASSETS.map(async (url) => {
      const res = await storable(await fetch(url, { cache: 'reload' }));
      if (res) await cache.put(url, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        const copy = await storable(res.clone());
        if (copy) (await caches.open(VERSION)).put('./', copy);
        return res;
      } catch {
        return (await caches.match('./')) || Response.error();
      }
    })());
    return;
  }

  if (url.origin !== self.location.origin) return; // the app only ever loads its own files

  // Stale-while-revalidate: instant from cache, refreshed in the background.
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(req);
    const refresh = fetch(req).then(async (res) => {
      const ok = await storable(res.clone());
      if (ok) await cache.put(req, ok);
      return res;
    }).catch(() => null);
    return hit || (await refresh) || Response.error();
  })());
});
