// network-first with offline fallback cache
const CACHE = 'chordapp-v7';
const ASSETS = [
  './', 'index.html', 'style.css',
  'js/app.js', 'js/engine.js', 'js/chords.js', 'js/tab.js', 'js/worker.js',
  'js/basicPitchTab.js', 'js/bpNodeInference.js', 'js/notechords.js',
  'vendor/tfjs/tf.fesm.min.js',
  'vendor/basic-pitch/inference.js', 'vendor/basic-pitch/toMidi.js',
  'vendor/basic-pitch/model/model.json', 'vendor/basic-pitch/model/group1-shard1of1.bin',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/apple-touch-icon.png',
];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
});
