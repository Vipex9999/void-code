// Image cards (C1, C2): the SVG for a finished run and for the overview, in Void Code's look (dark, gold only as the
// accent). Pure functions: lib/imagecards.mjs draws the SVG to PNG with resvg and hands in the font's real widths;
// without them an estimate is used (tests, fonts missing).
//
// A text that the font cannot draw (a title in Chinese, say) makes the builder return null: the card then goes out
// as the text card it always was. Emoji are dropped, the text card keeps them.

import {
  agentInfo, countText, formatDuration, formatTime, limitName, linesText, meterLevel, percentText, projectName, rangeText, resetText, titleText,
  validHandle,
} from './render.mjs'
import { resolveLang, t, tn } from './texts.mjs'
import { textEm } from './width.mjs'

export const IMAGE_WIDTH = 600 // logical width of every template; drawn at 2x
export const IMAGE_SCALE = 2

const C = {
  bg: '#141519',
  gold: '#e0a74e',
  ink: '#f3f1ec',
  soft: '#cfccc5',
  mut: '#a3a5ac',
  dim: '#8e9098',
  green: '#7ddc9f',
  red: '#f08a8a',
}
const AGENT_COLORS = { '🟠': '#fb6f5f', '🔵': '#6fb9f0', '🟣': '#cb86db', '🟢': '#5fcf8a', '⚪': '#a3a5ac' }
const LEFT = 32
const RIGHT = IMAGE_WIDTH - 32
const WAIT_ROWS = 5
const WORK_ROWS = 4

/**
 * @typedef {object} FontSet
 * @property {string} family
 * @property {(text: string, size: number, weight?: number, spacing?: number) => number} measure  width in px
 * @property {(cp: number) => boolean} has  the font draws this code point
 */

/** Widths without the font file: Segoe UI's averages per kind of character. Errs on the wide side. */
export const approxFonts = Object.freeze({
  family: 'Segoe UI',
  measure(text, size, weight = 400, spacing = 0) {
    return textEm(text, { bold: weight >= 600 }) * size + spacing * [...String(text)].length
  },
  has(cp) {
    return cp < 0x0530 || (cp >= 0x1e00 && cp < 0x1f00) || (cp >= 0x2000 && cp < 0x2200)
  },
})

/**
 * Advance widths and coverage from a TrueType/OpenType file (tables head, hhea, hmtx and cmap format 12 or 4).
 * Kerning is left out, so a measured text is at most a little wider than drawn. Null when the file is not one.
 * @param {Uint8Array} bytes
 * @returns {{ unitsPerEm: number, width(cp: number): number|null }|null}
 */
export function fontMetrics(bytes) {
  try {
    const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const tag = b.readUInt32BE(0)
    if (tag !== 0x00010000 && tag !== 0x74727565 && tag !== 0x4f54544f) return null
    const tables = {}
    for (let i = 0, n = b.readUInt16BE(4); i < n; i++) {
      const rec = 12 + i * 16
      tables[b.toString('latin1', rec, rec + 4)] = b.readUInt32BE(rec + 8)
    }
    if ([tables.head, tables.hhea, tables.hmtx, tables.cmap].some(x => x === undefined)) return null
    const unitsPerEm = b.readUInt16BE(tables.head + 18)
    const numMetrics = b.readUInt16BE(tables.hhea + 34)
    if (!unitsPerEm || !numMetrics) return null
    let f12 = null
    let f4 = null
    for (let i = 0, n = b.readUInt16BE(tables.cmap + 2); i < n; i++) {
      const r = tables.cmap + 4 + i * 8
      const pid = b.readUInt16BE(r)
      const eid = b.readUInt16BE(r + 2)
      const off = tables.cmap + b.readUInt32BE(r + 4)
      const fmt = b.readUInt16BE(off)
      const unicode = pid === 0 || (pid === 3 && (eid === 1 || eid === 10))
      if (unicode && fmt === 12 && f12 === null) f12 = off
      if (unicode && fmt === 4 && f4 === null) f4 = off
    }
    let glyph
    if (f12 !== null) {
      const groups = b.readUInt32BE(f12 + 12)
      glyph = cp => {
        let lo = 0
        let hi = groups - 1
        while (lo <= hi) {
          const mid = (lo + hi) >> 1
          const g = f12 + 16 + mid * 12
          if (cp < b.readUInt32BE(g)) hi = mid - 1
          else if (cp > b.readUInt32BE(g + 4)) lo = mid + 1
          else return b.readUInt32BE(g + 8) + (cp - b.readUInt32BE(g))
        }
        return 0
      }
    } else if (f4 !== null) {
      const segX2 = b.readUInt16BE(f4 + 6)
      const ends = f4 + 14
      const starts = ends + segX2 + 2
      const deltas = starts + segX2
      const ranges = deltas + segX2
      glyph = cp => {
        if (cp > 0xffff) return 0
        for (let s = 0; s < segX2; s += 2) {
          if (b.readUInt16BE(ends + s) < cp) continue
          const start = b.readUInt16BE(starts + s)
          if (start > cp) return 0
          const delta = b.readUInt16BE(deltas + s)
          const range = b.readUInt16BE(ranges + s)
          if (!range) return (cp + delta) & 0xffff
          const g = b.readUInt16BE(ranges + s + range + 2 * (cp - start))
          return g ? (g + delta) & 0xffff : 0
        }
        return 0
      }
    } else return null
    const cache = new Map()
    return {
      unitsPerEm,
      width(cp) {
        if (cache.has(cp)) return cache.get(cp)
        const g = glyph(cp)
        const w = g ? b.readUInt16BE(tables.hmtx + 4 * Math.min(g, numMetrics - 1)) / unitsPerEm : null
        cache.set(cp, w)
        return w
      },
    }
  } catch {
    return null
  }
}

