import { writePsdUint8Array } from 'ag-psd';

const START_MS = 15_000, WRITE_MS = 180_000; // a worker silent for this long has died

/**
 * The bytes of a PSD made of plain data, without canvases. Compressing a 12 MP document takes
 * 5 seconds, so a worker of its own does it, and gives its memory back at once. It gets copies of
 * the pixels, except for the buffers in `owned`, which are handed over and gone afterwards.
 */
export async function writePsdFile(psd, options, owned = []) {
  let worker, timer, sent = false;
  try {
    return await new Promise((resolve, reject) => {
      const died = () => reject(new RangeError('PSD worker failed'));
      timer = setTimeout(died, START_MS);
      worker = new Worker(new URL('./psdWrite.worker.js', import.meta.url), { type: 'module' });
      // A worker that dies while it writes has run out of memory.
      worker.onerror = worker.onmessageerror = died;
      worker.onmessage = ({ data: { ready, bytes, error } }) => {
        if (error) reject(new (error.name === 'RangeError' ? RangeError : Error)(error.message));
        else if (!ready) resolve(bytes);
        else {
          try {
            worker.postMessage({ psd, options }, owned);
            sent = true;
            clearTimeout(timer);
            timer = setTimeout(died, WRITE_MS);
          } catch (failure) {
            reject(failure);
          }
        }
      };
    });
  } catch (error) {
    if (sent) throw error;
    return writePsdUint8Array(psd, options); // no worker, or no memory for the copies
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}
