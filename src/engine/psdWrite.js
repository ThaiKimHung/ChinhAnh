import { writePsdUint8Array } from 'ag-psd';
import { buffersOf, layersOf, picturesOf, withoutPictures } from './psdWriteParts.js';

const START_MS = 15_000, WRITE_MS = 180_000; // a worker silent for this long has died

/**
 * The bytes of a PSD made of plain data, without canvases. Compressing a 12 MP document takes
 * 5 seconds, so a worker of its own does it, and gives its memory back at once. It gets copies of
 * the pixels, layer by layer, except for the buffers in `owned`, which are handed over and gone afterwards.
 */
export async function writePsdFile(psd, options, owned = []) {
  let worker, timer, sent = false, gone = false;
  try {
    return await new Promise((resolve, reject) => {
      const parts = [{ psd: withoutPictures(psd), options }, ...layersOf(psd.children).map(layer => ({ layer: picturesOf(layer) })), { imageData: psd.imageData }];
      const later = new Map(); // how many parts still need a buffer
      for (const part of parts) for (const buffer of buffersOf(part)) later.set(buffer, (later.get(buffer) ?? 0) + 1);
      const died = () => reject(new RangeError('PSD worker failed'));
      const wait = time => {
        clearTimeout(timer);
        timer = setTimeout(died, time);
      };
      wait(START_MS);
      worker = new Worker(new URL('./psdWrite.worker.js', import.meta.url), { type: 'module' });
      // A worker that dies while it writes has run out of memory.
      worker.onerror = worker.onmessageerror = died;
      worker.onmessage = ({ data: { bytes, error } }) => {
        if (error) reject(new (error.name === 'RangeError' ? RangeError : Error)(error.message));
        else if (bytes) resolve(bytes);
        else {
          try {
            const part = parts.shift(), buffers = buffersOf(part);
            for (const buffer of buffers) later.set(buffer, later.get(buffer) - 1);
            const given = buffers.filter(buffer => owned.includes(buffer) && !later.get(buffer));
            worker.postMessage(part, given);
            sent = true;
            gone ||= given.length > 0;
            wait(WRITE_MS);
          } catch (failure) {
            sent = gone; // no memory for a copy: the page can still write as long as it has every picture
            reject(gone ? new RangeError('No memory to copy a layer', { cause: failure }) : failure);
          }
        }
      };
    });
  } catch (error) {
    if (sent) throw error;
    return writePsdUint8Array(psd, options);
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}