/**
 * A FontSet from the metrics of the regular, semibold and bold faces (any may be missing; the nearest is used).
 * @param {string} family
 * @param {{ 400?: ReturnType<typeof fontMetrics>, 600?: ReturnType<typeof fontMetrics>, 700?: ReturnType<typeof fontMetrics> }} faces
 * @returns {FontSet}
 */
export function fontSet(family, faces) {
  const face = weight => (weight >= 650 ? faces[700] ?? faces[600] : weight >= 550 ? faces[600] ?? faces[700] : null) ?? faces[400] ?? faces[600] ?? faces[700]
  const regular = face(400)
  return {
    family,
    measure(text, size, weight = 400, spacing = 0) {
      const f = face(weight)
      let w = 0
      let n = 0
      for (const ch of String(text)) {
        n++
        w += f?.width(ch.codePointAt(0)) ?? 0.6
      }
      return w * size + spacing * n
    },
    has(cp) {
      return regular?.width(cp) != null
    },
  }
}

/** Escaped for SVG text and attributes. */
export function escapeXml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ]/u

/**
 * A text the image can show: emoji, joiners and direction marks dropped, line breaks as spaces, whitespace collapsed.
 * Null when it holds a letter or digit the font cannot draw.
 * @param {unknown} s
 * @param {FontSet} fonts
 */
export function imageText(s, fonts) {
  let out = ''
  for (const ch of String(s ?? '').normalize('NFC')) {
    const cp = ch.codePointAt(0)
    if (/\p{Extended_Pictographic}/u.test(ch) && !/[#*0-9©®™]/.test(ch)) continue
    if (INVISIBLE.test(ch) || (cp >= 0x1f1e6 && cp <= 0x1f1ff) || (cp >= 0x1f3fb && cp <= 0x1f3ff) || (cp >= 0xe0000 && cp <= 0xe007f)) continue
    if (/[\p{Cc}\p{Zl}\p{Zp}\p{Zs}]/u.test(ch)) {
      out += ' '
      continue
    }
    if (/\p{Cf}|\p{Co}|\p{Cs}|\p{Cn}/u.test(ch)) continue
    if (!fonts.has(cp)) {
      if (/[\p{L}\p{N}]/u.test(ch)) return null
      continue
    }
    out += ch
  }
  return out.replace(/ {2,}/g, ' ').trim()
}

/** The text cut with "…" so it is at most `max` px wide. */
export function fitText(text, max, size, weight, fonts, spacing = 0) {
  const s = String(text ?? '')
  if (fonts.measure(s, size, weight, spacing) <= max) return s
  const chars = [...s]
  let lo = 0
  let hi = chars.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (fonts.measure(`${chars.slice(0, mid).join('').trimEnd()}…`, size, weight, spacing) <= max) lo = mid
    else hi = mid - 1
  }
  return lo ? `${chars.slice(0, lo).join('').trimEnd()}…` : '…'
}

function agentColor(thread) {
  return AGENT_COLORS[agentInfo(thread?.provider, thread?.agent).dot] ?? C.mut
}

function logo(x, y, size) {
  return `<text x="${x}" y="${y}" font-size="${size}" font-weight="700" letter-spacing="-.5"><tspan fill="${C.gold}">V</tspan><tspan fill="${C.soft}">oid</tspan></text>`
}

function svgDoc(height, family, parts) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${IMAGE_WIDTH}" height="${height}" viewBox="0 0 ${IMAGE_WIDTH} ${height}" font-family="${escapeXml(family)}">`
    + `<rect width="${IMAGE_WIDTH}" height="${height}" fill="${C.bg}"/><rect width="5" height="${height}" fill="${C.gold}"/>${parts.join('')}</svg>`
}

