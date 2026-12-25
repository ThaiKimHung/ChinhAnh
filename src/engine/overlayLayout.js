// Where the letters come from that a font lacks, such as most Vietnamese ones in the handwriting font.
const FALLBACK = { cursive: 'serif', Georgia: 'serif', 'Courier New': 'monospace' };

/** The canvas font of a text layer. A caption, which becomes one in a PSD, uses it too: otherwise its lines would break elsewhere there. */
export const textFont = ({ italic, bold, fontFamily }, size) =>
  `${italic ? 'italic ' : ''}${bold ? 700 : 400} ${size}px ${fontFamily}, ${FALLBACK[fontFamily] ?? 'sans-serif'}`;

/** A caption's font is stored as a list; the app's own copy of Inter goes by another name. */
export const captionFamily = ({ fontFamily }) =>
  (!fontFamily || fontFamily.startsWith('Inter') ? 'Inter Variable' : fontFamily.split(',')[0].replaceAll("'", ''));

export function fitOverlay(canvasWidth, canvasHeight, width, height, centerX, centerY) {
  const margin = Math.min(canvasWidth, canvasHeight) * 0.025;
  const scale = Math.min(1, (canvasWidth - margin * 2) / width, (canvasHeight - margin * 2) / height);
  const fittedWidth = width * scale;
  const fittedHeight = height * scale;
  return {
    x: Math.max(margin, Math.min(canvasWidth - margin - fittedWidth, canvasWidth * centerX / 100 - fittedWidth / 2)),
    y: Math.max(margin, Math.min(canvasHeight - margin - fittedHeight, canvasHeight * centerY / 100 - fittedHeight / 2)),
    width: fittedWidth,
    height: fittedHeight,
    scale,
  };
}

/**
 * Splits a caption into balanced lines when it is wider than `maxWidth`
 * (at most `maxLines`; whatever still does not fit is scaled by fitOverlay).
 * `measure(text)` returns the rendered width.
 */
export function wrapCaption(text, measure, maxWidth, maxLines = 3) {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (!clean || measure(clean) <= maxWidth) return [clean];
  const words = clean.split(' ');
  if (words.length === 1) return [clean];
  const total = measure(clean);
  const longestWord = Math.max(...words.map(measure));
  const pack = (limit) => {
    const lines = [];
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (line && measure(next) > limit) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) lines.push(line);
    return lines;
  };
  for (let n = 2; n <= maxLines; n++) {
    const lines = pack(Math.max(longestWord, (total / n) * 1.08));
    if (lines.length <= n && lines.every((l) => measure(l) <= maxWidth)) return lines;
  }
  // Too long even for maxLines lines: keep maxLines (extra words join the last
  // line) and let the renderer scale the block down.
  const lines = pack(Math.max(longestWord, (total / maxLines) * 1.08));
  return lines.length <= maxLines ? lines : [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join(' ')];
}

/**
 * The photo window of the rounded frame: the inner rectangle left by a border
 * of `borderWidth` on every side, and the radius of its corners. The radius is a
 * share of the shorter side, not of the border, so the corners stay round on a
 * wide border too; it is clamped to fit inside the window.
 */
export function roundedFrameGeometry(width, height, borderWidth) {
  const x = Math.max(0, borderWidth);
  const y = x;
  const innerWidth = Math.max(0, width - x * 2);
  const innerHeight = Math.max(0, height - y * 2);
  const radius = Math.min(Math.min(width, height) * 0.05, innerWidth / 2, innerHeight / 2);
  return { x, y, width: innerWidth, height: innerHeight, radius };
}
