import { createPrintTransform, engineError, isCmykProfile, profileError } from './printColor.js';

// Keep the fourth ink (black) separate from layer transparency. Limit
// temporary CMYKA buffers to a tile even for full resolution documents.
const tile = 65536 * 4;

function inksToRGB(cms, inkData, data, offset) {
  const n = Math.min(tile, data.length - offset);
  const input = new inkData.constructor(n / 4 * 5);
  for (let i = 0, j = 0; i < n; i += 4, j += 5) {
    for (let c = 0; c < 4; c++) input[j + c] = inkData[offset + i + c];
    input[j + 4] = data[offset + i + 3];
  }
  return cms.toRGB(input);
}

// The buffer each ink was converted into. Comparing with the document's base is
// not enough: an edited base has new pixels beside the old ink.
const readFrom = new WeakMap();

// Translucent pixels lose precision in a premultiplied canvas: allow one 8-bit
// code, more as alpha falls.
function gives(rgb, r, data, i, scale, max) {
  const slack = max * max / (255 * data[i + 3]);
  for (let c = 0; c < 3; c++) {
    if (Math.abs(rgb[r + c] * scale - data[i + c]) > slack) return false;
  }
  return true;
}

export async function readInks(psd, icc, warnings) {
  let printProfile = isCmykProfile(icc) ? icc : undefined;
  let cms, estimated = false;
  try {
    cms = await createPrintTransform(printProfile, { paper: false });
  } catch (error) {
    // Without the engine the profile cannot be judged, so it stays with the document.
    estimated = error.message === engineError;
    if (!estimated) printProfile = undefined;
    cms = await createPrintTransform();
  }
  psd.colorInfo = { bits: psd.bitsPerChannel, space: 'srgb', cmyk: true, printProfile, ...(estimated && { estimated }) };
  if (estimated) warnings?.add('Không tải được bộ xử lý màu nên màu hiển thị chỉ là ước lượng.');
  else if (!printProfile) warnings?.add('Không có ICC CMYK đọc được. Màu hiển thị chỉ là ước lượng.');
  try {
    const stack = [psd];
    while (stack.length) {
      const node = stack.pop();
      if (node.children) stack.push(...node.children);
      if (!node.imageData?.inkData) continue;
      const { inkData, data } = node.imageData;
      for (let offset = 0; offset < data.length; offset += tile) {
        data.set(inksToRGB(cms, inkData, data, offset), offset);
      }
      readFrom.set(inkData, data);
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
  // Ink was read with the default intent, so it is checked the same way, and with
  // the estimate if that is what made the pixels.
  const reader = same ? await createPrintTransform(info?.estimated ? undefined : profile, { paper: false }) : null;
  const estimate = await createPrintTransform(undefined, { paper: false });
  if (cms.approximate) warnings.add('CMYK chưa gắn ICC. Hãy kiểm tra với nhà in trước khi in.');
  let separator = cms;
  function separate(data) {
    try {
      return separator.toCMYK(data);
    } catch (error) {
      if (error.message !== profileError) throw error;
      warnings.add('Hồ sơ ICC này không chuyển được ảnh sang CMYK. Phần phải chuyển lại chỉ là ước lượng.');
      separator = estimate;
      return separator.toCMYK(data);
    }
  }

  // The source ink stays wherever it still gives the pixel; the rest is converted.
  let yielded = performance.now();
  async function convert(image, source) {
    if (!image) return;
    const { data } = image;
    const known = reader && source?.inkData && source.width === image.width && source.height === image.height &&
      source.inkData.length === data.length ? source.inkData : null;
    const max = data instanceof Uint16Array ? 65535 : 255;
    const scale = max / (known instanceof Uint16Array ? 65535 : 255);
    const untouched = !!known && readFrom.get(known) === data;
    // At the same depth the source array is shared until one pixel differs.
    let ink = known && scale === 1 ? known : new data.constructor(data.length);
    if (untouched && ink === known) {
      image.inkData = ink;
      return;
    }
    for (let offset = 0; offset < data.length; offset += tile) {
      const end = Math.min(offset + tile, data.length);
      const rgb = known && !untouched ? inksToRGB(reader, known, data, offset) : null;
      let fresh;
      for (let i = offset; i < end; i += 4) {
        if (rgb && !data[i + 3]) {
          // Removed content must not stay in the file as ink nobody can see.
          if (known[i] || known[i + 1] || known[i + 2] || known[i + 3]) {
            if (ink === known) ink = known.slice();
            ink.fill(0, i, i + 4);
          }
          continue;
        }
        if (known && (!rgb || gives(rgb, i - offset, data, i, scale, max))) {
          if (scale !== 1) for (let c = 0; c < 4; c++) ink[i + c] = Math.round(known[i + c] * scale);
          continue;
        }
        fresh ??= separate(data.subarray(offset, end));
        if (ink === known) ink = known.slice();
        const j = (i - offset) / 4 * 5;
        for (let c = 0; c < 4; c++) ink[i + c] = fresh[j + c];
      }
      if (performance.now() - yielded > 50) {
        await new Promise(resolve => setTimeout(resolve));
        yielded = performance.now();
      }
    }
    image.inkData = ink;
  }
  try {
    await convert(children[0].imageData, info?.base);
    for (const child of children.slice(1)) {
      const layer = layers[child.id - 2];
      const unchanged = layer && !layer.rotation && !layer.flipX && !layer.flipY &&
        !layer.smartFilters?.list?.length && !layer.smartId && !layer.embeddedPsd;
      await convert(child.imageData, unchanged && (layer.nativeInks ?? layer.highDepth));
    }
    if (children.length === 1) merged.inkData = children[0].imageData.inkData;
    else await convert(merged);
  } finally {
    cms.close();
    reader?.close();
  }
}