function textEl(x, y, size, fill, text, { weight = 400, anchor = 'start', spacing = 0 } = {}) {
  return `<text x="${x}" y="${y}" font-size="${size}"${weight !== 400 ? ` font-weight="${weight}"` : ''}${anchor !== 'start' ? ` text-anchor="${anchor}"` : ''}${spacing ? ` letter-spacing="${spacing}"` : ''} fill="${fill}">${escapeXml(text)}</text>`
}

const rectEl = (x, y, width, height, rx, fill, opacity) =>
  `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${height}" rx="${rx}" fill="${fill}"${opacity ? ` fill-opacity="${opacity}"` : ''}/>`
const ruleEl = y => `<line x1="${LEFT}" y1="${y}" x2="${RIGHT}" y2="${y}" stroke="#fff" stroke-opacity=".08" stroke-width="2"/>`

/** A run's duration as the picture's first figure: '12 min', '1 Std. 48 min'. */
function workedFor(ms, lang) {
  const min = Math.floor(ms / 60_000)
  if (min < 60) return formatDuration(ms, lang)
  return t(lang, min % 60 ? 'img.hoursMin' : 'img.hours', { h: Math.floor(min / 60), m: min % 60 })
}

/** Bars with their percent, a line each: calm ones quiet, one near its end in bold and colour, with when it starts anew. */
function meterRows(parts, top, meters, o, lang, fonts) {
  const rows = meters.map(m => ({
    ...m,
    name: limitName(lang, m),
    color: { high: C.gold, full: C.red }[meterLevel(m)] ?? null,
    reset: meterLevel(m) && m.resetsAt ? resetText(m.resetsAt, o.now, { lang, timeZone: o.timeZone }) : '',
  }))
  // The bars start behind the longest name; other fonts than Segoe UI are wider.
  const nameMax = 240
  const barX = Math.max(232, LEFT + 14 + Math.min(nameMax, Math.max(0, ...rows.map(r => fonts.measure(r.name, 24, r.color ? 600 : 400)))))
  const resetW = Math.max(0, ...rows.map(r => (r.reset ? fonts.measure(r.reset, 22) + 20 : 0)))
  const percentX = resetW ? Math.min(412, RIGHT - resetW) : RIGHT
  const barW = percentX - 76 - barX
  let y = top
  for (const r of rows) {
    const weight = r.color ? 600 : 400
    parts.push(textEl(LEFT, y + 22, 24, r.color ? C.ink : C.soft, fitText(r.name, nameMax, 24, weight, fonts), { weight }))
    parts.push(rectEl(barX, y + 6, barW, 16, 8, '#fff', '.12'))
    if (r.percent > 0) parts.push(rectEl(barX, y + 6, Math.max(16, (barW * r.percent) / 100), 16, 8, r.color ?? C.soft))
    parts.push(textEl(round(percentX), y + 22, 24, r.color ?? C.ink, percentText(lang, r.percent), { weight: 600, anchor: 'end' }))
    if (r.reset) parts.push(textEl(RIGHT, y + 22, 22, C.mut, r.reset, { anchor: 'end' }))
    y += 42
  }
  return y
}

const TABLE_GAP = 24

/**
 * The table as the picture sets it, or null when it cannot show every cell whole: too wide, or with a sign the font
 * has not (an emoji would vanish). Then the table stays in the text.
 */
