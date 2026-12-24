// Soft canvas with what opening and saving a whole PSD also needs: PNG data
// URLs that decode back to their pixels, blobs and text drawn as its box.
import { initializeCanvas, writePsdUint8Array } from 'ag-psd';
import { softCanvas, useSoftCanvas } from './softCanvas.js';
import { createBlankCanvas } from '../src/engine/canvasUtils.js';
import { prepareLayers, renderLayers } from '../src/engine/layers.js';
import { importPsd } from '../src/engine/psdImport.js';
import { exportPsd } from '../src/engine/psdExport.js';

export const solid = (width, height, color = [200, 100, 50, 255]) =>
  ({ width, height, data: Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => color[i % 4]) });

let serial = 0; // layers.js remembers decoded images by URL across tests

export function usePsdCanvas(t, installedFonts = ['Arial']) {
  const saved = new Map();
  const images = new Proxy({}, { get: (_, url) => {
    if (saved.has(url)) return saved.get(url);
    const [, width, height] = /width="(\d+)" height="(\d+)"/.exec(decodeURIComponent(url));
    return softCanvas(+width, +height, '#808080'); // the placeholder drawing
  } });
  useSoftCanvas(t, images);
  initializeCanvas(softCanvas, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));
  const canvas = softCanvas(1, 1), context = canvas.getContext('2d');
  Object.assign(Object.getPrototypeOf(canvas), {
    toDataURL() {
      const url = 'data:image/png;base64,' + Buffer.from('png ' + ++serial).toString('base64');
      saved.set(url, { width: this.width, height: this.height, pixels: this.pixels.slice() });
      return url;
    },
    toBlob(done) { done(new Blob([this.toDataURL()], { type: 'image/png' })); },
  });
  Object.assign(Object.getPrototypeOf(context), {
    // A missing family falls through to the generic one, which has its own width.
    measureText(text) {
      const known = installedFonts.some(name => this.font.includes('"' + name + '"'));
      return { width: text.length * (known ? 7 : this.font.endsWith('monospace') ? 6 : 5) };
    },
    fillText() { this.fillRect(0, -1, 2, 2); },
  });
  const url = image => {
    const surface = createBlankCanvas(image.width, image.height);
    surface.getContext('2d').putImageData(image, 0, 0);
    return surface.toDataURL();
  };
  return { url };
}

export const file = bytes => new File([bytes], 'a.psd');
export const build = (psd, options) => file(writePsdUint8Array({ width: 40, height: 30, imageData: solid(40, 30), ...psd },
  { noBackground: true, ...options }));

/** Save an opened document the way the editor does. */
export async function save(doc, layers = doc.layers, options) {
  const { width, height, colorInfo } = doc;
  const base = softCanvas(width, height, '#ffffff'), composite = softCanvas(width, height, '#ffffff');
  const plain = layers.map(layer => ({ ...layer, effects: undefined })); // the soft canvas has no filters
  await prepareLayers(plain);
  renderLayers(composite.getContext('2d'), plain);
  return exportPsd({ base, composite, layers, colorInfo, ...options });
}

export const reopen = async (doc, layers, options) => importPsd(file((await save(doc, layers, options)).blob));
