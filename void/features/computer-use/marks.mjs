// Where Void Code's own marks are on a display (overlay.cjs draws them). With "Show when sharing the screen" the
// pictures show them, and they never stand still: whoever waits for a quiet screen has to leave these parts out.
// The sizes are those of an unscaled display and have to follow the page in overlay.cjs.

const EDGE = 48 // the light along the edge, with its glow
const BAR = { width: 500, height: 80 } // the bar at the top centre
const INTRO_MS = 2500 // the bar comes up in the middle first, then moves to the top; the window needs a moment to open
const CURSOR = { left: 70, top: 70, right: 390, bottom: 70 } // the gold cursor with its rings and its label

/**
 * The parts as [x, y, width, height] in screen pixels. display: as the engine lists it (scale 1.5 = 150 %);
 * cursor: where the gold cursor is; sinceMs: how long the marks have been up.
 */
export function ownMarks({ display, cursor = null, sinceMs = Infinity }) {
  const { x, y, w, h } = display
  const size = value => Math.ceil(value * (display.scale || 1))
  const edge = size(EDGE)
  const parts = [
    [x, y, w, edge],
    [x, y + h - edge, w, edge],
    [x, y, edge, h],
    [x + w - edge, y, edge, h],
  ]
  if (display.primary !== false) {
    const width = size(BAR.width)
    parts.push([x + Math.round((w - width) / 2), y, width, sinceMs < INTRO_MS ? Math.round(h / 2) + size(BAR.height) : size(BAR.height)])
  }
  if (cursor) parts.push([cursor.x - size(CURSOR.left), cursor.y - size(CURSOR.top), size(CURSOR.left + CURSOR.right), size(CURSOR.top + CURSOR.bottom)])
  return parts
}