function tableLayout(table, fonts) {
  const whole = cell => {
    const text = String(cell ?? '').normalize('NFC').replace(/\s+/g, ' ').trim()
    return imageText(text, fonts) === text ? text : null
  }
  const header = table.header.map(whole)
  const rows = table.rows.map(row => row.map(whole))
  if ([header, ...rows].flat().includes(null)) return null
  for (const size of [25, 22]) {
    const widths = header.map((h, i) => Math.max(fonts.measure(h, 22), ...rows.map(r => fonts.measure(r[i], size, i ? 400 : 600))))
    // What is left of the line widens the gaps, so the last column does not stand alone.
    const spare = RIGHT - LEFT - widths.reduce((a, b) => a + b, 0) - TABLE_GAP * (widths.length - 1)
    if (spare < 0) continue
    let x = LEFT
    const columns = widths.map(w => {
      const at = x
      x += w + TABLE_GAP + Math.min(spare / widths.length, 60)
      return round(at)
    })
    return { size, header, rows, columns }
  }
  return null
}

/** The table on top, below it one small line with the rest; only a limit near its end gets a bar there. */
function tablePicture(o, meters, lang, fonts) {
  const table = tableLayout(o.table, fonts)
  if (!table) return null
  const parts = []
  let y = 24
  table.header.forEach((cell, i) => parts.push(textEl(table.columns[i], y + 20, 22, C.mut, cell)))
  y += 36
  for (const row of table.rows) {
    parts.push(ruleEl(y))
    row.forEach((cell, i) => parts.push(textEl(table.columns[i], y + 33, table.size, i ? C.soft : C.ink, cell, { weight: i ? 400 : 600 })))
    y += 50
  }
  const calm = meters.filter(m => !meterLevel(m)).map(m => `${limitName(lang, m, { short: true })} ${percentText(lang, m.percent)}`)
  const line = [Number.isFinite(o.durationMs) ? workedFor(o.durationMs, lang) : '', ...calm].filter(Boolean).join(' · ')
  const near = meters.filter(meterLevel)
  if (line || near.length) {
    parts.push(ruleEl(y))
    y += 14
  }
  if (line) {
    parts.push(textEl(LEFT, y + 22, 22, C.mut, fitText(line, RIGHT - LEFT, 22, 400, fonts)))
    y += 36
  }
  if (near.length) y = meterRows(parts, y + 4, near, o, lang, fonts)
  return { parts, y }
}

/** Two short tiles, how long and how many files; below them what stayed open and the meters. */
function tilesPicture(o, meters, lang, fonts) {
  const files = o.files?.count > 0 ? o.files : null
  const time = Number.isFinite(o.durationMs) ? workedFor(o.durationMs, lang) : ''
  if (!files && !time) return null
  const parts = []
  let y = 24
  const count = files ? tn(lang, 'd.files', files.count, { n: countText(lang, files.count) }) : ''
  const big = (text, size) => fonts.measure(text, size, 600)
  const gap = time && count ? 44 : 0
  const size = [40, 36, 32].find(s => big(time, s) + gap + big(count, s) <= RIGHT - LEFT) ?? 28
  let x = LEFT
  if (time) {
    parts.push(textEl(LEFT, y + 40, size, C.ink, time, { weight: 600, spacing: -0.6 }))
    const range = rangeText(lang, o.range, { timeZone: o.timeZone })
    if (range) parts.push(textEl(LEFT, y + 76, 22, C.mut, range))
    x = Math.max(270, LEFT + big(time, size) + gap, LEFT + fonts.measure(range, 22) + gap)
  }
  if (count) {
    if (time) parts.push(`<line x1="${round(x - 22)}" y1="${y + 4}" x2="${round(x - 22)}" y2="${y + 84}" stroke="#fff" stroke-opacity=".1" stroke-width="2"/>`)
    parts.push(textEl(round(x), y + 40, size, C.ink, count, { weight: 600, spacing: -0.6 }))
    // The signs say it as well: red and green alone look alike to some.
    linesText(lang, files).forEach((text, i) => {
      if (!text) return
      parts.push(textEl(round(x), y + 76, 24, i ? C.red : C.green, text, { weight: 600 }))
      x += big(text, 24) + 12
    })
    const { additions, deletions } = files
    const bar = RIGHT - (x + 6)
    if (additions + deletions > 0 && bar >= 40) {
      const both = additions > 0 && deletions > 0
      const green = both ? Math.min(bar - 7, Math.max(4, ((bar - 3) * additions) / (additions + deletions))) : additions > 0 ? bar : 0
      if (green) parts.push(rectEl(x + 6, y + 61, green, 14, 4, C.green))
      if (deletions > 0) parts.push(rectEl(x + 6 + (both ? green + 3 : 0), y + 61, both ? bar - green - 3 : bar, 14, 4, C.red))
    }
  }
  y += 104
  if (o.open?.text) {
    const task = imageText(o.open.text, fonts)
    if (task === null) return null
    if (task) {
      parts.push(`<circle cx="${LEFT + 12}" cy="${y + 14}" r="10" fill="none" stroke="${C.gold}" stroke-width="2.4"/>`)
      parts.push(textEl(LEFT + 36, y + 22, 24, C.soft, fitText(t(lang, 'img.open', { task }), RIGHT - LEFT - 36, 24, 400, fonts)))
      y += 40
    }
  }
  if (meters.length) {
    parts.push(ruleEl(y))
    y = meterRows(parts, y + 16, meters, o, lang, fonts)
  }
  return { parts, y }
}

