// AI model files: downloaded once, checked against their SHA-256 and kept in the Cache API.
const MODEL_CACHE = 'chinhanh-ai-models'; // the same as in sw.js

async function download({ url, sha256, bytes: expected }, onProgress) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`model download failed (${response.status})`);
  const bytes = new Uint8Array(expected);
  let size = 0;
  for (const reader = response.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes.set(value, size); // throws if there is more than expected
    size += value.length;
    onProgress(size / expected);
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== sha256) throw new Error('the model file is not the expected one');
  return bytes;
}

/** The file of `model` ({ url, sha256, bytes }). `onProgress(0..1)` is only called while downloading. */
export async function modelBytes(model, onProgress = () => {}) {
  const cache = await caches.open(MODEL_CACHE).catch(() => null);
  const hit = await cache?.match(model.url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const bytes = await download(model, onProgress);
  await cache?.put(model.url, new Response(bytes)).catch(() => {}); // the disk may be full
  return bytes;
}
