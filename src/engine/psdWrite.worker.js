import { initializeCanvas } from 'ag-psd';
import { buffersOf, psdFromParts } from './psdWriteParts.js';

// ag-psd measures with a canvas, and a worker has no document. A browser that cannot draw
// here fails before anything is handed over, and the page writes the file itself.
initializeCanvas((width, height) => new OffscreenCanvas(width, height));
if (!new OffscreenCanvas(1, 1).getContext('2d')) throw new Error('No canvas in a worker');

const add = psdFromParts();

self.onmessage = ({ data }) => {
  try {
    const bytes = add(data);
    // Frees the pixels now, not when the garbage is collected.
    if (data.layer) for (const buffer of buffersOf(data)) buffer.transfer?.(0);
    if (bytes) self.postMessage({ bytes }, [bytes.buffer]);
    else self.postMessage({ ready: true });
  } catch ({ name, message }) {
    self.postMessage({ error: { name, message } });
  }
};

self.postMessage({ ready: true });
