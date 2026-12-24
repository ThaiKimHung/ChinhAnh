// Perspective correction: evens out lines that run together because the camera was tilted, up or down (`vertical`)
// or to the side (`horizontal`), and before that straightens lines that the lens bent outwards (`lens` above 0) or
// inwards, each from -100 to 100. The photo keeps its size and stays filled to the corners.
import { createBlankCanvas } from './canvasUtils.js';
import { interpolate } from './depth.js';

export const NO_PERSPECTIVE = { vertical: 0, horizontal: 0, lens: 0 };
export const hasPerspective = ({ vertical, horizontal, lens }) => !!(vertical || horizontal || lens);

// At full strength one side is drawn 1.86 times as wide as it was.
// shortcut: four neighbours per pixel, enough up to about twice; average more if a strength is raised.
const STRENGTH = 0.3 / 100;
const LENS = 0.2 / 100; // of the distance to the centre, at the corners

// Matrices are nine numbers, row by row, for homogeneous coordinates.
const multiply = (a, b) => a.map((_, i) => [0, 1, 2].reduce((sum, k) => sum + a[i - i % 3 + k] * b[k * 3 + i % 3], 0));

export function invert([a, b, c, d, e, f, g, h, i]) {
  const adjugate = [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d];
  const determinant = a * adjugate[0] + b * adjugate[3] + c * adjugate[6];
  return adjugate.map(value => value / determinant);
}

export function apply(m, x, y) {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

/** From a place in the result to the one it is read from, for coordinates where the photo starts at -`shift`. */
export function perspectiveMatrix({ vertical = 0, horizontal = 0 }, width, height, shift = 0) {
  const v = -vertical * STRENGTH, h = -horizontal * STRENGTH;
  const centered = [2 / width, 0, 2 * shift / width - 1, 0, 2 / height, 2 * shift / height - 1, 0, 0, 1];
  return [[1 - Math.abs(v), 0, 0, 0, 1, v, 0, v, 1], [1, 0, h, 0, 1 - Math.abs(h), 0, h, 0, 1], centered]
    .reduce(multiply, invert(centered));
}

/** The part of the lens: a place `r` from the centre (1 at the corners) is read from `scale * (r - bend * r ** 3)`. */
function lensOf({ lens = 0 }, width, height, shift) {
  const bend = lens * LENS, square = (width ** 2 + height ** 2) / 4;
  // As little of the photo as possible is lost: at the nearest edges when they move in, otherwise at the corners.
  const scale = 1 / (1 - bend * (bend > 0 ? Math.min(width, height) ** 2 / 4 / square : 1));
  return { bend, square, scale, x: width / 2 - shift, y: height / 2 - shift };
}

/** Two functions between places: `source` gives the one that a place in the result is read from, `target` goes back. */
export function perspectiveMaps(operation, width, height, shift = 0) {
  const m = perspectiveMatrix(operation, width, height, shift), back = invert(m);
  const { bend, square, scale, x: cx, y: cy } = lensOf(operation, width, height, shift);
  return {
    source(x, y) {
      const [u, v] = apply(m, x, y), dx = u - cx, dy = v - cy;
      const factor = scale * (1 - bend * (dx * dx + dy * dy) / square);
      return [cx + dx * factor, cy + dy * factor];
    },
    target(u, v) {
      const dx = u - cx, dy = v - cy, from = Math.sqrt((dx * dx + dy * dy) / square) / scale;
      if (!bend || !from) return apply(back, u, v);
      let r = from;
      // Newton's method. Beyond 1.2 the curve would turn back, and nothing out there is ever shown.
      for (let i = 0, step = 1; i < 8 && Math.abs(step) > 1e-7; i++) {
        step = (r - bend * r * r * r - from) / (1 - 3 * bend * r * r);
        r = Math.min(1.2, r - step);
      }
      const factor = r / from / scale;
      return apply(back, cx + dx * factor, cy + dy * factor);
    },
  };
}

/** The CSS transform, from the top left corner, that shows a photo of this size as it will be, but for the lens. */
export function perspectivePreview(operation, width, height) {
  const [a, b, c, d, e, f, g, h, i] = invert(perspectiveMatrix(operation, width, height));
  return `matrix3d(${[a, d, 0, g, b, e, 0, h, 0, 0, 1, 0, c, f, 0, i].join(', ')})`;
}

/** The corrected pixels of a photo with 8 or 16 bits, pausing between bands of rows. */
export function* perspectiveSteps({ data, width, height }, operation) {
  const m = perspectiveMatrix(operation, width, height, .5);
  const { bend, square, scale, x: cx, y: cy } = lensOf(operation, width, height, .5);
  const result = new data.constructor(data.length);
  for (let y = 0, i = 0; y < height; y++) {
    if (y % 128 === 0) yield;
    for (let x = 0; x < width; x++, i += 4) {
      const w = m[6] * x + m[7] * y + m[8];
      const dx = (m[0] * x + m[1] * y + m[2]) / w - cx, dy = (m[3] * x + m[4] * y + m[5]) / w - cy;
      const factor = scale * (1 - bend * (dx * dx + dy * dy) / square);
      interpolate(data, width, height, cx + dx * factor, cy + dy * factor, result, i);
    }
  }
  return result;
}

/** What the lens part makes of a picture, small enough to follow the slider. CSS cannot bend lines. */
export function lensPreview(picture, lens) {
  try {
    return bendPicture(picture, lens);
  } catch (error) {
    console.warn('No room for the lens preview.', error);
    return null; // the stage shows the picture as it is, applying still works or says why not
  }
}

function bendPicture(picture, lens) {
  const workingWidth = picture.workingWidth || picture.width, workingHeight = picture.workingHeight || picture.height;
  const small = Math.min(1, Math.sqrt(1_200_000 / (workingWidth * workingHeight)));
  const canvas = createBlankCanvas(Math.max(1, Math.round(workingWidth * small)), Math.max(1, Math.round(workingHeight * small)));
  const { width, height } = canvas, context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(picture, 0, 0, width, height);
  const steps = perspectiveSteps(context.getImageData(0, 0, width, height), { lens });
  let step;
  do step = steps.next(); while (!step.done);
  context.putImageData(new ImageData(step.value, width, height), 0, 0);
  return Object.assign(canvas, { workingWidth, workingHeight });
}
