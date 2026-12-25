/** A bounded pixel sample. Never copy the full working buffer to make a preview. */
export function sampleAlbumPixels(source, maxDimension = 480) {
  const scale = Math.min(1, maxDimension / Math.max(source.width, source.height));
  if (scale === 1) return source;
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const data = new Uint8ClampedArray(width * height * 4);
  // Made again when a slider starts moving: copy whole pixels where possible.
  const words = source.data.byteOffset % 4 === 0
    ? new Uint32Array(source.data.buffer, source.data.byteOffset, source.width * source.height) : null;
  const target = new Uint32Array(data.buffer);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(source.height - 1, Math.floor((y + 0.5) * source.height / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(source.width - 1, Math.floor((x + 0.5) * source.width / width));
      if (words) {
        target[y * width + x] = words[sy * source.width + sx];
        continue;
      }
      const from = (sy * source.width + sx) * 4;
      const to = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) data[to + c] = source.data[from + c];
    }
  }
  return typeof ImageData === 'function' ? new ImageData(data, width, height) : { data, width, height };
}

/** Representative positions spread across the chosen album, with the open image first. */
export function albumPreviewIds(images, activeImageId) {
  if (!images.length) return new Set();
  const first = images.find((item) => item.id === activeImageId) ?? images[0];
  const ids = new Set([first.id]);
  for (const index of [Math.floor(images.length / 2), images.length - 1, 0]) {
    if (ids.size === Math.min(3, images.length)) break;
    ids.add(images[index].id);
  }
  return ids;
}

export function albumQueue(images, activeImageId) {
  return [...images.filter((item) => item.id === activeImageId), ...images.filter((item) => item.id !== activeImageId)];
}

function abortableDecode(promise, signal, releaseLateValue = () => {}) {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', abort);
    const abort = () => { cleanup(); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    Promise.resolve(promise).then((value) => {
      cleanup();
      if (signal.aborted) {
        releaseLateValue(value);
        reject(signal.reason);
      } else resolve(value);
    }, (error) => { cleanup(); reject(error); });
  });
}

// Read dimensions before resizing. Specifying only resizeWidth can turn a
// narrow strip (e.g. 1 × 4000) into an enormous intermediate bitmap.
export async function decodeThumbnail(item, signal, limit) {
  signal.throwIfAborted();
  const probe = new Image();
  probe.decoding = 'async';
  const releaseProbe = () => {
    probe.onload = probe.onerror = null;
    // Chromium keeps an <img> whose src attribute was removed alive with the page.
    probe.src = '';
  };
  let retainProbe = false;
  try {
    await abortableDecode(new Promise((resolve, reject) => {
      probe.onload = resolve;
      probe.onerror = () => reject(new Error('Không đọc được ảnh ' + item.name));
      probe.src = item.url;
    }), signal);
    signal.throwIfAborted();
    const scale = Math.min(1, limit / Math.max(probe.naturalWidth, probe.naturalHeight));
    const width = Math.max(1, Math.round(probe.naturalWidth * scale));
    const height = Math.max(1, Math.round(probe.naturalHeight * scale));
    if (typeof createImageBitmap === 'function') {
      // Safari makes an empty bitmap of an <img> that is loaded but not decoded yet.
      if (!item.blob) await abortableDecode(probe.decode(), signal);
      const bitmap = await abortableDecode(createImageBitmap(item.blob ?? probe, {
        resizeWidth: width, resizeHeight: height, resizeQuality: 'medium',
      }), signal, (lateBitmap) => lateBitmap.close()).catch(() => null); // a file with data missing: the <img> has what there is
      if (signal.aborted) {
        bitmap?.close();
        signal.throwIfAborted();
      }
      if (bitmap) return { image: bitmap, width, height, close: () => bitmap.close() };
    }
    await abortableDecode(probe.decode().catch(() => {}), signal); // fails for such a file too
    signal.throwIfAborted();
    retainProbe = true;
    return { image: probe, width, height, close: releaseProbe };
  } finally {
    if (!retainProbe) releaseProbe();
  }
}

/** Resize during decode for unopened files, and release all temporary surfaces. */
export async function readAlbumPixels(item, signal) {
  const thumbnail = await decodeThumbnail(item, signal, 480);
  const canvas = document.createElement('canvas');
  try {
    signal.throwIfAborted();
    canvas.width = thumbnail.width;
    canvas.height = thumbnail.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Không đủ bộ nhớ để đọc ảnh.');
    context.drawImage(thumbnail.image, 0, 0, canvas.width, canvas.height);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  } finally {
    thumbnail.close();
    canvas.width = canvas.height = 0;
  }
}
