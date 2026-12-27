// Where the camera looks and where the picture stands. Pure arithmetic, tested in void/tests/video.test.mjs.
//
// A recording never fills the film: it stands as a window in STAGE, with the words in a row of their own under it. The
// camera names what it looks at as a rectangle of the recording, [x, y, width, height]. The window takes the shape of
// that rectangle and shows all of it and nothing around it, so no text is cut at an edge as long as the rectangle ends
// where a panel or a window ends.

export const FILM = { width: 1920, height: 1080 }
export const STAGE = { x: 80, y: 44, width: 1760, height: 838 }
// For something tall (a dialog, a phone): the words stand beside it, on the left.
export const STAGE_BESIDE = { x: 950, y: 56, width: 890, height: 956 }

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

/** Slow start, slow end, without the jerk a cubic has in the middle of a long way. */
export const smooth = p => { const t = clamp(p, 0, 1); return t * t * t * (t * (t * 6 - 15) + 10) }

/** Inside the recording, whatever the reel says. */
export const inside = ([x, y, w, h], size) => {
  const width = clamp(w, 1, size.width), height = clamp(h, 1, size.height)
  return [clamp(x, 0, size.width - width), clamp(y, 0, size.height - height), width, height]
}

/** The window for a view: as large as the stage allows, never blown up beyond `max` film pixels per recording pixel. */
export const place = ([, , w, h], { stage = STAGE, max = 2.2 } = {}) => {
  const scale = Math.min(stage.width / w, stage.height / h, max)
  const width = w * scale, height = h * scale
  return { scale, width, height, x: stage.x + (stage.width - width) / 2, y: stage.y + (stage.height - height) / 2 }
}

/**
 * From one view to the next. The size changes by the same factor in each moment (a zoom that looks even), and the
 * place follows the size, so the way is a straight one on the screen.
 */
export const glide = (a, b, p) => {
  if (p <= 0) return a
  if (p >= 1) return b
  const axis = (from, size, to, sizeTo) => {
    const now = size * (sizeTo / size) ** p
    const way = Math.abs(sizeTo - size) < size * 0.01 ? p : (now - size) / (sizeTo - size)
    return [from + (to - from) * way, now]
  }
  const [x, w] = axis(a[0], a[2], b[0], b[2])
  const [y, h] = axis(a[1], a[3], b[1], b[3])
  return [x, y, w, h]
}

/**
 * The view at a moment. moves: [{ at, rect, over }] in the order of time, `at` and `over` in seconds of the film: the
 * camera starts at `at` and arrives `over` later. A move that starts before the last one arrived takes over smoothly.
 */
export const viewAt = (start, moves, t) =>
  moves.reduce((view, m) => (t <= m.at ? view : glide(view, m.rect, smooth((t - m.at) / (m.over ?? 1.2)))), start)

/** 0 → 1 → 0 over [from, to], with `edge` seconds of coming and going. */
export const during = (t, from, to, edge = 0.4) => Math.min(smooth((t - from) / edge), smooth((to - t) / edge))

/** Which way the pointer has come: from click to click in a slight bow, as a hand moves it. */
export const pointerAt = (stops, t) => {
  if (!stops.length) return null
  let i = stops.findIndex(s => s.at > t)
  if (i === -1) i = stops.length
  const from = stops[Math.max(0, i - 1)], to = stops[Math.min(stops.length - 1, i)]
  const far = Math.hypot(to.x - from.x, to.y - from.y)
  const travel = Math.min(to.at - from.at, 0.45 + far / 1600) // seconds on the way, then it rests
  const p = to === from || travel <= 0 ? 1 : smooth((t - (to.at - travel)) / travel)
  const bow = Math.sin(p * Math.PI) * far * 0.045
  const n = far ? { x: -(to.y - from.y) / far, y: (to.x - from.x) / far } : { x: 0, y: 0 }
  return { x: from.x + (to.x - from.x) * p + n.x * bow, y: from.y + (to.y - from.y) * p + n.y * bow }
}
