// Two runners on a track, seen from above in the evening sun. Every race is a recorded run of a real test.

let M = 52 // pixels in a metre
export const setScale = pixels => (M = pixels)
const SUN = [0.85, 1.05] // how far a shadow falls for every metre of height

/** The joints of a runner in metres: x to the front, y to the right, z up. `p` is the phase of the step. */
function pose(p, effort) {
  const lean = 0.06 + 0.14 * effort
  const hip = 0.93 + 0.035 * Math.cos(2 * p) * effort
  const twist = 0.13 * Math.sin(p) * effort
  const chest = [Math.sin(lean) * 0.5, 0, hip + 0.5]
  const joints = { head: [chest[0] + 0.1, 0, hip + 0.76], chest, hip: [0, 0, hip], limbs: [] }
  for (const side of [-1, 1]) {
    const q = side < 0 ? p : p + Math.PI
    const thigh = 0.12 * effort + 0.82 * Math.sin(q) * effort
    const bend = 0.12 + (0.2 + 1.5 * Math.pow(0.5 + 0.5 * Math.cos(q + 0.55), 1.6)) * effort
    const h = [-twist * side * 0.5, side * 0.1, hip]
    const knee = [h[0] + 0.44 * Math.sin(thigh), side * 0.1, hip - 0.44 * Math.cos(thigh)]
    const foot = [knee[0] + 0.45 * Math.sin(thigh - bend), side * 0.085, knee[2] - 0.45 * Math.cos(thigh - bend)]
    const toe = [foot[0] + 0.17 * Math.cos(thigh - bend + 0.35), side * 0.09, foot[2] + 0.17 * Math.sin(thigh - bend - 0.1)]
    joints.limbs.push([h, knee, 0.17, 'short'], [knee, foot, 0.11, 'skin'], [foot, toe, 0.1, 'shoe'])
    // the arms swing against the legs
    const arm = -0.75 * Math.sin(q) * effort - 0.1
    const s = [chest[0] + twist * side * 1.2, side * 0.21, chest[2] - 0.03]
    const elbow = [s[0] + 0.3 * Math.sin(arm), side * 0.27, s[2] - 0.3 * Math.cos(arm)]
    const fold = arm + 0.25 + 1.45 * effort
    const hand = [elbow[0] + 0.27 * Math.sin(fold), side * (0.27 - 0.09 * effort), elbow[2] - 0.27 * Math.cos(fold)]
    joints.limbs.push([s, elbow, 0.1, 'shirt'], [elbow, hand, 0.08, 'skin'])
    joints[side < 0 ? 'left' : 'right'] = s
    joints[side < 0 ? 'hipLeft' : 'hipRight'] = h
  }
  return joints
}

function limb(c, a, b, width) {
  c.lineWidth = width * M
  c.beginPath()
  c.moveTo(a[0] * M, a[1] * M)
  c.lineTo(b[0] * M + 0.01, b[1] * M)
  c.stroke()
}

/** The shadow is the same body, projected along the light onto the ground. */
export function drawShadow(c, x, y, p, effort) {
  const j = pose(p, effort)
  const down = ([a, b, z]) => [a + z * SUN[0], b + z * SUN[1]]
  c.save()
  c.translate(x, y)
  c.lineCap = c.lineJoin = 'round'
  for (const [a, b, w] of j.limbs) limb(c, down(a), down(b), w)
  limb(c, down(j.left), down(j.right), 0.14)
  limb(c, down(j.chest), down(j.hip), 0.3)
  limb(c, down(j.chest), down(j.head), 0.12)
  limb(c, down(j.head), down(j.head), 0.24)
  c.restore()
}

export function drawBody(c, x, y, p, effort, colors) {
  const j = pose(p, effort)
  c.save()
  c.translate(x, y)
  c.lineCap = c.lineJoin = 'round'
  // from the ground up
  for (const [a, b, w, part] of j.limbs.toSorted((m, n) => m[0][2] + m[1][2] - n[0][2] - n[1][2])) {
    c.strokeStyle = colors[part]
    limb(c, a, b, w)
  }
  c.strokeStyle = colors.shirt
  limb(c, j.hip, j.chest, 0.27)
  limb(c, j.left, j.right, 0.17)
  c.strokeStyle = colors.hair
  limb(c, j.head, j.head, 0.23)
  // the sun is in the upper left
  c.globalAlpha = 0.35
  c.strokeStyle = '#fff'
  limb(c, [j.head[0] - 0.035, j.head[1] - 0.04], [j.head[0] - 0.035, j.head[1] - 0.04], 0.07)
  c.restore()
}

/** The surface of the track: rubber grains, and paint that many shoes have run over. `paint` adds letters. */
export function drawTrack(c, w, h, lines, paint) {
  let seed = 11
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  c.fillStyle = '#b4492f'
  c.fillRect(0, 0, w, h)
  // wide soft patches
  for (let i = 0; i < 70; i++) {
    const [x, y, r] = [random() * w, random() * h, 60 + random() * 260]
    const g = c.createRadialGradient(x, y, 0, x, y, r)
    const tone = random() < 0.5 ? '120,38,22' : '214,104,72'
    g.addColorStop(0, `rgba(${tone},0.10)`)
    g.addColorStop(1, `rgba(${tone},0)`)
    c.fillStyle = g
    c.fillRect(x - r, y - r, 2 * r, 2 * r)
  }
  // the paint comes before the grain, so that it gets worn too
  c.fillStyle = '#f3ebe0'
  for (const y of lines) c.fillRect(0, y - 2, w, 4)
  paint(c)
  const grain = c.getImageData(0, 0, c.canvas.width, c.canvas.height)
  const d = grain.data
  for (let i = 0; i < d.length; i += 4) {
    const n = random()
    const k = n < 0.06 ? -34 : n > 0.95 ? 26 : (n - 0.5) * 22
    d[i] += k
    d[i + 1] += k * 0.8
    d[i + 2] += k * 0.7
  }
  c.putImageData(grain, 0, 0)
}
