// How wide a line of a card gets on a phone, estimated without a font: Segoe UI's averages per kind of character, in
// em, erring on the wide side. The head and foot of a card and the lines of a list are cut to one phone line with
// this, and the image cards measure with the same table when no font file is at hand. No imports.

/** What fits one line of a message on a phone: about 38 characters. */
export const LINE_EM = 17

const EMOJI_EM = 1.35
const BOLD = 1.05
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' })
// Drawn as a picture: emoji, flags and keycaps. © ® ™ count as letters.
const PICTURE = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u
const AS_TEXT = /^[©®™]$/
// Chinese, Japanese, Korean and full-width forms take a whole em.
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\u{20000}-\u{3FFFD}]/u

function charEm(ch) {
  if (/[\p{Mn}\p{Me}\p{Cf}]/u.test(ch)) return 0
  if (/[ilj.,:;'|!·]/.test(ch)) return 0.27
  if (ch === ' ') return 0.28
  if (/[mwMW]/.test(ch)) return 0.86
  if (/[A-ZÄÖÜ]/.test(ch)) return 0.64
  if (/[0-9]/.test(ch)) return 0.56
  return WIDE.test(ch) ? 1 : 0.54
}

/** The estimated width of a text in em. An emoji of several code points counts once. */
export function textEm(s, { bold = false } = {}) {
  let w = 0
  for (const { segment } of segmenter.segment(String(s ?? ''))) {
    if (PICTURE.test(segment) && !AS_TEXT.test(segment)) w += EMOJI_EM
    else for (const ch of segment) w += charEm(ch)
  }
  return bold ? w * BOLD : w
}

/** The text cut with "…" so it is at most `em` wide. */
export function fitEm(s, em, opts) {
  const str = String(s ?? '')
  if (textEm(str, opts) <= em) return str
  const room = em - textEm('…', opts)
  let out = ''
  let used = 0
  for (const { segment } of segmenter.segment(str)) {
    used += textEm(segment, opts)
    if (used > room) break
    out += segment
  }
  return `${out.trimEnd()}…`
}

const length = s => [...segmenter.segment(s)].length
const MIN_TITLE_EM = 3

/**
 * One line of the form `icon title · extra · extra · tail`, made to fit. Extras give way first, the highest `drop`
 * number before the others: with `min` it is shortened first, down to that many characters, else it goes. An extra
 * without `drop` stays, and so do the icon and the tail; then the title is shortened.
 * @param {{ icon?: string, title?: string, bold?: boolean, extras?: { text?: string, drop?: number, min?: number }[],
 *   tail?: string }} line plain text
 * @param {number} [em]
 * @returns {{ title: string, extras: string[] }} plain text; the caller adds the markup
 */
export function fitLine({ icon = '', title = '', bold = false, extras = [], tail = '' }, em = LINE_EM) {
  let parts = extras.filter(x => x?.text).map(x => ({ ...x }))
  const width = name => (icon ? textEm(`${icon} `) : 0) + textEm(name, { bold })
    + [...parts.map(p => p.text), tail].filter(Boolean).reduce((w, x) => w + textEm(` · ${x}`), 0)
  while (width(title) > em) {
    const next = parts.reduce((a, b) => (b.drop !== undefined && (!a || b.drop > a.drop) ? b : a), null)
    if (!next) break
    if (next.min) {
      const cut = fitEm(next.text, em - width(title) + textEm(next.text))
      if (length(cut) > next.min) {
        // It fits now. Measuring the line again could miss by a rounding error and cut the title as well.
        next.text = cut
        return { title, extras: parts.map(p => p.text) }
      }
    }
    parts = parts.filter(p => p !== next)
  }
  const fitted = width(title) > em ? fitEm(title, Math.max(MIN_TITLE_EM, em - width('')), { bold }) : title
  return { title: fitted, extras: parts.map(p => p.text) }
}
