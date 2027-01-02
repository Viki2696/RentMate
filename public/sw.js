// RentMate service worker: makes the app installable and opens it quickly.
// It caches only the app's own code and icons. Rent, bills and other data always
// come fresh from the server (a different origin), so nothing private is stored here.
const CACHE = 'rentmate-shell-v2'
// The app may live in a sub-folder (for example /RentMate/), so every path starts from this worker's own folder.
const BASE = new URL('./', self.location).pathname
const SHELL = ['', 'manifest.webmanifest', 'favicon.svg', 'icon-192.png', 'icon-512.png'].map((p) => BASE + p)

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== self.location.origin) return

  // Pages: always try the network first so a new version shows at once; offline, show the app shell.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone()
        caches.open(CACHE).then((c) => c.put(BASE, copy))
        return res
      }).catch(() => caches.match(BASE)),
    )
    return
  }

  // Built files have a content hash in their name, so a cached copy is always correct.
  if (url.pathname.startsWith(BASE + 'assets/') || SHELL.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)) }
        return res
      })),
    )
  }
})

// Alerts for landlords. The message arrives encrypted and only this phone can read it.
self.addEventListener('push', (event) => {
  let m = {}
  try { m = event.data.json() } catch { /* show the plain alert below */ }
  event.waitUntil(self.registration.showNotification(m.title || 'RentMate', {
    body: m.body || '', icon: BASE + 'icon-192.png', tag: m.id, data: { link: m.link || '/app/alerts' },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  // Links come as app paths ("/app/..."); only ever open this app.
  const url = new URL(BASE + String(event.notification.data?.link || '').replace(/^\/+/, ''), self.location.origin).href
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then(async (open) => {
    const tab = open.find((c) => c.url.startsWith(self.location.origin + BASE))
    if (!tab) return self.clients.openWindow(url)
    await tab.focus()
    return tab.navigate(url).catch(() => self.clients.openWindow(url))
  }))
})
