// Samples every tenth of the projected half-span, from sternum to shoulder.
// Keep the broad medial head, narrower shaft and flatter outer end distinct.
const left = {
  ridge: [-.009, -.010, -.008, -.012, -.021, -.033, -.045, -.052, -.055, -.051, -.044],
  weight: [0, .58, .47, .71, .93, .97, .82, .55, .38, .16, 0],
  thickness: [1, 1.13, .89, .78, .75, .81, .93, 1.09, 1.24, 1.27, 1.27]
}
const right = {
  ridge: [-.007, -.008, -.006, -.009, -.016, -.028, -.042, -.054, -.060, -.058, -.053],
  weight: [0, .52, .42, .63, .84, .96, .92, .65, .36, .11, 0],
  thickness: [1, 1.16, .93, .84, .76, .77, .84, 1.03, 1.16, 1.29, 1.29]
}

// Cubic Hermite with zero endpoint slopes to fade into unaffected skin.
function curve(values, i, u) {
  const a = values[i], b = values[i + 1]
  const m = i === 0 ? 0 : (b - values[i - 1]) * .5
  const n = i === 9 ? 0 : (values[i + 2] - a) * .5
  return a + u * (m + u * (3 * (b - a) - 2 * m - n + u * (2 * (a - b) + m + n)))
}

export function profile(t, side) {
  const shape = side < 0 ? left : right
  const p = Math.max(0, Math.min(1, t)) * 10
  const i = Math.min(9, Math.floor(p)), u = p - i
  return {
    ridge: curve(shape.ridge, i, u),
    weight: p === 10 ? 0 : curve(shape.weight, i, u),
    thickness: curve(shape.thickness, i, u)
  }
}
