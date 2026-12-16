import { bestDevice, cutoutAlpha, loadModel } from './cutoutModel.js';

// The model takes one thread per reported core; leave some for the page itself.
const cores = navigator.hardwareConcurrency || 4;
Object.defineProperty(navigator, 'hardwareConcurrency', { value: Math.max(1, cores - 2) });

const onProgress = (current, total) => self.postMessage({ type: 'progress', current, total });

// Asked once: the answer also has to be the same for loading the model and for using it.
let device;

self.postMessage({ type: 'ready' });

/** { photo, cpu }: cuts out `photo`, or only gets the model ready without one. `cpu` rules out the GPU. */
self.onmessage = async ({ data: { photo, cpu } }) => {
  device ??= cpu ? 'cpu' : bestDevice();
  try {
    if (await device === 'gpu') self.postMessage({ type: 'gpu' });
    if (!photo) {
      await loadModel(await device, onProgress);
      self.postMessage({ type: 'loaded' });
      return;
    }
    const alpha = await cutoutAlpha(photo, onProgress, await device);
    self.postMessage({ type: 'done', alpha }, [alpha.buffer]);
  } catch (error) {
    self.postMessage({ type: 'error', device: await device, message: String(error?.message ?? error) });
  }
};
