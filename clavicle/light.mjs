// Smooth, compact lobes keep the gradient flat at the edge of each shadow.
function lobe(x) {
  const k = 1 - x * x
  return k > 0 ? k * k * k : 0
}

// z is signed distance from the crest in shoulder widths, positive down.
// Shape and skin masks are applied separately by the compositing pass.
export function lighting(z, t, side, soft, light, dark) {
  const blur = 0.68 + soft * 0.006
  const medial = lobe((t - 0.19) / 0.29)
  const shaft = lobe((t - 0.48 - side * 0.035) / 0.48)
  const tip = lobe((t - 0.79) / 0.27)

  // The hollow broadens toward the neck, then closes over the shoulder.
  const depth = 0.027 + 0.022 * shaft + 0.008 * medial
  const d = z + depth
  const hollow = lobe(d / ((d < 0 ? 0.098 : 0.044) * blur + 0.022 * shaft))
  const shade = hollow * (0.065 + 0.36 * shaft + 0.19 * medial + 0.08 * tip)

  // Soft reflected light rolls farther down the chest than toward the neck.
  const u = z + 0.003 * shaft - 0.004 * medial
  const crest = lobe(u / (blur * ((u < 0 ? 0.026 : 0.046) + 0.011 * medial)))
  const shine = crest * (0.105 + 0.21 * medial + 0.127 * shaft + 0.075 * tip)
  const underside = lobe((z - 0.041 + 0.013 * tip) / (0.058 * blur))
  const bounce = underside * (0.088 * medial + 0.033 * shaft + 0.059 * tip)

  return light * shine * (1 - 0.09 * side) - dark * (shade + bounce)
}