/**
 * C1: a finished run in numbers. How long it worked and what it changed, a task it left open, how full the context
 * window and the limits are; or, when the answer holds one, its table. What is not known has no line. Null when there
 * is nothing to show or something of it cannot be drawn: then the text says it all.
 *
 * @param {{ lang?: string, durationMs?: number, range?: { from: number, to: number }|null, timeZone?: string, now?: number,
 *   files?: { count: number, additions: number, deletions: number }|null, open?: { text: string }|null,
 *   meters?: import('./render.mjs').Meter[], table?: { header: string[], rows: string[][] }|null }} o
 *   now: when it is drawn; a limit that has started anew since then is left out
 * @param {FontSet} [fonts]
 * @returns {{ svg: string, width: number, height: number }|null}
 */
export function doneImage(o, fonts = approxFonts) {
  // A card that an older version put into the queue: its text knows more than this picture would.
  if (!o || typeof o.files === 'number') return null
  const lang = resolveLang(o.lang)
  const now = o.now ?? Date.now()
  const meters = (o.meters ?? []).filter(m => !m.resetsAt || m.resetsAt > now)
  if (meters.some(m => imageText(limitName(lang, m), fonts) === null)) return null
  const picture = (o.table ? tablePicture : tilesPicture)({ ...o, now }, meters, lang, fonts)
  if (!picture) return null
  const height = Math.round(picture.y + 12)
  return { svg: svgDoc(height, fonts.family, picture.parts), width: IMAGE_WIDTH, height }
}

/**
 * C2: the overview. What waits for the user, what runs, what finished today, and the quiet hours.
 * @param {{ lang?: string, pcName?: string, now: number, timeZone?: string, presence?: string,
 *   waiting?: { thread: object, kind?: string, since?: number }[], workingThreads?: object[],
 *   doneToday?: number, quietUntil?: number|null }} o
 * @param {FontSet} [fonts]
 * @returns {{ svg: string, width: number, height: number }|null}
 */
