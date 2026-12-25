// The zlib that ag-psd uses, with a faster way to write: see `resolve.alias` in vite.config.js.
import { deflate as pack } from 'pako/dist/pako.esm.mjs';

export { Inflate, inflate } from 'pako/dist/pako.esm.mjs';

const RUNS = { level: 6, strategy: 3 }, TEXT = { level: 4 };
const SAMPLE = 32768, PARTS = 6;

/**
 * Compresses bytes. The noise of a photo has nothing that repeats, and looking for it takes most of the time. Some parts tell
 * whether looking only for runs of a byte gives about as small a file.
 */
export function deflate(bytes) {
  if (bytes.length < SAMPLE * PARTS * 4) return pack(bytes);
  let runs = 0, text = 0;
  for (let i = 0; i < PARTS; i++) {
    const start = Math.floor((bytes.length - SAMPLE) * (i + .5) / PARTS), part = bytes.subarray(start, start + SAMPLE);
    runs += pack(part, RUNS).length;
    text += pack(part, TEXT).length;
  }
  return pack(bytes, runs <= text * 1.02 ? RUNS : TEXT);
}
