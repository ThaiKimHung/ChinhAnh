import { createPrintTransform, isCmykProfile } from './printColor.js';

// Keep the fourth ink (black) separate from layer transparency. Limit
// temporary CMYKA buffers to a tile even for full resolution documents.
const tile = 65536 * 4;

export async function readInks(psd, icc, warnings) {
  let printProfile = isCmykProfile(icc) ? icc : undefined;
  let cms;
  try {
    cms = await createPrintTransform(printProfile, { paper: false });
  } catch {
    printProfile = undefined;
    cms = await createPrintTransform();
  }
  psd.colorInfo = { bits: psd.bitsPerChannel, space: 'srgb', cmyk: true, printProfile };
  if (!printProfile) warnings?.add('Không có ICC CMYK đọc được. Màu hiển thị chỉ là ước lượng.');
  try {
    const stack = [psd];
    while (stack.length) {
      const node = stack.pop();
      if (node.children) stack.push(...node.children);
      if (!node.imageData?.inkData) continue;
      const { inkData, data } = node.imageData;
      for (let offset = 0; offset < data.length; offset += tile) {
        const n = Math.min(tile, data.length - offset);
        const input = new inkData.constructor(n / 4 * 5);
        for (let i = 0, j = 0; i < n; i += 4, j += 5) {
          for (let c = 0; c < 4; c++) input[j + c] = inkData[offset + i + c];
          input[j + 4] = data[offset + i + 3];
        }
        data.set(cms.toRGB(input), offset);
      }
    }
  } finally {
    cms.close();
  }
}

export async function writeInks(children, merged, layers, info, profile, intent, warnings) {
  const cms = await createPrintTransform(profile, { intent, paper: false });
  const original = info?.printProfile;
  const same = profile === original || (profile && profile.length === original?.length &&
    profile.every((v, i) => v === original[i]));
  if (cms.approximate) warnings.add('CMYK chưa gắn ICC. Hãy kiểm tra với nhà in trước khi in.');
  function convert(image, source) {
    if (!image) return;
    if (same && source?.inkData && source.width === image.width && source.height === image.height) {
      image.inkData = source.inkData;
      return;
    }
    const { data } = image;
    const ink = image.inkData = new data.constructor(data.length);
    for (let offset = 0; offset < data.length; offset += tile) {
      const result = cms.toCMYK(data.subarray(offset, offset + tile));
      for (let i = 0, j = offset; i < result.length; i += 5, j += 4) {
        for (let c = 0; c < 4; c++) ink[j + c] = result[i + c];
      }
    }
  }
  try {
    convert(children[0].imageData, info?.base);
    for (const child of children.slice(1)) {
      const layer = layers[child.id - 2];
      const unchanged = layer && !layer.rotation && !layer.flipX && !layer.flipY &&
        !layer.smartFilters?.list?.length && !layer.smartId && !layer.embeddedPsd;
      convert(child.imageData, unchanged && (layer.nativeInks ?? layer.highDepth));
    }
    if (children.length === 1) merged.inkData = children[0].imageData.inkData;
    else convert(merged);
  } finally {
    cms.close();
  }
}
