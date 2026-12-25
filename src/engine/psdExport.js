import { byteArrayToBase64 } from 'ag-psd';
import { createBlankCanvas, readImage } from './canvasUtils.js';
import { originalMask, blendsThrough, clippedGroups, drawnApart, exceeds, onAdjustment, groupAlpha, groupsOf, groupsWithoutStyles, patternAnchor, splitGroups, prepareLayers, renderLayers, paintMask, placedVectorMask } from './layers.js';
import { losesChannels, writeBlendIf } from './blendIf.js';
import { writeComps } from './layerComps.js';
import { hasStyles, scaleEffects } from './layerEffects.js';
import { exportFilterMask } from './filterMask.js';
import { patternsOf } from './pattern.js';
import { exportType } from './psdType.js';
import { exportVector } from './psdVector.js';
import { exportPlacement } from './psdSmart.js';
import { iccProfile } from './colorProfiles.js';
import { filtersForPage } from './smartFilters.js';
import { EIGHT_BIT, layerPixels, outOfMemory, preparePixels, readPixels } from './psdPixels.js';
import { writePsdFile } from './psdWrite.js';
import { creditXmp } from './credit.js';
import { layerMask16, scaleMask16 } from './mask16.js';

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

// ag-psd would otherwise write a custom warp that changes nothing.
function flatWarp({ width, height }) {
  const pixels = value => ({ units: 'Pixels', value });
  return { style: 'none', value: 0, perspective: 0, perspectiveOther: 0, rotate: 'horizontal', uOrder: 4, vOrder: 4,
    bounds: { top: pixels(0), left: pixels(0), bottom: pixels(height), right: pixels(width) } };
}

const quote = groups => groups.map(group => '“' + group.name + '”').join(', ');

// The groups each layer is saved in. A layer more opaque than its groups allow
// leaves those that limit it, together with the layers clipped to it. A group
// that others are clipped to, or that changes how its layers look, must stay
// whole, so its opacity moves to its layers.
function placeInGroups(layers, warnings) {
  const paths = splitGroups(layers).map(groupsOf);
  const covered = clippedGroups(layers);
  const bases = new Set(covered.map(([start, clip]) => paths[start][paths[clip].length].key));
  const matters = g => bases.has(g.key) || g.effects || drawnApart(g, layers.filter((_, i) => paths[i].some(({ key }) => key === g.key)));
  const opaque = new Map();
  const places = layers.map((layer, i) => {
    const groups = paths[i], [outer] = layer.nativeProperties?.groups ?? [];
    return { groups, clipping: !groups.length && !!outer?.clipping, same: layer.opacity === layer.nativeProperties?.opacity };
  });
  for (let start = 0, end; start < layers.length; start = end) {
    const base = layers[start].clipping ? [] : places[start].groups;
    for (end = start + 1; layers[end]?.clipping;) end++;
    let keep = Infinity;
    const gone = new Set();
    // Clipped to a whole group: a layer that comes out beside the first clipped one is still clipped to that group.
    const beside = covered.some(([, clip]) => clip === start + 1) ? places[start + 1].groups.length : Infinity;
    for (let i = start; i < end; i++) {
      const place = places[i], layer = layers[i], { groups } = place;
      // Clipped to the adjustment below it, which is the same as not clipped.
      const loose = onAdjustment(layers, i) && !covered.some(([, clip]) => clip > start && clip <= i);
      // As in the preview, a clipped layer does not count the groups it shares with its base.
      const cut = layer.clipping && !loose;
      place.shared = cut ? groups.filter(g => base.some(b => b.key === g.key)) : [];
      const shared = groupAlpha(place.shared);
      const own = shared > 0 ? Math.min(1, layer.opacity / 100 / shared) : layer.opacity / 100;
      const limit = count => shared > 0 ? groupAlpha(groups.slice(0, count)) / shared : 1;
      place.own = own;
      place.inherited = limit() === 1;
      if (place.same || !exceeds(own, limit())) continue;
      let count = groups.length;
      while (count && exceeds(own, limit(count))) count--;
      const left = groups.slice(count);
      const alone = count >= beside && !left.some(g => base.some(b => b.key === g.key));
      // The layers it is clipped to would leave with it, also groups of their own that change their look.
      const drags = !loose && !alone && places.slice(start, end).some(other => other.groups.slice(count).some(matters));
      if (left.some(matters) || drags) {
        for (const g of left) opaque.set(g.key, { ...g, opacity: 1, fillOpacity: 1 });
        warnings.add('Độ hiện của nhóm ' + quote(left) + ' được chuyển vào từng lớp bên trong khi lưu PSD vì lớp “' + layer.name + '” có độ hiện cao hơn mức của nhóm. Các lớp chồng nhau có thể khác ảnh xem trước.');
      } else {
        if (loose) {
          Object.assign(place, { left: true, clipping: !!groups[count].clipping, groups: groups.slice(0, count) });
          // The adjustment stays in its groups. Nothing after this layer may be clipped to it instead.
          for (let j = i; j < end && !covered.some(([, clip]) => clip === j); j++) places[j].loose = true;
        } else if (alone) gone.add(left[0].key);
        else keep = Math.min(keep, count);
        warnings.add('Lớp “' + layer.name + '” được đưa ra khỏi nhóm ' + quote(left) + ' trong PSD vì độ hiện cao hơn mức của nhóm.');
      }
    }
    for (const place of places.slice(start, end)) {
      const alone = place.groups.findIndex(g => gone.has(g.key)), count = alone < 0 ? keep : Math.min(keep, alone);
      if (place.groups.length <= count) continue;
      // Keep what is left of a clipped group on its base, and this layer with it.
      Object.assign(place, { left: true, clipping: !!place.groups[count].clipping, groups: place.groups.slice(0, count) });
    }
  }
  if (opaque.size) for (const place of places) {
    const move = g => opaque.get(g.key) ?? g;
    if (place.groups.some(g => opaque.has(g.key))) Object.assign(place, { moved: true, groups: place.groups.map(move), shared: place.shared.map(move) });
  }
  for (const place of places) {
    const { groups } = place, shared = groupAlpha(place.shared.filter(g => groups.some(b => b.key === g.key)));
    place.limit = shared > 0 ? groupAlpha(groups) / shared : 1;
  }
  return places;
}

