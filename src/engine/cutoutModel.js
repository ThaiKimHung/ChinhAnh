// AI cutout (@imgly/background-removal, loaded on first use).

import { graphicsCard } from './graphicsCard.js';

const RAW = 'image/x-rgba8';

/** 'gpu' where the model can run on a real graphics card (about 4× faster), else 'cpu'. */
export async function bestDevice() {
  return (await graphicsCard())?.features.has('shader-f16') ? 'gpu' : 'cpu';
}

// The library keeps one loaded model per distinct configuration.
const configuration = (device, onProgress) => ({
  device,
  output: { format: RAW },
  progress: (_key, current, total) => onProgress(current, total),
});

/** Downloads and starts the model ahead of its first use. */
export async function loadModel(device, onProgress) {
  const { preload } = await import('@imgly/background-removal');
  await preload(configuration(device, onProgress));
}

/** Per-pixel opacity (Uint8ClampedArray) of the people in an RGBA photo. */
export async function cutoutAlpha({ data, width, height }, onProgress, device = 'cpu') {
  const { removeBackground } = await import('@imgly/background-removal');
  const photo = new Blob([data], { type: `${RAW};width=${width};height=${height}` });
  const result = await removeBackground(photo, configuration(device, onProgress));
  const pixels = new Uint8Array(await result.arrayBuffer());
  const alpha = new Uint8ClampedArray(width * height);
  for (let p = 0, i = 3; p < alpha.length; p++, i += 4) alpha[p] = pixels[i];
  return alpha;
}
