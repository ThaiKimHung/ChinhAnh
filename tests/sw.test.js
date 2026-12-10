import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

/** Runs public/sw.js against an in-memory cache and a host that sends no special headers. */
async function startServiceWorker() {
  const handlers = {};
  const stores = new Map();
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      const key = (request) => request.url ?? String(request);
      return {
        match: async (request) => store.get(key(request))?.clone(),
        put: async (request, response) => { store.set(key(request), response); },
      };
    },
  };
  const self = {
    registration: { scope: 'https://host.test/app/' },
    addEventListener: (type, handler) => { handlers[type] = handler; },
  };
  const fetch = async () => new Response('body', { headers: { 'content-type': 'text/javascript' } });
  vm.runInNewContext(await readFile(new URL('../public/sw.js', import.meta.url), 'utf8'), { self, caches, fetch, URL, Headers, Response, Set });
  return (url, mode = 'same-origin') => new Promise((resolve, reject) => {
    handlers.fetch({ request: { url, mode, method: 'GET' }, respondWith: (p) => Promise.resolve(p).then(resolve, reject) });
  });
}

test('everything served by the app can run inside an isolated page', async () => {
  // Browsers block workers without this header once the page is isolated, which
  // broke "Xóa vật thể" on hosts that cannot set headers themselves.
  const get = await startServiceWorker();
  for (const [url, mode] of [
    ['https://host.test/app/', 'navigate'],
    ['https://host.test/app/assets/inpaint.worker-abc.js'],
    ['https://host.test/app/assets/inpaint.worker-abc.js'], // from the cache this time
    ['https://host.test/app/icon.svg'],
  ]) {
    const response = await get(url, mode);
    assert.equal(response.headers.get('Cross-Origin-Embedder-Policy'), 'credentialless', url);
    assert.equal(await response.text(), 'body');
  }
});
