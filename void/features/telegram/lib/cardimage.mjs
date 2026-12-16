// Image cards (C1, C2): the SVG for a finished run and for the overview, in Void Code's look (dark, gold only as the
// accent). Pure functions: lib/imagecards.mjs draws the SVG to PNG with resvg and hands in the font's real widths;
// without them an estimate is used (tests, fonts missing).
//
// A text that the font cannot draw (a title in Chinese, say) makes the builder return null: the card then goes out
// as the text card it always was. Emoji are dropped, the text card keeps them.

import { agentInfo, formatDuration, formatTime, validHandle } from './render.mjs'
import { resolveLang, t, tn } from './texts.mjs'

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
  greenBg: '#4ac17a',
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
    let w = 0
    let n = 0
    for (const ch of String(text)) {
      n++
      if (/[ilj.,:;'|!·]/.test(ch)) w += 0.27
      else if (ch === ' ') w += 0.28
      else if (/[mwMW]/.test(ch)) w += 0.86
      else if (/[A-ZÄÖÜ]/.test(ch)) w += 0.64
      else if (/[0-9]/.test(ch)) w += 0.56
      else w += 0.54
    }
    return w * size * (weight >= 600 ? 1.05 : 1) + spacing * n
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

/** A model id as people say it: 'claude-opus-5-5' → 'Opus 5.5', 'gpt-5.1-codex' → 'GPT-5.1 Codex'. */
export function modelName(model) {
  const m = String(model ?? '').trim()
  if (!m) return ''
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{6,8})?(?:\[.*\])?$/i.exec(m)
  if (claude) return `${claude[1][0].toUpperCase()}${claude[1].slice(1).toLowerCase()} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`
  const gpt = /^gpt-([\d.]+)(?:-(.+))?$/i.exec(m)
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${gpt[2].split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ')}` : ''}`
  return m
}

function agentColor(thread) {
  return AGENT_COLORS[agentInfo(thread?.provider, thread?.agent).dot] ?? C.mut
}

function logo(x, y, size, anchor = 'start') {
  return `<text x="${x}" y="${y}" font-size="${size}" font-weight="700" letter-spacing="-.5"${anchor === 'end' ? ' text-anchor="end"' : ''}><tspan fill="${C.gold}">V</tspan><tspan fill="${C.soft}">oid</tspan></text>`
}

function svgDoc(height, family, parts) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${IMAGE_WIDTH}" height="${height}" viewBox="0 0 ${IMAGE_WIDTH} ${height}" font-family="${escapeXml(family)}">`
    + `<rect width="${IMAGE_WIDTH}" height="${height}" fill="${C.bg}"/><rect width="5" height="${height}" fill="${C.gold}"/>${parts.join('')}</svg>`
}

function textEl(x, y, size, fill, text, { weight = 400, anchor = 'start', spacing = 0 } = {}) {
  return `<text x="${x}" y="${y}" font-size="${size}"${weight !== 400 ? ` font-weight="${weight}"` : ''}${anchor !== 'start' ? ` text-anchor="${anchor}"` : ''}${spacing ? ` letter-spacing="${spacing}"` : ''} fill="${fill}">${escapeXml(text)}</text>`
}

/**
 * C1: a finished run. "✓ Fertig  nach 12 min", the thread's title, agent and project, then files and model.
 * @param {{ lang?: string, thread?: object, durationMs?: number, files?: number }} o
 * @param {FontSet} [fonts]
 * @returns {{ svg: string, width: number, height: number }|null}
 */
export function doneImage(o, fonts = approxFonts) {
  const lang = resolveLang(o?.lang)
  const thread = o?.thread ?? {}
  const handle = validHandle(thread.handle)
  const rawTitle = imageText(thread.title, fonts)
  const agent = imageText(agentInfo(thread.provider, thread.agent).name, fonts)
  const project = imageText(thread.project, fonts)
  const model = imageText(modelName(thread.model), fonts)
  if ([rawTitle, agent, project, model].includes(null)) return null
  const title = rawTitle || (handle ? `#${handle}` : agent)
  const parts = []
  const pill = t(lang, 'img.done')
  const pillW = 61 + fonts.measure(pill, 20, 600)
  parts.push(`<rect x="${LEFT}" y="26" width="${pillW.toFixed(1)}" height="36" rx="18" fill="${C.greenBg}" fill-opacity=".16"/>`)
  parts.push(`<path d="M50 44.5l6 6 11-12" stroke="${C.green}" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`)
  parts.push(textEl(75, 51.5, 20, C.green, pill, { weight: 600 }))
  const logoW = fonts.measure('Void', 25, 700, -0.5)
  if (Number.isFinite(o?.durationMs)) {
    const after = t(lang, 'img.after', { time: formatDuration(o.durationMs, lang) })
    const x = LEFT + pillW + 14
    parts.push(textEl(round(x), 51.5, 21, C.dim, fitText(after, RIGHT - logoW - 16 - x, 21, 400, fonts)))
  }
  parts.push(logo(RIGHT, 52, 25, 'end'))
  const titleSize = fonts.measure(title, 46, 600, -0.8) <= RIGHT - LEFT ? 46 : 38
  parts.push(textEl(LEFT, 122, titleSize, C.ink, fitText(title, RIGHT - LEFT, titleSize, 600, fonts, -0.8), { weight: 600, spacing: -0.8 }))
  parts.push(`<circle cx="39" cy="153" r="7" fill="${agentColor(thread)}"/>`)
  parts.push(textEl(54, 161, 23, C.mut, fitText([agent, project].filter(Boolean).join(' · '), RIGHT - 54, 23, 400, fonts)))
  const stats = []
  const files = Math.trunc(Number(o?.files) || 0)
  if (files > 0) stats.push({ value: String(files), label: tn(lang, 'img.files', files) })
  if (model) stats.push({ value: model, label: t(lang, 'img.model') })
  if (!stats.length) return { svg: svgDoc(200, fonts.family, parts), width: IMAGE_WIDTH, height: 200 }
  parts.push(`<line x1="${LEFT}" y1="190" x2="${RIGHT}" y2="190" stroke="#fff" stroke-opacity=".08" stroke-width="2"/>`)
  // Columns of 180 px; the last one takes what is left of the line.
  stats.forEach((s, i) => {
    const x = LEFT + i * 180
    const max = (i === stats.length - 1 ? RIGHT - x : 170)
    parts.push(textEl(x, 234, 28, C.ink, fitText(s.value, max, 28, 600, fonts), { weight: 600 }))
    parts.push(textEl(x, 264, 21, C.dim, fitText(s.label, max, 21, 400, fonts)))
  })
  return { svg: svgDoc(290, fonts.family, parts), width: IMAGE_WIDTH, height: 290 }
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
    const title = imageText(thread?.title, fonts)
    if (title === null) return null
    const h = validHandle(thread?.handle)
    return title || (h ? `#${h}` : agentInfo(thread?.provider, thread?.agent).name)
  }
  const waiting = (o?.waiting ?? []).filter(w => w?.thread).map(w => ({ ...w, name: name(w.thread) }))
  const working = (o?.workingThreads ?? []).filter(Boolean).map(th => ({ thread: th, name: name(th), project: imageText(th.project, fonts) }))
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
