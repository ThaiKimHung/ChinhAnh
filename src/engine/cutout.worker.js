import { cutoutAlpha } from './cutoutModel.js';

// The model takes one thread per reported core; leave some for the page itself.
const cores = navigator.hardwareConcurrency || 4;
Object.defineProperty(navigator, 'hardwareConcurrency', { value: Math.max(1, cores - 2) });

self.postMessage({ type: 'ready' });

self.onmessage = async ({ data: photo }) => {
  try {
    const alpha = await cutoutAlpha(photo, (current, total) => self.postMessage({ type: 'progress', current, total }));
    self.postMessage({ type: 'done', alpha }, [alpha.buffer]);
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error?.message ?? error) });
  }
};