// Photoshop fades a translucent group as one picture. The preview fades each
// layer on its own, except where another layer is clipped to the group.
function warnOverlaps(layers, places, width, height, warnings) {
  const together = clippedGroups(layers).filter(([start, end]) => layers[end].visible && layers[end].opacity &&
    layers.slice(start, end).every((layer, i) => layer.clipping ||
      (layer.type !== 'adjustment' && layer.blend === 'source-over' && !places[start + i].left &&
        groupsOf(layer).every(g => !g.blendMode || g.blendMode === 'normal' || g.blendMode === 'pass through'))));
  // The preview fades a group with styles as a whole, with the groups inside whose layers keep to themselves.
  const placed = layers.map((layer, i) => ({ ...layer, nativeProperties: { groups: places[i].groups } }));
  const without = new Set(groupsWithoutStyles(placed).map(g => g.key));
  const whole = new Set(places.flatMap(({ groups }) => groups.filter(g => g.frame && hasStyles(g.effects) && !without.has(g.key)).map(g => g.key)));
  const areas = layers.map((layer, i) => {
    const faded = places[i].groups.filter(g => groupAlpha([g]) < 1);
    return layer.visible && layer.opacity && (!layer.clipping || onAdjustment(layers, i)) && faded.length ? { i, faded, ...geometry(layer, width, height) } : null;
  }).filter(Boolean);
  areas.forEach((a, n) => {
    for (const b of areas.slice(n + 1)) {
      if (together.some(([start, end]) => a.i >= start && b.i < end)) continue;
      const group = a.faded.find(g => b.faded.some(other => other.key === g.key));
      const outer = places[a.i].groups, inside = group && outer.slice(0, outer.findIndex(g => g.key === group.key) + 1);
      const from = inside?.findIndex(g => whole.has(g.key)) ?? -1;
      if (from >= 0 && !inside.slice(from + 1).some(g => blendsThrough(g, placed.filter(layer => groupsOf(layer).some(({ key }) => key === g.key))))) continue;
      if (group && a.left < b.left + b.rw && b.left < a.left + a.rw && a.top < b.top + b.rh && b.top < a.top + a.rh) {
        warnings.add('Nhóm “' + group.name + '” có độ hiện dưới 100% và các lớp chồng nhau. Photoshop làm mờ cả nhóm cùng lúc nên kết quả có thể khác ảnh xem trước.');
      }
    }
  });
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
function metadata(entries, credit) {
  const data = byteArrayToBase64(new TextEncoder().encode(JSON.stringify(entries)));
  // The layers can take megabytes, and `readShot` only reads the start of the file.
  return '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' + creditXmp(credit) +
    '<rdf:Description rdf:about="" xmlns:lm="https://lenmau.app/ns/1.0/"><lm:layers>' +
    data + '</lm:layers></rdf:Description></rdf:RDF></x:xmpmeta>';
}

// Group masks are stored in the pixels of the opened document. Layers follow the
// document in percent, also when it was reduced, cropped or turned.
async function fitGroup({ frame, blendIf, ...group }, width, height, warnings, colorMode) {
  const { name, vectorMask } = group;
  const { source, ...mask } = group.mask ?? {};
  if (blendIf) {
    group.blendingRanges = writeBlendIf(blendIf, colorMode);
    warnings.add('Nhóm “' + name + '”: ảnh gộp chưa tính Blend If, PSD vẫn giữ các giá trị này.');
  }
  const raster = !!(source || mask.imageData), resized = frame && (frame.width !== width || frame.height !== height);
  if ((raster && !mask.disabled) || (vectorMask && !vectorMask.disable)) {
    if (!frame) warnings.add('Bản nháp cũ không ghi khổ của PSD gốc nên mặt nạ của nhóm “' + name + '” có thể bị lệch. Hãy mở lại PSD gốc nếu cần.');
  }
  if (raster) {
    if (!mask.imageData) {
      const image = await readImage(source);
      const canvas = createBlankCanvas(image.naturalWidth, image.naturalHeight);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      mask.imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      canvas.width = 0;
    }
    if (resized) Object.assign(mask, scaleMask16(mask, frame, width, height));
  }
  if (group.mask) {
    const scale = resized ? Math.sqrt(width / frame.width * height / frame.height) : 1;
    for (const key of ['userMaskFeather', 'vectorMaskFeather']) if (mask[key]) mask[key] *= scale;
    group.mask = mask;
  }
  if (resized) {
    const { x, y } = group.referencePoint ?? { x: 0, y: 0 };
    group.effects = scaleEffects(group.effects, width / frame.width);
    group.referencePoint = { x: x * width / frame.width, y: y * height / frame.height };
  }
  if (vectorMask && resized) {
    const path = placedVectorMask({ vectorMask: { ...vectorMask, notLink: true }, vectorFrame: frame }, width, height);
    group.vectorMask = { ...path, notLink: vectorMask.notLink };
  }
  return group;
}

// Rebuild nested group runs in stacking order, even when the user moved
// individual layers in the editor's flat list.
function groupChildren(children, paths) {
  const roots = [], stack = [];
  for (const child of children) {
    const groups = paths.get(child) ?? [];
    let parent = roots;
    for (const [depth, { key, ...properties }] of groups.entries()) {
      if (stack[depth]?.key !== key) {
        stack.length = depth;
        const group = { ...properties, children: [] };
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

/**
 * How many pixels must fit in memory together to open this file again: the pictures and masks, in the order they are
 * read, also masks kept from an opened file. A CMYK picture is read into five channels before its four.
 */
export function memoryToOpen(children, paths, composite, cmyk) {
  let kept = 0, most = 0;
  const read = (image, inks) => {
    const size = image ? image.width * image.height : 0;
    most = Math.max(most, kept + size * (inks ? 2.25 : 1));
    kept += size;
  };
  children.forEach((child, i) => {
    read(child.imageData, cmyk);
    read(child.mask?.imageData);
    const next = paths.get(children[i + 1]) ?? [];
    for (const { key, mask } of paths.get(child) ?? []) if (!next.some(group => group.key === key)) read(mask?.imageData);
  });
  read(composite, cmyk);
  return most;
}

export async function exportPsd({ base, composite, layers = [], overlay, overlayIndex = layers.length,
  colorInfo, bits = colorInfo?.bits ?? (layers.some(l => l.highDepth) ? 16 : 8), profile = 'original', printProfile, intent, credit, returnPixels = false, pixelsOnly = false }) {
  const cmyk = profile === 'cmyk' || (profile === 'original' && colorInfo?.cmyk);
  const space = cmyk ? 'srgb' : profile === 'original' ? colorInfo?.space ?? 'srgb' : profile;
  const icc = cmyk ? (profile === 'original' ? colorInfo.printProfile : printProfile) : profile === 'original' && colorInfo?.icc ? colorInfo.icc : space instanceof Uint8Array ? space : iccProfile(space);
  const { width, height } = composite, colorMode = cmyk ? 4 : 3;
  const warnings = new Set(), merging = new Set(); // about the file, and about its merged picture
  const children = [{ name: 'Ảnh nền', id: 1, canvas: base }];
  const entries = [null];
  const linkedFiles = [];
  const shared = new Map();
  const paths = new Map(), fitted = new Map();
  const buffers = [];
  let pixels = width * height * (overlay ? 3 : 2);
  function allocate(w, h) {
    pixels += w * h;
    if (!(w > 0 && h > 0 && w <= 30000 && h <= 30000 && pixels <= 64_000_000)) {
      throw new Error('PSD có quá nhiều điểm ảnh. Hãy giảm kích thước hoặc số lớp rồi thử lại.');
    }
    const canvas = createBlankCanvas(w, h);
    buffers.push(canvas);
    return canvas;
  }

  try {
    const sizes = await prepareLayers(layers);
    layers = layers.map((layer, i) => filtersForPage(layer, width, height, sizes[i]));
    const places = placeInGroups(layers, warnings);
    warnOverlaps(layers, places, width, height, merging);
    for (const [i, layer] of layers.entries()) {
      const g = geometry(layer, width, height);
      const { left, top, rw, rh } = g;
      if (layer.type !== 'adjustment' && (pixels + rw * rh > 64_000_000 || rw > 30000 || rh > 30000)) {
        throw new Error('PSD có quá nhiều điểm ảnh. Hãy giảm số lớp hoặc cỡ ảnh.');
      }
      const precise = layer.highDepth && (bits === 16 || space !== 'srgb') && rw * rh <= 32000000
        ? layerPixels(layer, g) : null;
      if (bits === 16 && layer.highDepth && !precise) merging.add('Một lớp có biến đổi hoặc bộ lọc cần dựng bằng bản xem trước 8 bit.');
      const canvas = layer.type === 'adjustment' || precise ? undefined : allocate(rw, rh);
      if (precise) {
        pixels += rw * rh;
        await new Promise(resolve => setTimeout(resolve)); // developing took a while: let the page react
      }
      const local = {
        ...layer, filterPage: undefined, effects: undefined, fill: undefined, visible: true, opacity: 100, blend: 'source-over', mask: null, vectorMask: undefined, clipping: false, nativeProperties: undefined, blendIf: undefined,
        x: (g.x - left) * 100 / rw, y: (g.y - top) * 100 / rh,
        width: g.w * 100 / rw, height: g.h * 100 / rh, fontSize: layer.fontSize * width / rw,
      };
      const ctx = canvas?.getContext('2d');
      if (ctx) renderLayers(ctx, [local]);
      const child = {
        id: i + 2, name: layer.type === 'text' && layer.text ? layer.text : layer.name,
        effects: scaleEffects(layer.effects, layer.effectWidth ? width / layer.effectWidth : 1),
        ...(layer.effectOffset && { referencePoint: patternAnchor(layer, width, height) }),
        vectorMask: placedVectorMask(layer, width, height),
        clipping: layer.clipping, ...(layer.fill !== undefined && { fillOpacity: layer.fill / 100 }),
        canvas, imageData: precise ?? undefined, left, top, opacity: layer.opacity / 100, hidden: !layer.visible,
        blendMode: blendModes[layer.blend] ?? layer.blend, protected: { all: !!layer.locked },
      };
      if (layer.blendIf) {
        Object.assign(child, { blendIf: layer.blendIf, blendingRanges: writeBlendIf(layer.blendIf, colorMode) });
        if (losesChannels(layer.blendIf, colorMode)) warnings.add('Lớp “' + layer.name + '”: Blend If theo từng kênh màu không dùng được khi đổi hệ màu nên chỉ giữ phần theo độ sáng.');
      }
      const props = layer.nativeProperties;
      if (props) {
        const original = props.original;
        if (layer.blend === props.blend) child.blendMode = original.blendMode;
        if (layer.locked === props.locked) child.protected = original.protected;
        const { groups, own, limit, inherited, same, left, moved, clipping, loose } = places[i];
        if (loose) child.clipping = false;
        if (layer.visible === props.visible && !left) child.hidden = original.hidden;
        if (clipping) child.clipping = true;
        // Older drafts have Fill in the opacity, as on the screen. With styles, or a Fill of its own, that is no longer the same.
        const folded = layer.type !== 'adjustment' && (original.fillOpacity ?? 1) < 1 && original.fill === undefined && (layer.fill !== undefined || hasStyles(layer.effects));
        if (same && !folded && (left ? inherited : !moved && groups.length === props.groups.length)) {
          child.opacity = original.opacity;
          child.fillOpacity = original.fillOpacity;
        } else if (limit > 0) child.opacity = Math.min(1, own / limit);
        if (layer.fill !== undefined) child.fillOpacity = layer.fill === original.fill ? original.fillOpacity : layer.fill / 100;
        for (const g of groups) if (!fitted.has(g.key)) fitted.set(g.key, await fitGroup(g, width, height, pixelsOnly ? merging : warnings, colorMode));
        paths.set(child, groups.map(g => fitted.get(g.key)));
      }
      const saved = { ...layer, mask: { ...layer.mask } };
      for (const key of ['source', 'embeddedPsd', 'smartFile', 'nativeText', 'nativeTypeOrigin',
        'nativeSmart', 'nativeVector', 'nativeProperties', 'vectorMask', 'effects', 'effectOffset', 'smartFilters', 'filterMask',
        'filterMaskUnreadable', 'adjustment', 'highDepth', 'nativeInks', 'nativeMask', 'blendIf', 'comps']) delete saved[key];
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
          } else if (layer.missingSource && original) {
            // Keep pointing at the absent file instead of embedding its preview as the original.
            // Without a record of that file, its id is all there is to keep.
            const { id } = layer.nativeSmart.placed;
            const keep = !original.id && layer.smartId === id && /^[\da-f]{8}-([\da-f]{4}-){3}[\da-f]{12}$/.test(id);
            file = { ...original, id: keep ? id : guid() };
          } else if (layer.highDepth) {
            const src = layer.highDepth;
            const profile = src.colorSpace instanceof Uint8Array ? src.colorSpace : iccProfile(src.colorSpace);
            const data = await writePsdFile({ width: src.width, height: src.height, bitsPerChannel: 16,
              imageData: src, children: [{ name: layer.name, imageData: src }], imageResources: { iccProfile: profile } });
            file = { id: guid(), name: layer.name + '.psd', data };
          } else {
            file = await embedded(layer.source, layer.name);
          }
          if (!layer.missingSource || original?.id) linkedFiles.push(file);
          if (layer.smartId) shared.set(layer.smartId, file);
        }
        if (layer.placeholder) {
          ctx?.clearRect(0, 0, rw, rh);
          warnings.add('Lớp “' + layer.name + '” chưa có ảnh nên được lưu trống. Ảnh gộp có thể còn ô gạch chéo ở vị trí này.');
        } else if (layer.missingSource) {
          warnings.add('Lớp “' + layer.name + '” vẫn thiếu tệp nguồn. PSD chỉ giữ ảnh xem trước và liên kết gốc.');
        }
        const placement = smartTransform(layer, g, sizes[i]);
        cropped = placement.cropped;
        child.placedLayer = exportPlacement(layer, width, height, {
          id: file.id, placed: guid(), type: 'raster', transform: placement.transform,
          ...sizes[i], resolution: { value: 72, units: 'Density' }, warp: flatWarp(sizes[i]),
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
      else if (mask?.hidesAll && mask.hidesAll === mask.source && mask.shape === 'none' && !mask.invert && !mask.feather && !mask.strokes.length) {
        child.mask = { top: 0, left: 0, defaultColor: 0, disabled: !!mask.disabled, imageData: new ImageData(new Uint8ClampedArray([0, 0, 0, 255]), 1, 1) };
      }
      else if (cropped || mask?.source || mask?.strokes?.length || mask?.feather || mask?.invert || (mask && mask.shape !== 'none')) {
        const place = { top, left, defaultColor: 0, disabled: !!mask.disabled };
        if (bits === 16) {
          pixels += rw * rh;
          if (pixels > 64_000_000) throw new Error('PSD có quá nhiều điểm ảnh. Hãy giảm kích thước hoặc số lớp rồi thử lại.');
          child.mask = { ...place, imageData: layerMask16(layer, g) };
        } else {
          const surface = allocate(rw, rh);
          const m = surface.getContext('2d');
          m.fillStyle = '#000';
          m.fillRect(0, 0, rw, rh);
          renderLayers(m, [{ ...local, nativeVector: null, type: 'rect', color: '#ffffff', mask: { ...mask, disabled: false } }]);
          child.mask = { ...place, imageData: readPixels(surface) };
        }
      }
      const { feather, density = 1 } = child.vectorMask ?? {};
      if (feather || density < 1) {
        child.mask = { left: 0, top: 0, right: 0, bottom: 0, defaultColor: 255, ...child.mask, vectorMaskFeather: feather, vectorMaskDensity: density };
      }
      children.push(child);
      entries.push(layer.type === 'adjustment' || raster ? null : { id: child.id, layer: saved, transform: child.placedLayer?.transform });
    }
    if (overlay) {
      children.splice(overlayIndex + 1, 0, { name: 'Khung, logo và chữ lặp', canvas: overlay, id: layers.length + 2 });
      entries.push(null);
      warnings.add('Khung, logo và chữ lặp được gộp thành một lớp ảnh.');
    }
    const imageData = preparePixels(children, composite, colorInfo, bits, space, merging, paths);
    if (pixelsOnly) return { ...imageData, colorSpace: space, warnings: [...merging].map(text => text.replace(EIGHT_BIT, 'Bản sao dùng dữ liệu 8 bit.')
      .replace(', PSD vẫn giữ các giá trị này', '')) };
    for (const text of merging) warnings.add(text);
    if (cmyk) {
      const { writeInks } = await import('./psdInks.js');
      await writeInks(children, imageData, layers, colorInfo, icc, intent, warnings);
    }
    // Pixels made for this file can be given away, those of the open document and of the result cannot.
    const kept = new Set([colorInfo?.base, ...layers.map(l => l.highDepth), returnPixels && imageData].map(image => image?.data?.buffer));
    const owned = new Set([imageData, ...children.map(child => child.imageData)].map(image => image?.data.buffer).filter(buffer => buffer && !kept.has(buffer)));
    const layerComps = writeComps(layers, children, child => layers[child.id - 2], paths, width, height);
    const patterns = patternsOf([...children, ...fitted.values()].flatMap(node => [node, ...(node.comps?.settings ?? [])]).map(({ effects }) => effects));
    const bytes = await writePsdFile({
      width, height, imageData, colorMode, bitsPerChannel: bits, children: groupChildren(children, paths),
      ...(patterns.length && { patterns }),
      linkedFiles: linkedFiles.length ? linkedFiles : undefined,
      imageResources: { xmpMetadata: metadata(entries, credit), ...(icc && { iccProfile: icc }), ...(layerComps && { layerComps }) },
    }, { noBackground: true, trimImageData: bits === 8 && !cmyk }, [...owned]);
    if (bytes.length > 320 * 1024 * 1024) warnings.add('PSD vượt giới hạn mở lại 320 MiB của Lên Màu. Hãy lưu thêm bản nhỏ hơn.');
    const decoded = memoryToOpen(children, paths, imageData, cmyk) * bits / 2;
    if (decoded > 512 * 1024 * 1024) warnings.add('PSD cần nhiều bộ nhớ hơn mức Lên Màu mở lại được. Hãy lưu thêm bản nhỏ hơn.');
    return { blob: new Blob([bytes], { type: MIME }), warnings: [...warnings],
      highDepth: returnPixels && bits === 16 ? { ...imageData, colorSpace: space } : undefined };
  } catch (error) {
    if (outOfMemory(error)) throw new Error('Không đủ bộ nhớ để xuất ảnh này. Hãy giảm kích thước hoặc số lớp rồi thử lại.', { cause: error });
    throw error;
  } finally {
    for (const canvas of buffers) canvas.width = 0;
  }
}
