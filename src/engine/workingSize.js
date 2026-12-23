/** The long side of the working copy that the editor has always used; brush sizes are tuned for it. */
export const BASE_WORK_DIM = 1600;
/** The sharper working copy that a capable computer gets by default. */
export const SHARP_WORK_DIM = 2400;

/**
 * The working size a new session starts with: 2400 on a capable computer (plenty of memory,
 * eight or more cores, a mouse or pen as the main pointer), 1600 otherwise (phones, tablets,
 * small laptops). `deviceMemory` is in GB and missing in some browsers, which counts as plenty.
 */
export function defaultWorkMaxDim({ deviceMemory, cores, finePointer }) {
  const plentyOfMemory = deviceMemory === undefined || deviceMemory === null || deviceMemory >= 8;
  return plentyOfMemory && finePointer === true && cores >= 8 ? SHARP_WORK_DIM : BASE_WORK_DIM;
}

/** `defaultWorkMaxDim` for the computer that runs the page. */
export function detectDefaultWorkMaxDim() {
  return defaultWorkMaxDim({
    deviceMemory: globalThis.navigator?.deviceMemory,
    cores: globalThis.navigator?.hardwareConcurrency,
    finePointer: !!globalThis.matchMedia?.('(pointer: fine)').matches,
  });
}

/** How many times larger than the usual 1600 px a working copy is, from 1 to 4: brush sizes follow it. */
export function brushScale(width, height) {
  const longSide = Math.max(width || 0, height || 0);
  return Math.min(4, Math.max(1, longSide / BASE_WORK_DIM));
}