export function overviewImage(o, fonts = approxFonts) {
  const lang = resolveLang(o?.lang)
  const tz = { timeZone: o?.timeZone }
  const pc = imageText(o?.pcName, fonts)
  if (pc === null) return null
  const name = thread => {
    const title = imageText(titleText(thread), fonts)
    if (title === null) return null
    const h = validHandle(thread?.handle)
    return title || (h ? `#${h}` : agentInfo(thread?.provider, thread?.agent).name)
  }
  const waiting = (o?.waiting ?? []).filter(w => w?.thread).map(w => ({ ...w, name: name(w.thread) }))
  const working = (o?.workingThreads ?? []).filter(Boolean).map(th => ({ thread: th, name: name(th), project: imageText(projectName(th.project), fonts) }))
  if ([...waiting, ...working].some(x => x.name === null || x.project === null)) return null

  const parts = []
  parts.push(logo(LEFT, 52, 26))
  const logoW = fonts.measure('Void', 26, 700, -0.5)
  const pillText = [formatTime(o?.now, tz), o?.presence === 'here' ? t(lang, 'img.pcHere') : o?.presence === 'away' ? t(lang, 'img.pcAway') : '']
    .filter(Boolean).join(' · ')
  const pillW = fonts.measure(pillText, 19, 400) + 36
  const pillX = RIGHT - pillW
  parts.push(`<rect x="${round(pillX)}" y="24" width="${round(pillW)}" height="36" rx="18" fill="#fff" fill-opacity=".06"/>`)
  parts.push(textEl(round(pillX + pillW / 2), 48.5, 19, C.mut, pillText, { anchor: 'middle' }))
  const pcX = LEFT + logoW + 14
  if (pc) parts.push(textEl(round(pcX), 51, 21, C.dim, fitText(pc, pillX - 16 - pcX, 21, 400, fonts)))

  let y = 98 // centre of the section label
  const section = (label, dot) => {
    parts.push(`<circle cx="38" cy="${y}" r="5" fill="${dot}"/>`)
    parts.push(textEl(52, y + 7, 21, C.mut, label))
  }
  const row = (thread, title, right, extra = '') => {
    y += 41
    parts.push(`<circle cx="39" cy="${y}" r="7" fill="${agentColor(thread)}"/>`)
    const rightW = right ? fonts.measure(right, 22, 400) + 16 : 0
    const room = (extra ? 462 - 16 : RIGHT - rightW) - 56
    parts.push(textEl(56, y + 9, 26, C.ink, fitText(title, room, 26, 600, fonts), { weight: 600 }))
    if (right) parts.push(textEl(RIGHT, y + 8, 22, C.mut, right, { anchor: 'end' }))
    if (extra) parts.push(extra)
  }
  const more = n => {
    y += 36
    parts.push(textEl(56, y + 7, 20, C.dim, tn(lang, 'o.more', n)))
  }

  if (waiting.length) {
    section(t(lang, 'img.waiting'), C.gold)
    for (const w of waiting.slice(0, WAIT_ROWS)) {
      const what = t(lang, `what.${['question', 'approval', 'plan'].includes(w.kind) ? w.kind : 'question'}`)
      const since = Number.isFinite(Number(w.since)) && w.since != null ? formatDuration(Number(o.now) - Number(w.since), lang) : ''
      row(w.thread, w.name, [what, since].filter(Boolean).join(' · '))
    }
    if (waiting.length > WAIT_ROWS) more(waiting.length - WAIT_ROWS)
  }
  if (working.length) {
    if (waiting.length) y += 54
    section(t(lang, 'img.working'), C.dim)
    for (const w of working.slice(0, WORK_ROWS)) {
      const steps = w.thread.steps
      if (steps && steps.total > 0 && steps.total <= 12) {
        const n = Math.min(steps.total, 5)
        const done = Math.round((Math.max(0, Math.min(steps.done, steps.total)) / steps.total) * n)
        const color = agentColor(w.thread)
        const bars = Array.from({ length: n }, (_, i) => `<rect x="${RIGHT - (n - i) * 22 + 4}" y="${y + 41 - 4}" width="18" height="8" rx="4" fill="${i < done ? color : '#fff'}"${i < done ? '' : ' fill-opacity=".12"'}/>`).join('')
        row(w.thread, w.name, '', bars)
      } else row(w.thread, w.name, w.project ? fitText(w.project, 180, 22, 400, fonts) : '')
    }
    if (working.length > WORK_ROWS) more(working.length - WORK_ROWS)
  }
  if (!waiting.length && !working.length) section(t(lang, 'img.nothing'), C.gold)

  const done = Math.trunc(Number(o?.doneToday) || 0)
  const footLeft = done > 0 ? tn(lang, 'img.doneToday', done) : ''
  const footRight = o?.quietUntil ? t(lang, 'o.quietUntil', { time: formatTime(o.quietUntil, tz) }) : ''
  if (footLeft || footRight) {
    y += 39
    parts.push(`<line x1="${LEFT}" y1="${y}" x2="${RIGHT}" y2="${y}" stroke="#fff" stroke-opacity=".08" stroke-width="2"/>`)
    y += 37
    if (footLeft) parts.push(textEl(LEFT, y, 21, C.dim, footLeft))
    if (footRight) parts.push(textEl(RIGHT, y, 21, C.dim, footRight, { anchor: 'end' }))
    y += 29
  } else y += 36
  const height = Math.ceil(y)
  return { svg: svgDoc(height, fonts.family, parts), width: IMAGE_WIDTH, height }
}

/**
 * The SVG for an outbox image spec ({ kind: 'done'|'overview', ... }), or null.
 * @param {{ kind?: string }} spec
 * @param {FontSet} [fonts]
 */
export function cardSvg(spec, fonts = approxFonts) {
  if (spec?.kind === 'done') return doneImage(spec, fonts)
  if (spec?.kind === 'overview') return overviewImage(spec, fonts)
  return null
}

function round(n) {
  return Math.round(n * 10) / 10
}
