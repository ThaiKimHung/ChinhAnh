import { createLayer } from './layers.js';
import { createBlankCanvas } from './canvasUtils.js';
import { wrapCaption } from './overlayLayout.js';

const fonts = new Map([
  ['monospace', 'CourierNewPSMT'],
  ['Times New Roman', 'TimesNewRomanPSMT'],
  ['Inter Variable', 'Inter-Regular'],
  ['cursive', 'Apple-Chancery'], // what Chrome shows for it on macOS
]);

function previewFont(name) {
  if (/^Times(?!Ten)/i.test(name)) return 'Times New Roman';
  if (/^Courier/i.test(name)) return 'monospace';
  if (/^Inter(?![a-z])/.test(name)) return 'Inter Variable';
  // The original PostScript name remains in nativeText even if no local font matches.
  return name.replace(/-(Regular|Bold|Italic|Medium|Light|BoldItalic|Roman|Oblique)$/i, '')
    .replace(/[^\p{L}\p{N} -]/gu, '').trim() || 'Inter Variable';
}

// document.fonts.check() says yes to fonts nobody has, so compare text widths
// with two generic fonts. An installed font differs from at least one.
export function fontAvailable(family) {
  const ctx = createBlankCanvas(1, 1).getContext('2d');
  const width = font => {
    ctx.font = '72px ' + font;
    return ctx.measureText('mmmwwwlliiQ@0').width;
  };
  return ['monospace', 'serif'].some(generic => width('"' + family + '", ' + generic) !== width(generic));
}

// CSS wants the family, PSD stores the PostScript name: "Arial-BoldMT", "HelveticaNeue-Light".
function findFamily(name, available) {
  const preview = previewFont(name);
  if (fonts.has(preview)) return preview;
  const family = previewFont(name.split('-')[0].replace(/(PS)?MT$/, ''));
  const spaced = family.replace(/[a-z](?=[A-Z])|[A-Z](?=[A-Z][a-z])/g, '$& ');
  return [preview, family, spaced].find(available);
}

