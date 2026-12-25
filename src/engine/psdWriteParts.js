import { encodeLayer, writePsdUint8Array } from 'ag-psd';

/** All layers of a document, without its groups, in one fixed order. */
export const layersOf = children => (children ?? []).flatMap(node => node.children ? layersOf(node.children) : [node]);

const MASKS = ['mask', 'realMask'];

/** What is needed of a layer to compress its pictures. */
export function picturesOf(layer) {
  const { top, left, right, bottom, imageData } = layer;
  return { top, left, right, bottom, imageData, ...Object.fromEntries(MASKS.filter(key => layer[key]).map(key => [key, layer[key]])) };
}

/** The memory that holds the pictures of a part, each once. */
export const buffersOf = ({ layer, imageData }) => [...new Set([imageData, layer?.imageData, layer?.mask?.imageData, layer?.realMask?.imageData]
  .map(image => image?.data?.buffer).filter(Boolean))];

/** The document without the pixels of its layers and of the merged picture. */
export function withoutPictures({ imageData: _image, ...psd }) {
  const strip = ({ imageData: _pixels, ...node }) => {
    if (node.children) node.children = node.children.map(strip);
    for (const key of MASKS) if (node[key]?.imageData && !node.children) node[key] = { ...node[key], imageData: undefined };
    return node;
  };
  return { ...psd, children: psd.children?.map(strip) };
}

/**
 * Writes a PSD that comes in parts, so that only one layer is there uncompressed at a time: first the document
 * `withoutPictures`, then `picturesOf` each of `layersOf` it, then the merged picture, which returns the bytes.
 */
export function psdFromParts() {
  let psd, options, layers, next = 0, size = 2 ** 20;
  return part => {
    if (part.psd) {
      ({ psd, options = {} } = part);
      layers = layersOf(psd.children);
      for (const { data } of psd.linkedFiles ?? []) size += data?.byteLength ?? 0;
    } else if (part.layer) {
      const layer = layers[next], { colorMode = 3, bitsPerChannel = 8 } = psd;
      const { layer: _pixels, ...encoded } = encodeLayer(part.layer, next === 0 && layer === psd.children[0], { ...options, colorMode, bitsPerChannel });
      for (const { data } of encoded.channels) size += data?.length ?? 0;
      layer.encoded = encoded;
      next++;
    } else {
      // Memory that is reserved but not written costs nothing, a second buffer to grow into does.
      return writePsdUint8Array({ ...psd, imageData: part.imageData }, { ...options, reserve: size + (part.imageData?.data.byteLength ?? 0) });
    }
  };
}
