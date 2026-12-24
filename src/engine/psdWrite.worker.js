import { initializeCanvas, writePsdUint8Array } from 'ag-psd';

// ag-psd measures with a canvas, and a worker has no document. A browser that cannot draw
// here fails before anything is handed over, and the page writes the file itself.
initializeCanvas((width, height) => new OffscreenCanvas(width, height));
if (!new OffscreenCanvas(1, 1).getContext('2d')) throw new Error('No canvas in a worker');

self.onmessage = ({ data: { psd, options } }) => {
  try {
    const bytes = writePsdUint8Array(psd, options);
    self.postMessage({ bytes }, [bytes.buffer]);
  } catch ({ name, message }) {
    self.postMessage({ error: { name, message } });
  }
};

self.postMessage({ ready: true });
