import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const directory = new URL('../dist/', import.meta.url);
const files = [];
async function collect(relative = '') {
  for (const entry of await readdir(new URL(relative, directory), { withFileTypes: true })) {
    const filename = relative + entry.name;
    if (entry.isDirectory()) await collect(filename + '/');
    else if (filename !== 'sw.js') files.push(filename);
  }
}
await collect();
const digest = createHash('sha256');
for (const filename of files) digest.update(await readFile(new URL(filename, directory)));
const version = digest.digest('hex').slice(0, 16);
const source = `const CACHE = 'wanzi-shell-${version}';
const FILES = ${JSON.stringify(files.map(filename => './' + filename))};
self.addEventListener('install', event => { event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES))); });
self.addEventListener('activate', event => { event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('wanzi-shell-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const allowed = FILES.map(filename => new URL(filename, self.registration.scope).href);
  if (event.request.mode === 'navigate' && url.pathname.startsWith(new URL(self.registration.scope).pathname)) {
    event.respondWith(fetch(event.request).catch(() => caches.open(CACHE).then(cache => cache.match(new URL('./index.html', self.registration.scope).href))));
  } else if (allowed.includes(url.href)) {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(event.request)).then(cached => cached || fetch(event.request)));
  }
});
`;
await writeFile(new URL('sw.js', directory), source);
console.log(`离线外壳已生成：${files.length} 个静态资源，版本 ${version}，不缓存 API。`);
