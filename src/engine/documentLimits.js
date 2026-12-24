// The limits the app enforces, for the text that tells users about them. The
// checks keep their own numbers; tests/documentLimits.test.js compares the two.
export const MiB = 1024 * 1024;
export const RAW_LIMITS = { bytes: 160 * MiB, pixels: 64_000_000, side: 16384 };
export const PSD_LIMITS = { bytes: 128 * MiB, pixels: 32_000_000, side: 16384, layers: 150 };
export const PSD_EXPORT_PIXELS = 24_000_000;
export const ICC_BYTES = 32 * MiB;