function previewColor(value) {
  if (!value) return '#202124';
  const rgb = [value.r, value.g, value.b];
  if (!rgb.every(Number.isFinite)) return '#202124';
  return '#' + rgb.map(c => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');
}

function color(hex) {
  const n = parseInt(hex.slice(1), 16);
  return { r: n >> 16, g: (n >> 8) & 255, b: n & 255 };
}

const matrix = text => text.transform?.length === 6 && text.transform.every(Number.isFinite)
  ? text.transform : [1, 0, 0, 1, 0, 0];

/** Preserve TySh separately from the small set of controls exposed by the editor. */
export function importType(node, width, height, controls = null, available = () => true) {
  const t = node.text;
  if (typeof t?.text !== 'string') return null;
  const [a, b, c, d, tx, ty] = matrix(t);
  const style = { ...t.style, ...t.styleRuns?.[0]?.style };
  const fontSize = Math.max(1, (style.fontSize || 12) * (Math.hypot(c, d) || 1));
  const family = style.font?.name || 'Inter-Regular';
  const runs = t.styleRuns?.length ? t.styleRuns : [{}];
  const missingFonts = [...new Set(runs.map(run => run.style?.font?.name ?? t.style?.font?.name))]
    .filter(name => name && !findFamily(name, available));
  const align = t.paragraphStyleRuns?.[0]?.style?.justification ?? t.paragraphStyle?.justification;
  const w = node.canvas?.width || (node.right - node.left) || fontSize * Math.max(1, t.text.length * 0.6);
  const h = node.canvas?.height || (node.bottom - node.top) || fontSize * 1.3;
  const layer = controls ?? createLayer('text', {
    name: node.name || t.text, text: t.text, fontSize: fontSize * 100 / width,
    fontFamily: findFamily(family, available) ?? previewFont(family), color: previewColor(style.fillColor),
    bold: !!style.fauxBold || /bold/i.test(family),
    italic: !!style.fauxItalic || /italic|oblique/i.test(family),
    align: ['left', 'center', 'right'].includes(align) ? align : 'left',
    x: ((node.left ?? tx) + w / 2) * 100 / width, y: ((node.top ?? (ty - fontSize)) + h / 2) * 100 / height,
    width: w * 100 / width, height: h * 100 / height,
    rotation: Math.atan2(b, a) * 180 / Math.PI,
  });
  const { x, y, rotation, text, fontFamily, bold, italic } = layer;
  return {
    ...layer, nativeText: t, ...(missingFonts.length && { missingFonts }),
    nativeTypeOrigin: { x, y, rotation, text, fontFamily, bold, italic,
      width: layer.width, height: layer.height, color: layer.color, fontSize: layer.fontSize,
      align: layer.align, docWidth: width, docHeight: height },
  };
}

// Compose the user's frame change with the native matrix. Do not decompose and
// rebuild the native transform, which would lose skew and reflection.
function transformed(layer, origin, width, height) {
  const [a, b, c, d, tx, ty] = matrix(layer.nativeText);
  const r = origin.rotation * Math.PI / 180, s = layer.rotation * Math.PI / 180;
  const sx = width * layer.width / (origin.width * origin.docWidth);
  const sy = height * layer.height / (origin.height * origin.docHeight);
  function delta(x, y) {
    const u = sx * (x * Math.cos(r) + y * Math.sin(r));
    const v = sy * (y * Math.cos(r) - x * Math.sin(r));
    return [u * Math.cos(s) - v * Math.sin(s), u * Math.sin(s) + v * Math.cos(s)];
  }
  const [x, y] = delta(tx - origin.x * origin.docWidth / 100, ty - origin.y * origin.docHeight / 100);
  return [...delta(a, b), ...delta(c, d), x + layer.x * width / 100, y + layer.y * height / 100];
}

// Text engine run lengths count UTF-16 code units. Retain both unchanged ends
// and give inserted text the formatting at the edit position.
function resizeRuns(runs, before, after) {
  if (before === after) return runs;
  let start = 0, suffix = 0;
  const min = Math.min(before.length, after.length);
  while (start < min && before[start] === after[start]) start++;
  while (suffix < min - start && before.at(-suffix - 1) === after.at(-suffix - 1)) suffix++;
  const cursor = Math.min(start, Math.max(0, before.length - 1));
  let offset = 0;
  return runs.flatMap(run => {
    const end = offset + run.length;
    const left = Math.max(0, Math.min(start, end) - offset);
    const right = Math.max(0, end - Math.max(offset, before.length - suffix));
    const inserted = cursor >= offset && cursor < end ? after.length - start - suffix : 0;
    const length = left + inserted + right;
    offset = end;
    return length ? [{ ...run, length }] : [];
  });
}

function updateNative(layer, width, height) {
  const old = layer.nativeTypeOrigin;
  const t = layer.nativeText;
  const next = { ...t };
  if (width !== old.docWidth || height !== old.docHeight ||
      ['x', 'y', 'width', 'height', 'rotation'].some(key => old[key] !== layer[key])) {
    next.transform = transformed(layer, old, width, height);
  }
  if (old.text !== layer.text) next.text = layer.text;
  const patch = {};
  if (old.fontFamily !== layer.fontFamily) patch.font = { name: fonts.get(layer.fontFamily) || layer.fontFamily };
  if (old.color !== layer.color) patch.fillColor = color(layer.color);
  if (old.bold !== layer.bold) patch.fauxBold = layer.bold;
  if (old.italic !== layer.italic) patch.fauxItalic = layer.italic;
  const ratio = layer.fontSize / old.fontSize;
  if (ratio !== 1 || Object.keys(patch).length) {
    const apply = style => ({
      ...style, ...patch,
      ...(ratio !== 1 && style?.fontSize && { fontSize: style.fontSize * ratio }),
      ...(ratio !== 1 && style?.leading && { leading: style.leading * ratio }),
    });
    next.style = apply(t.style);
    if (t.styleRuns) next.styleRuns = t.styleRuns.map(run => ({ ...run, style: apply(run.style) }));
  }
  if (old.align !== layer.align) {
    next.paragraphStyle = { ...t.paragraphStyle, justification: layer.align };
    if (t.paragraphStyleRuns) next.paragraphStyleRuns = t.paragraphStyleRuns.map(run => ({
      ...run, style: { ...run.style, justification: layer.align },
    }));
  }
  for (const key of ['styleRuns', 'paragraphStyleRuns']) {
    if (next[key]) next[key] = resizeRuns(next[key], t.text, next.text);
  }
  return next;
}

export function exportType(layer, width, height, ctx) {
  if (layer.nativeText && layer.nativeTypeOrigin) return updateNative(layer, width, height);
  const w = layer.width * width / 100, h = layer.height * height / 100;
  const radians = layer.rotation * Math.PI / 180;
  const c = Math.cos(radians), s = Math.sin(radians);
  const size = layer.fontSize * width / 100;
  ctx.font = (layer.italic ? 'italic ' : '') + (layer.bold ? '700 ' : '400 ') + size + 'px ' + layer.fontFamily + ', sans-serif';
  const measure = text => ctx.measureText(text).width;
  const lines = layer.text.split('\n').flatMap(line => wrapCaption(line, measure, w));
  const fontSize = size * Math.min(1, h / (lines.length * size * 1.3), w / Math.max(...lines.map(measure)));
  const u = layer.align === 'left' ? -w / 2 : layer.align === 'right' ? w / 2 : 0;
  const v = (0.35 - (lines.length - 1) * 0.65) * fontSize;
  return {
    text: lines.join('\n'), shapeType: 'point',
    transform: [c, s, -s, c, layer.x * width / 100 + c * u - s * v, layer.y * height / 100 + s * u + c * v],
    paragraphStyle: { justification: layer.align },
    style: {
      font: { name: fonts.get(layer.fontFamily) || layer.fontFamily }, fontSize,
      fauxBold: !!layer.bold, fauxItalic: !!layer.italic, autoLeading: false, leading: fontSize * 1.3,
      fillColor: color(layer.color),
    },
  };
}
