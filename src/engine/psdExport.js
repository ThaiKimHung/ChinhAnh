import { byteArrayToBase64, writePsdUint8Array } from 'ag-psd';
import { createBlankCanvas, readImage } from './canvasUtils.js';
import { prepareLayers, renderLayers, paintMask } from './layers.js';
import { exportFilterMask } from './filterMask.js';
import { exportType } from './psdType.js';
import { exportVector } from './psdVector.js';
import { exportPlacement } from './psdSmart.js';
import { iccProfile } from './colorProfiles.js';
import { layerPixels, originalMask, preparePixels } from './psdPixels.js';

const MIME = 'image/vnd.adobe.photoshop';
const blendModes = {
  'source-over': 'normal', 'soft-light': 'soft light', 'hard-light': 'hard light',
  'color-dodge': 'color dodge', 'color-burn': 'color burn',
};

function guid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (b, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0')).join('');
}

async function embedded(source, name) {
  // Preserve the original file, including resolution. Convert unsupported
  // browser image encodings to a lossless format Photoshop can open.
  let data, extension;
  const prefix = /^data:image\/(png|jpeg);base64,/i.exec(source);
  if (prefix) {
    extension = prefix[1].toLowerCase() === 'png' ? 'png' : 'jpg';
    const raw = atob(source.slice(prefix[0].length));
    data = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
  } else {
    const image = await readImage(source);
    const canvas = createBlankCanvas(image.naturalWidth, image.naturalHeight);
    try {
      canvas.getContext('2d').drawImage(image, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Không thể nhúng ảnh vào PSD.');
      data = new Uint8Array(await blob.arrayBuffer());
      extension = 'png';
    } finally {
      canvas.width = 0;
    }
  }
  return { id: guid(), name: name.replace(/\.[^.]+$/, '') + '.' + extension, data };
}

function geometry(layer, width, height) {
  const w = layer.width * width / 100, h = layer.height * height / 100;
  const x = layer.x * width / 100, y = layer.y * height / 100;
  const radians = layer.rotation * Math.PI / 180;
  const c = Math.cos(radians), s = Math.sin(radians);
  const point = (u, v) => [x + c * u - s * v, y + s * u + c * v];
  const dx = (Math.abs(c * w) + Math.abs(s * h)) / 2;
  const dy = (Math.abs(s * w) + Math.abs(c * h)) / 2;
  const left = Math.floor(x - dx + 1e-8), top = Math.floor(y - dy + 1e-8);
  const rw = Math.ceil(x + dx - 1e-8) - left, rh = Math.ceil(y + dy - 1e-8) - top;
  return { w, h, x, y, c, s, point, left, top, rw, rh };
}

function smartTransform(layer, g, size) {
  const fit = layer.fit === 'contain' ? Math.min : Math.max;
  const scale = fit(g.w / size.width, g.h / size.height);
  const dx = size.width * scale / 2 * (layer.flipX ? -1 : 1);
  const dy = size.height * scale / 2 * (layer.flipY ? -1 : 1);
  return {
    transform: [...g.point(-dx, -dy), ...g.point(dx, -dy), ...g.point(dx, dy), ...g.point(-dx, dy)],
    cropped: Math.abs(dx) > g.w / 2 + 0.001 || Math.abs(dy) > g.h / 2 + 0.001,
  };
}

// Native PSD layers remain useful outside the app. XMP additionally records
// shape/brush parameters that would otherwise be reduced to pixels on reopen.
function metadata(entries) {
  const data = byteArrayToBase64(new TextEncoder().encode(JSON.stringify(entries)));
  return '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    '<rdf:Description rdf:about="" xmlns:lm="https://lenmau.app/ns/1.0/"><lm:layers>' +
    data + '</lm:layers></rdf:Description></rdf:RDF></x:xmpmeta>';
}

// Rebuild nested group runs in stacking order, even when the user moved
// individual layers in the editor's flat list.
async function groupChildren(children, paths) {
  const roots = [], stack = [];
  for (const child of children) {
    const groups = paths.get(child) ?? [];
    let parent = roots;
    for (const [depth, descriptor] of groups.entries()) {
      const { key, mask, ...properties } = descriptor;
      if (stack[depth]?.key !== key) {
        stack.length = depth;
        const group = { ...properties, children: [] };
        if (mask?.source) {
          const { source, ...maskInfo } = mask;
          const image = await readImage(source);
          const canvas = createBlankCanvas(image.naturalWidth, image.naturalHeight);
          canvas.getContext('2d').drawImage(image, 0, 0);
          group.mask = { ...maskInfo, canvas };
        }
        parent.push(group);
        stack.push({ key, group });
      }
      parent = stack[depth].group.children;
    }
    stack.length = groups.length;
    parent.push(child);
  }
  return roots;
}

export async function exportPsd({ base, composite, layers = [], overlay, overlayIndex = layers.length,
  colorInfo, bits = colorInfo?.bits ?? (layers.some(l => l.highDepth) ? 16 : 8), profile = 'original', printProfile, intent, returnPixels = false, pixelsOnly = false }) {
  const cmyk = profile === 'cmyk' || (profile === 'original' && colorInfo?.cmyk);
  const space = cmyk ? 'srgb' : profile === 'original' ? colorInfo?.space ?? 'srgb' : profile;
  const icc = cmyk ? (profile === 'original' ? colorInfo.printProfile : printProfile) : profile === 'original' && colorInfo?.icc ? colorInfo.icc : space instanceof Uint8Array ? space : iccProfile(space);
  const { width, height } = composite;
  const warnings = new Set();
  const children = [{ name: 'Ảnh nền', id: 1, canvas: base }];
  const entries = [null];
  const linkedFiles = [];
  const shared = new Map();
  const paths = new Map();
  const buffers = [];
  let pixels = width * height * (overlay ? 3 : 2);
  function allocate(w, h) {
    pixels += w * h;
    if (!(w > 0 && h > 0 && w <= 30000 && h <= 30000 && pixels <= 60_000_000)) {
      throw new Error('PSD có quá nhiều điểm ảnh. Hãy giảm kích thước hoặc số lớp rồi thử lại.');
    }
    const canvas = createBlankCanvas(w, h);
    buffers.push(canvas);
    return canvas;
  }

  try {
    const sizes = await prepareLayers(layers);
    for (const [i, layer] of layers.entries()) {
      const g = geometry(layer, width, height);
      const { left, top, rw, rh } = g;
      if (layer.type !== 'adjustment' && (pixels + rw * rh > 60000000 || rw > 30000 || rh > 30000)) {
        throw new Error('PSD có quá nhiều điểm ảnh. Hãy chọn Bản đang chỉnh hoặc giảm số lớp.');
      }
      const precise = layer.highDepth && (bits === 16 || space !== 'srgb') && rw * rh <= 32000000
        ? layerPixels(layer, g) : null;
      if (bits === 16 && layer.highDepth && !precise) warnings.add('Một lớp có biến đổi hoặc bộ lọc cần dựng bằng bản xem trước 8 bit.');
      const canvas = layer.type === 'adjustment' || precise ? undefined : allocate(rw, rh);
      if (precise) pixels += rw * rh;
      const local = {
        ...layer, effects: undefined, visible: true, opacity: 100, blend: 'source-over', mask: null,
        x: (g.x - left) * 100 / rw, y: (g.y - top) * 100 / rh,
        width: g.w * 100 / rw, height: g.h * 100 / rh, fontSize: layer.fontSize * width / rw,
      };
      const ctx = canvas?.getContext('2d');
      if (ctx) renderLayers(ctx, [local]);
      const child = {
        id: i + 2, name: layer.type === 'text' && layer.text ? layer.text : layer.name,
        effects: layer.effects,
        vectorMask: layer.vectorMask,
        clipping: layer.clipping,
        canvas, imageData: precise ?? undefined, left, top, opacity: layer.opacity / 100, hidden: !layer.visible,
        blendMode: blendModes[layer.blend] ?? layer.blend, protected: { all: !!layer.locked },
      };
      const props = layer.nativeProperties;
      if (props) {
        const original = props.original;
        if (layer.blend === props.blend) child.blendMode = original.blendMode;
        if (layer.locked === props.locked) child.protected = original.protected;
        if (layer.visible === props.visible) child.hidden = original.hidden;
        const groups = layer.visible && !props.visible && props.groups.some(g => g.hidden) ? [] : props.groups;
        if (layer.opacity === props.opacity && groups === props.groups) {
          child.opacity = original.opacity;
          child.fillOpacity = original.fillOpacity;
        } else {
          const alpha = groups.reduce((a, group) => a * (group.opacity ?? 1) * (group.fillOpacity ?? 1), 1);
          if (alpha > 0) child.opacity = Math.min(1, child.opacity / alpha);
        }
        paths.set(child, groups);
      }
      const saved = { ...layer, mask: { ...layer.mask } };
      for (const key of ['source', 'embeddedPsd', 'smartFile', 'nativeText', 'nativeTypeOrigin',
        'nativeSmart', 'nativeVector', 'nativeProperties', 'vectorMask', 'effects', 'smartFilters', 'filterMask',
        'filterMaskUnreadable', 'adjustment', 'highDepth', 'nativeInks', 'nativeMask']) delete saved[key];
      let cropped = false;
      const raster = (layer.highDepth || layer.nativeInks) && !layer.rawName && !layer.embeddedPsd && !layer.nativeSmart &&
        !layer.smartFilters?.list.length && !layer.smartId;
      if (layer.type === 'photo' && !raster && !pixelsOnly) {
        let file = layer.smartId && shared.get(layer.smartId);
        if (!file) {
          const original = layer.nativeSmart?.info;
          if (layer.rawName && layer.smartFile && !layer.embeddedPsd) {
            file = { ...original, id: guid(), name: layer.rawName, data: new Uint8Array(await layer.smartFile.arrayBuffer()) };
            warnings.add('PSD chứa tệp RAW gốc và có thể bao gồm thông tin máy ảnh, vị trí chụp.');
          } else if (original && !layer.embeddedPsd && (layer.smartFile || original.linkedFile)) {
            file = { ...original, id: guid() };
            if (layer.smartFile) file.data = new Uint8Array(await layer.smartFile.arrayBuffer());
            if (original.linkedFile) warnings.add('Tệp PSD giữ liên kết ngoài. Máy khác có thể cần tìm lại tệp nguồn.');
          } else if (layer.embeddedPsd) {
            const data = new Uint8Array(await layer.embeddedPsd.arrayBuffer());
            const suffix = data[5] === 2 ? '.psb' : '.psd';
            file = { id: guid(), name: layer.name.replace(/\.[^.]+$/, '') + suffix, data };
          } else if (layer.highDepth) {
            const src = layer.highDepth;
            const profile = src.colorSpace instanceof Uint8Array ? src.colorSpace : iccProfile(src.colorSpace);
            const data = writePsdUint8Array({ width: src.width, height: src.height, bitsPerChannel: 16,
              imageData: src, children: [{ name: layer.name, imageData: src }], imageResources: { iccProfile: profile } });
            file = { id: guid(), name: layer.name + '.psd', data };
          } else {
            file = await embedded(layer.source, layer.name);
          }
          linkedFiles.push(file);
          if (layer.smartId) shared.set(layer.smartId, file);
        }
        const placement = smartTransform(layer, g, sizes[i]);
        cropped = placement.cropped;
        child.placedLayer = exportPlacement(layer, width, height, {
          id: file.id, placed: guid(), type: 'raster', transform: placement.transform,
          ...sizes[i], resolution: { value: 72, units: 'Density' },
        });
        exportFilterMask(layer, child, width, height, paintMask);
        saved.photoId = file.id;
      } else if (layer.type === 'adjustment') {
        child.adjustment = layer.adjustment;
      } else if (layer.type === 'text') {
        child.text = exportType(layer, width, height, ctx);
        warnings.add('Chữ có thể hiển thị khác nếu máy mở PSD thiếu phông chữ.');
      } else if (!raster && layer.type !== 'photo') {
        Object.assign(child, exportVector(layer, width, height));
      }

      const mask = layer.mask;
      if (!pixelsOnly && mask?.source && layer.type !== 'adjustment' && !raster) {
        const file = await embedded(mask.source, 'mask.png');
        linkedFiles.push(file);
        saved.mask.sourceId = file.id;
        delete saved.mask.source;
      }
      const original = originalMask(layer, width, height);
      if (original) child.mask = original;
      else if (cropped || mask?.source || mask?.strokes?.length || mask?.feather || (mask && mask.shape !== 'none')) {
        const surface = allocate(rw, rh);
        const m = surface.getContext('2d');
        m.fillStyle = '#000';
        m.fillRect(0, 0, rw, rh);
        renderLayers(m, [{ ...local, nativeVector: null, type: 'rect', color: '#ffffff', mask: { ...mask, disabled: false } }]);
        child.mask = { canvas: surface, top, left, defaultColor: 0, disabled: !!mask.disabled };
      }
      children.push(child);
      entries.push(layer.type === 'adjustment' || raster ? null : { id: child.id, layer: saved, transform: child.placedLayer?.transform });
    }
    if (overlay) {
      children.splice(overlayIndex + 1, 0, { name: 'Khung, logo và chữ lặp', canvas: overlay, id: layers.length + 2 });
      entries.push(null);
      warnings.add('Khung, logo và chữ lặp được gộp thành một lớp ảnh.');
    }
    const imageData = preparePixels(children, composite, colorInfo, bits, space, warnings);
    if (pixelsOnly) return { ...imageData, colorSpace: space };
    if (cmyk) {
      const { writeInks } = await import('./psdInks.js');
      await writeInks(children, imageData, layers, colorInfo, icc, intent, warnings);
    }
    const bytes = writePsdUint8Array({
      width, height, imageData, colorMode: cmyk ? 4 : 3, bitsPerChannel: bits, children: await groupChildren(children, paths),
      linkedFiles: linkedFiles.length ? linkedFiles : undefined,
      imageResources: { xmpMetadata: metadata(entries), ...(icc && { iccProfile: icc }) },
    }, { noBackground: true, trimImageData: bits === 8 && !cmyk });
    if (bytes.length > 128 * 1024 * 1024) warnings.add('PSD vượt giới hạn mở lại 128 MiB của Lên Màu. Hãy lưu thêm bản nhỏ hơn.');
    return { blob: new Blob([bytes], { type: MIME }), warnings: [...warnings],
      highDepth: returnPixels && bits === 16 ? { ...imageData, colorSpace: space } : undefined };
  } finally {
    for (const canvas of buffers) canvas.width = 0;
  }
}
