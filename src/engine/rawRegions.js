/** The sRGB transfer curve as LibRaw's `gamm`. It takes six values and silently ignores two. */
export const SRGB_GAMMA = [1 / 2.4, 12.92, 0, 0, 0, 0];

// Fujifilm X-Trans photos take LibRaw over ten seconds to demosaic on one
// thread. Decoding the photo in regions gives the same pixels as long as each
// cut keeps LibRaw's own 496 px tiles and the 6 px sensor pattern in place.
const GRID = 1488; // lowest common multiple of 496 and 6
const MARGIN = 32; // pixels next to a cut that differ from a whole decode
const SMALLEST = 512; // LibRaw refuses X-Trans photos under one tile

function cuts(length, parts) {
  const last = Math.floor((length - SMALLEST) / GRID); // the last cut that leaves enough to decode
  const inner = Array.from({ length: parts - 1 }, (_, i) =>
    Math.min(last, Math.round((i + 1) * length / parts / GRID)) * GRID);
  return [...new Set([0, ...inner.filter(cut => cut > 0), length])];
}

/** At most `count` regions: `crop` [x, y, width, height] to decode and `keep` [left, top, right, bottom] in the photo. */
export function splitRegions(width, height, count) {
  let best;
  for (let columns = 1; columns <= count; columns++) {
    const xs = cuts(width, columns), ys = cuts(height, Math.floor(count / columns));
    const regions = ys.slice(1).flatMap((bottom, j) => xs.slice(1).map((right, i) => {
      const x = xs[i], y = ys[j];
      return {
        crop: [x, y, Math.min(width, right + 2 * MARGIN) - x, Math.min(height, bottom + 2 * MARGIN) - y],
        keep: [x && x + MARGIN, y && y + MARGIN, Math.min(width, right + MARGIN), Math.min(height, bottom + MARGIN)],
      };
    }));
    const largest = Math.max(...regions.map(({ crop }) => crop[2] * crop[3]));
    if (!best || largest < best.largest) best = { largest, regions };
  }
  return best.regions;
}

// Collects linear regions into one photo, turned by LibRaw's `flip`, and applies its automatic brightness.
function createPhoto(width, height, flip) {
  const data = new Uint16Array(width * height * 3);
  const histograms = [0, 1, 2].map(() => new Uint32Array(8192));
  const outWidth = flip & 4 ? height : width;
  const position = (x, y) => {
    const column = flip & 1 ? width - 1 - x : x, row = flip & 2 ? height - 1 - y : y;
    return 3 * (flip & 4 ? column * outWidth + row : row * outWidth + column);
  };
  return {
    add(pixels, { crop: [x0, y0, cropWidth, cropHeight], keep: [left, top, right, bottom] }) {
      if (pixels.length !== cropWidth * cropHeight * 3) throw new Error('LibRaw cropped a region differently');
      const step = position(1, 0) - position(0, 0);
      for (let y = top; y < bottom; y++) {
        let from = 3 * ((y - y0) * cropWidth + left - x0);
        for (let x = left, to = position(left, y); x < right; x++, to += step, from += 3) {
          for (let c = 0; c < 3; c++) {
            const value = pixels[from + c];
            histograms[c][value >> 3]++;
            data[to + c] = value;
          }
        }
      }
    },
    finish() {
      const curve = toneCurve(histograms, width * height);
      for (let i = 0; i < data.length; i++) data[i] = curve[data[i]];
      return { data, width: outWidth, height: flip & 4 ? width : height, colors: 3, bits: 16 };
    },
  };
}

// What LibRaw does in a whole decode: 1% of the pixels may clip, then the sRGB curve.
function toneCurve(histograms, pixels) {
  const allowed = Math.trunc(Math.fround(Math.fround(pixels) * Math.fround(.01)));
  let white = 0;
  for (const histogram of histograms) {
    let level = 8192;
    for (let total = 0; --level > 32;) if ((total += histogram[level]) > allowed) break;
    white = Math.max(white, level);
  }
  const [power, slope] = SRGB_GAMMA;
  let low = 0, high = 1, join;
  for (let i = 0; i < 48; i++) {
    join = (low + high) / 2;
    if ((Math.pow(join / slope, -power) - 1) / power - 1 / join > -1) high = join;
    else low = join;
  }
  const offset = join * (1 / power - 1);
  return Uint16Array.from({ length: 65536 }, (_, i) => {
    // LibRaw wraps the sample exactly at white around to 0, a black dot. Here it stays white.
    if (i >= white * 8) return 65535;
    const level = i * (1 / (white * 8)); // a division rounds differently from LibRaw
    return 65536 * (level < join / slope ? level * slope : Math.pow(level, power) * (1 + offset) - offset);
  });
}

/**
 * An X-Trans photo with the pixels of a whole decode, or null when only that can give them.
 * `meta` is LibRaw's full metadata; `decodePart` decodes with the options it is given.
 */
export async function decodeInRegions(meta, count, decodePart) {
  // `width` and `height` are already turned for some portrait photos, unlike crops.
  const { iwidth: width, iheight: height, flip, filters, pixel_aspect: aspect, color_data: { cam_mul: [red, , blue] } } = meta;
  // Without the camera's white balance LibRaw measures one over the whole photo.
  if (filters !== 9 || aspect !== 1 || !(red > 0 && blue > 0)) return null;
  const regions = splitRegions(width, height, count);
  if (regions.length < 2) return null;
  // The white level depends on the brightest sample of the whole photo.
  const { maximum } = await decodePart({ halfSize: true });
  const photo = createPhoto(width, height, flip);
  await Promise.all(regions.map(async region => {
    const { data } = await decodePart({
      cropbox: region.crop, userFlip: 0, adjustMaximumThr: 0, userSat: maximum,
      noAutoBright: true, gamm: [1, 1, 0, 0, 0, 0],
    });
    photo.add(data, region);
  }));
  return photo.finish();
}
