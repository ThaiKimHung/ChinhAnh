/** Local basis measured in interocular distances, including rotated/mirrored portraits. */
export function portraitAxes(face, width, height) {
  const { leftEye, rightEye, mouth } = face;
  if (!leftEye || !rightEye || !mouth) return null;
  const x = (leftEye.x - rightEye.x) * width;
  const y = (leftEye.y - rightEye.y) * height;
  const length = Math.hypot(x, y);
  const sign = Math.sign(x * (mouth.y - rightEye.y) * height - y * (mouth.x - rightEye.x) * width);
  if (!sign || !(length >= 2)) return null;
  return { x, y, downX: -sign * y, downY: sign * x, length };
}

/** The face's top-left corner and two portrait axes, in image pixels. */
export function facePixelFrame(face, width, height) {
  const [corner, right, down] = face.frame ?? [];
  if (!corner || !right || !down) return null;
  const x = corner.x * width, y = corner.y * height;
  const ax = right.x * width - x, ay = right.y * height - y;
  const bx = down.x * width - x, by = down.y * height - y;
  const determinant = ax * by - ay * bx;
  return Number.isFinite(determinant) && Math.abs(determinant) > 1e-6
    ? { x, y, ax, ay, bx, by, determinant }
    : null;
}

/** Squared distance in the face's portrait axes, with longer reach toward its neck. */
export function faceReach(face, width, height) {
  const frame = facePixelFrame(face, width, height);
  if (frame) {
    const { x, y, ax, ay, bx, by, determinant } = frame;
    const cx = x + (ax + bx) / 2, cy = y + (ay + by) / 2;
    const ux = by / (determinant * 1.1), uy = -bx / (determinant * 1.1);
    const vx = -ay / determinant, vy = ax / determinant;
    return (px, py) => {
      const dx = px - cx, dy = py - cy;
      const lateral = dx * ux + dy * uy;
      const vertical = dx * vx + dy * vy;
      const reach = vertical * (vertical < 0 ? 1 / 0.9 : 1 / 3);
      return lateral * lateral + reach * reach;
    };
  }

  const cx = (face.x + face.w / 2) * width, cy = (face.y + face.h / 2) * height;
  const across = 1 / (face.w * width * 1.1);
  const above = 1 / (face.h * height * 0.9), below = 1 / (face.h * height * 3);
  return (px, py) => {
    const dx = (px - cx) * across;
    const dy = (py - cy) * (py < cy ? above : below);
    return dx * dx + dy * dy;
  };
}

export function faceLayout(faces) {
  return (faces ?? []).map(({ x, y, w, h, frame }) => [x, y, w, h, frame?.map((point) => [point.x, point.y])]);
}
