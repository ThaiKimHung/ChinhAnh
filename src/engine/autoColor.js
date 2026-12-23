// Small, deterministic statistics only: never allocate a full-resolution mask
// or mutate the source pixels. The rendering pipeline remains the single source
// of truth for applying these ordinary, serializable adjustment values.
const MAX_SAMPLES = 15000;
const BANDS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'];
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const smoothstep = (value, from, to) => {
  const t = clamp((value - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
};

function adjustments(defaults, values = {}) {
  const result = { ...defaults, ...values };
  result.hsl = Object.fromEntries(BANDS.map((band) => [band, [...(values.hsl?.[band] ?? defaults.hsl[band])]]));
  return result;
}

function percentile(bins, count, fraction) {
  let sum = 0;
  for (let value = 0; value < bins.length; value++) {
    sum += bins[value];
    if (sum >= count * fraction) return value;
  }
  return 255;
}

function reliableFaces(faces) {
  return (Array.isArray(faces) ? faces : []).filter((f) =>
    (f.score ?? 1) >= 0.7 && [f.x, f.y, f.w, f.h].every(Number.isFinite) && f.w > 0 && f.h > 0,
  ).slice(0, 12);
}

function inFace(x, y, face) {
  const dx = (x - face.x - face.w * 0.5) / (face.w * 0.43);
  const dy = (y - face.y - face.h * 0.53) / (face.h * 0.46);
  return dx * dx + dy * dy <= 1;
}

/** At most 15,000 scene samples plus 12 × 256 face samples, at any resolution. */
export function analyzeColor(imageData, faces = null) {
  const { width, height, data } = imageData ?? {};
  if (!(width > 0 && height > 0) || !data || data.length < width * height * 4) return null;
  const portraitFaces = reliableFaces(faces);
  const bins = new Float64Array(256);
  let count = 0, clippedWeight = 0, neutralWeight = 0, sumRB = 0, sumGM = 0, sumSat = 0;
  // An aspect-aware grid avoids row/stride aliasing on large camera images.
  const columns = Math.min(width, MAX_SAMPLES, Math.max(1, Math.round(Math.sqrt(MAX_SAMPLES * width / height))));
  const rows = Math.min(height, Math.max(1, Math.floor(MAX_SAMPLES / columns)));
  for (let gy = 0; gy < rows; gy++) {
    const y = Math.min(height - 1, Math.floor((gy + 0.5) * height / rows));
    for (let gx = 0; gx < columns; gx++) {
      const x = Math.min(width - 1, Math.floor((gx + 0.5) * width / columns));
      const i = (y * width + x) * 4;
      const alpha = data[i + 3] / 255;
      if (alpha < 0.04) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lum = luma(r, g, b);
      const saturation = (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(1, r, g, b);
      bins[Math.round(lum)] += alpha;
      count += alpha;
      if (lum >= 250) clippedWeight += alpha;
      sumSat += saturation * alpha;
      // Saturated grass, clothes, and skin are poor illuminant estimates.
      // Keep dark noise and clipped highlights out of white balance as well.
      if (lum < 20 || lum > 235 || portraitFaces.some((face) => inFace((x + 0.5) / width, (y + 0.5) / height, face))) continue;
      const weight = alpha * Math.pow(Math.max(0, 1 - saturation / 0.6), 2);
      neutralWeight += weight;
      sumRB += (r - b) * weight;
      sumGM += (g - (r + b) * 0.5) * weight;
    }
  }
  if (!count) return null;

  // Sample each face independently so a small, backlit face is not lost in the
  // scene grid. Median of face medians avoids one large face dominating groups.
  const skinMedians = [];
  for (const face of portraitFaces) {
    const skinBins = new Float64Array(256);
    let skinCount = 0;
    for (let gy = 0; gy < 16; gy++) {
      const ny = face.y + face.h * (0.18 + (gy + 0.5) * 0.68 / 16);
      for (let gx = 0; gx < 16; gx++) {
        const nx = face.x + face.w * (0.15 + (gx + 0.5) * 0.7 / 16);
        if (nx < 0 || nx >= 1 || ny < 0 || ny >= 1 || !inFace(nx, ny, face)) continue;
        const i = (Math.floor(ny * height) * width + Math.floor(nx * width)) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2], alpha = data[i + 3] / 255;
        // Broad warm/neutral skin envelope, including dark complexions.
        if (alpha < 0.04 || r < g * 0.95 || r < b * 0.95 || g < b * 0.75) continue;
        const lum = luma(r, g, b);
        if (lum < 12 || lum > 245) continue;
        skinBins[Math.round(lum)] += alpha;
        skinCount += alpha;
      }
    }
    if (skinCount >= 12) skinMedians.push(percentile(skinBins, skinCount, 0.5));
  }
  skinMedians.sort((a, b) => a - b);
  const confidence = Math.min(1, neutralWeight / count / 0.14);
  return {
    lo: percentile(bins, count, 0.05), median: percentile(bins, count, 0.5), hi: percentile(bins, count, 0.95),
    rb: neutralWeight ? sumRB / neutralWeight : 0,
    gm: neutralWeight ? sumGM / neutralWeight : 0,
    confidence, saturation: sumSat / count, clipped: clippedWeight / count,
    skin: skinMedians.length ? skinMedians[Math.floor(skinMedians.length / 2)] : null,
  };
}

/**
 * How far a bright photo is pulled toward mid-grey (0..1 of the distance to
 * 118). Studio/high-key shots (white or light-grey backdrop, dress, bright sky)
 * are bright on purpose: when little of the frame is clipped they are only
 * nudged, so they stay airy instead of turning into dull grey. A large clipped
 * share means real over-exposure, which keeps the full pull. Everything is a
 * smoothstep of the inputs, so there is no cliff at any threshold, and a median
 * of 118 or less keeps the original 0.85 exactly.
 */
export function brightPull(median, clipped = 0) {
  const highKey = smoothstep(median, 118, 160) * (1 - smoothstep(clipped, 0.05, 0.25));
  return 0.85 - 0.55 * highKey;
}

function autoValues(stats) {
  const { lo, median, hi, skin } = stats;
  const target = median + (118 - median) * brightPull(median, stats.clipped);
  let gain = clamp(target / Math.max(4, median), 0.45, 3.2);
  // A mostly dark scene with bright practical lights or a strong stage/sunset
  // palette is likely intentional. Keep its mood instead of making it daylight.
  if (median <= 8 || (median < 45 && (hi > 120 || stats.saturation > 0.65))) gain = Math.min(gain, 1.45);
  if (skin !== null) {
    if (skin > 135) gain = Math.min(gain, Math.max(0.65, 195 / skin));
    if (skin < 80 && median > 110) gain = Math.max(gain, Math.min(1.28, 95 / skin));
  }
  const exposure = Math.round(clamp(55 * Math.log2(gain), -60, 90));
  gain = Math.pow(2, exposure / 55);
  const low = lo * gain, high = Math.min(255, hi * gain);
  const shadows = low < 22 ? Math.round(clamp((22 - low) * 1.2, 0, median <= 8 ? 10 : 30)) : 0;
  const highlights = high > 238 ? Math.round(clamp((236 - high) * 1.2, -35, 0)) : 0;
  const range = Math.max(40, high - low);
  let contrastFactor = Math.pow(1 + clamp(((200 - range) / 200) * 0.3, -0.1, 0.26), 2);
  if (low < 128) contrastFactor = Math.min(contrastFactor, 118 / (128 - low));
  if (high > 128) contrastFactor = Math.min(contrastFactor, 117 / (high - 128));
  return {
    exposure, shadows, highlights,
    contrast: Math.round(clamp((Math.sqrt(Math.max(0, contrastFactor)) - 1) * 100, -10, 26)),
    temperature: Math.round(clamp(-stats.rb * 0.3 * stats.confidence, -18, 18)) || 0,
    tint: Math.round(clamp(stats.gm * 0.25 * stats.confidence, -12, 12)) || 0,
    vibrance: stats.saturation > 0.65 ? 0 : 14, sharpen: 10,
  };
}

export function autoEnhance(imageData, faces, defaults) {
  const stats = analyzeColor(imageData, faces);
  return adjustments(defaults, stats ? autoValues(stats) : {});
}

/** Style is an absolute adjustment set on raw source pixels, not an extra pass. */
export function albumColor(imageData, faces, style, sourceImageData, sourceFaces, defaults) {
  return createAlbumColor(style, sourceImageData, sourceFaces, defaults)(imageData, faces);
}

/** One run owns the reference correction; never cache mutable pixels globally. */
export function createAlbumColor(style, sourceImageData, sourceFaces, defaults) {
  let source;
  return (imageData, faces) => {
    const result = adjustments(defaults, style ?? {});
    if (imageData === sourceImageData) return result;
    const targetStats = analyzeColor(imageData, faces);
    if (!targetStats) return result;
    const target = autoValues(targetStats);
    if (!source) {
      const sourceStats = analyzeColor(sourceImageData, sourceFaces);
      source = sourceStats ? autoValues(sourceStats) : defaults;
    }
    for (const key of ['exposure', 'temperature', 'tint', 'highlights', 'shadows']) {
      const value = Number.isFinite(result[key]) ? result[key] : 0;
      const limit = key === 'exposure' ? 100 : key === 'temperature' || key === 'tint' ? 60 : 100;
      result[key] = clamp(value + target[key] - source[key], -limit, limit);
    }
    return result;
  };
}

/** Approximate reference luminance, spread, saturation, and neutral color cast. */
export function matchColor(imageData, referenceImageData, faces, defaults) {
  const target = analyzeColor(imageData, faces), reference = analyzeColor(referenceImageData);
  if (!target || !reference || imageData === referenceImageData) return adjustments(defaults);
  let gain = clamp(reference.median / Math.max(4, target.median), 0.45, 2.8);
  if (target.skin !== null) gain = Math.min(gain, Math.max(0.65, 200 / target.skin));
  const exposure = Math.round(clamp(55 * Math.log2(gain), -60, 80));
  gain = Math.pow(2, exposure / 55);
  const confidence = Math.min(target.confidence, reference.confidence);
  const portrait = target.skin !== null;
  const temperature = Math.round(clamp((reference.rb - target.rb * gain) / 1.3 * confidence, portrait ? -18 : -35, portrait ? 18 : 35));
  const tint = Math.round(clamp((target.gm * gain - reference.gm) / 0.675 * confidence, portrait ? -12 : -25, portrait ? 12 : 25));
  const spread = (reference.hi - reference.lo) / Math.max(20, (target.hi - target.lo) * gain);
  // Constant swatches have no meaningful contrast range to match.
  const contrast = reference.hi - reference.lo < 8 || target.hi - target.lo < 8 ? 0 : Math.round(clamp((Math.sqrt(spread) - 1) * 100, -18, 18));
  const saturation = target.saturation < 0.04 ? 0 : Math.round(clamp((reference.saturation / target.saturation - 1) * 45, portrait ? -18 : -30, portrait ? 12 : 25));
  return adjustments(defaults, { exposure, temperature, tint, contrast, saturation });
}
