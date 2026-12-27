// Turns what the bot wants to say into Telegram messages. Pure functions: no I/O, no clock (times come in as
// arguments), so every card can be tested on its own.
//
// Telegram HTML (parse_mode 'HTML') with our own escaper, never MarkdownV2: only <, >, & and " need escaping, and a
// stray character can never break the parser. Every builder returns
//   { text /* HTML */, parse_mode: 'HTML', disable_notification, reply_markup? }
// and keeps text within 4096 UTF-16 units. Lengths are measured on the HTML source, which is never shorter than
// what Telegram counts (it counts after entity parsing), so a message that fits here always fits there.
//
// Card shape: the thread on top, the content, and who it is at the end:
//   line 1  thread     ✅ <b>Login-Refactor</b>   ❓ <b>Login-Refactor</b> · 2 von 3   (topic view: ✅ Fertig · 12 min,
//                      the topic already names the thread)
//   body               one or two sentences; the rest in <blockquote expandable>; commands in <pre>
//           (blank)
//   last    meta       🟠 Claude · Webshop · #K7   (topic view: 🟠 Claude · Opus, #K7 only on cards)
// The first and the last line are cut to one phone line (lib/width.mjs).
//
// What people and agents wrote and a card shows as it is (titles, projects, questions, answers, tasks, quoted
// messages) passes publicText() here. Longer agent text (answers, plans, errors) comes in redacted: the caller has to
// know when that failed.
//
// Buttons carry callback_data `v1|<kind>|<cardId>|<choice>` (≤ 64 bytes, see encodeCallback). The router never
// trusts it: it checks owner, card and request state before acting on a tap.

import { format, pluralKey, quote, resolveLang, t, template, tn } from './texts.mjs'
import { fitLine } from './width.mjs'
import { tableLines, tablesOf } from './tables.mjs'
import { publicText, safeRedact } from './redact.mjs'

export const TEXT_LIMIT = 4096
export const CAPTION_LIMIT = 1024
export const CALLBACK_LIMIT = 64
export const SUMMARY_LIMIT = 600
export const MAX_PARTS = 4
export const PLACEHOLDER_LIMIT = 64
/** How long an inferred route or a typed "ja" waits before it is sent (plan K6, K7). Fixed, not a setting. */
export const UNDO_SECONDS = 5

// Sizes inside cards. They keep every card far below 4096 and leave room for identity and footer.
const COMMAND_MAX = 1800 // escaped length of the command shown in <pre>
const COMMAND_LINES = 40
const QUESTION_MAX = 1200
const OPTION_LABEL_MAX = 120
const OPTION_DESC_MAX = 160
const OPTIONS_BLOCK_MAX = 1800
const OPTIONS_SHOWN = 12
const FILES_SHOWN = 8
const REASON_MAX = 1000 // why the agent asks
const LEAD_MAX = 220 // the visible lead of an answer: one or two whole sentences
const LEAD_SHORT = 60 // a lead shorter than this takes one more sentence (a heading alone says little)
const LEAD_SLACK = 60 // a rest this short is shown instead of folded away
const REST_MAX = 3000 // the folded rest of an answer; longer answers also get "📄 Ganze Antwort"
const FULL_BODY_MAX = 3000
const LIVE_BAR = 5 // segments of the live card's progress bar
const LIVE_STEPS = 8 // task lines on a live card
const FILE_NAME_MAX = 32
const OPEN_TASK_MAX = 80
const CAPTION_REST_MAX = 560 // the folded rest under an image card; status, lead and meta line take the remainder
const SUMMARY_SOURCE_MAX = 20_000 // summaries look at the start of a text only
const PICKER_MAX = 6
/** Threads the overview lists per group (waiting, working), in its picture and as buttons; the rest is counted. */
export const OVERVIEW_ROWS = 5
const BUTTON_LABEL_MAX = 48
const BUTTON_FITS = 36 // what a phone shows of a full-width button text; longer answers are listed under the question too

// ---- text hygiene -------------------------------------------------------------------------------------------------

// C0 controls except tab and newline, and DEL: Telegram rejects or drops them, and they have no meaning in a chat.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g
// Direction overrides can make a title or name read differently from what it is (Trojan Source). Labels drop them.
const BIDI_CHARS = /[؜‎‏‪-‮⁦-⁩]/g
// Characters that hide what a command really does: bidi controls, zero-width and other invisible characters, and the
// control characters that cleanText() drops.
const HIDDEN_CHAR = /[\p{Cf}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u034F\u115F\u1160\u2065\u3164\uFFA0]/u
const HIDDEN_CHARS = new RegExp(HIDDEN_CHAR.source, 'gu')
// Direction overrides and isolates have no place in what we show; the plain marks (LRM, RLM, ALM) stay, because
// right-to-left text needs them. A command is checked for them before escaping and shows them as ⟦U+202E⟧.
const BIDI_OVERRIDES = /[‪-‮⁦-⁩]/g
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
const escapePiece = s => s.replace(BIDI_OVERRIDES, '').replace(/[&<>"]/g, c => HTML_ESCAPES[c])

/**
 * Any value as clean text: well-formed UTF-16 (a lone surrogate would make the JSON body invalid UTF-8), \n line
 * ends, no control characters. null/undefined → ''.
 * @param {unknown} value
 */
export function cleanText(value) {
  return wellFormed(value).replace(CONTROL_CHARS, '')
}

/** cleanText() that keeps the control characters, for the checks that must not miss them. */
function wellFormed(value) {
  if (value === null || value === undefined) return ''
  return (typeof value === 'string' ? value : String(value)).toWellFormed().replace(/\r\n?/g, '\n')
}

/** Text for one line (titles, names, labels): no direction tricks, whitespace collapsed. */
export function cleanLabel(value) {
  return cleanText(value).replace(BIDI_CHARS, '').replace(/\s+/g, ' ').trim()
}

/**
 * Escapes text for Telegram HTML. Telegram knows only &lt; &gt; &amp; &quot; as named entities, which is all
 * this needs. Safe inside element content and inside double-quoted attributes. Drops direction overrides.
 * @param {unknown} value
 */
export function escapeHtml(value) {
  return escapePiece(cleanText(value))
}

/** True when the text holds characters that change how it reads without being seen. */
export function hasHiddenChars(value) {
  return HIDDEN_CHAR.test(wellFormed(value))
}

/** Clean text with its hidden characters visible as ⟦U+202E⟧, so an approval shows what would really run. */
export function revealHiddenChars(value) {
  return wellFormed(value).replace(HIDDEN_CHARS, c => `⟦U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟧`)
}

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' })

/** User-perceived characters, so a cut never splits an emoji, a flag or a letter with its accent. */
function graphemes(s) {
  return Array.from(segmenter.segment(s), x => x.segment)
}

/**
 * Cuts text to at most `max` UTF-16 units of `measure(text)` and adds '…'. Cuts between graphemes and, when a
 * space is near the end, between words.
 * @param {string} s clean text
 * @param {number} max
 * @param {(piece: string) => string} [map] how a piece is written out (escapeHtml for HTML)
 * @returns {{ out: string, clipped: boolean }}
 */
function clipWith(s, max, map = x => x) {
  const full = map(s)
  if (full.length <= max) return { out: full, clipped: false }
  const ellipsis = '…'
  // Each piece is at least as long written out as raw, so no more than `max` raw units can ever fit.
  const pieces = graphemes(s.slice(0, max + 8))
  let used = 0
  let n = 0
  for (; n < pieces.length; n++) {
    const len = map(pieces[n]).length
    if (used + len + ellipsis.length > max) break
    used += len
  }
  let cut = pieces.slice(0, n).join('')
  const space = cut.search(/\s\S*$/)
  if (space > cut.length * 0.8) cut = cut.slice(0, space)
  cut = cut.trimEnd()
  return { out: map(cut) + ellipsis, clipped: true }
}

/** Plain text cut to `max` UTF-16 units with '…'. */
export function clip(value, max) {
  return clipWith(cleanText(value), max).out
}

/** Escaped HTML cut so that the escaped form is at most `max` units long. */
export function escapeClip(value, max) {
  const r = clipWith(cleanText(value), max, escapePiece)
  return { html: r.out, clipped: r.clipped }
}

/** A one-line label cut to `max` graphemes (button labels, titles). */
export function truncate(value, max) {
  const s = cleanLabel(value)
  if (!(max > 0)) return ''
  if (s.length <= max) return s
  const g = graphemes(s.slice(0, max * 8 + 8))
  if (g.length <= max) return g.join('')
  return g.slice(0, Math.max(0, max - 1)).join('').trimEnd() + '…'
}

/**
 * A short plain excerpt for summaries: whitespace runs tamed, cut at a word with '…'.
 * @param {unknown} value
 * @param {number} max UTF-16 units
 */
export function excerpt(value, max) {
  return excerptInfo(value, max).out
}

/** excerpt() plus whether something was left out. */
function excerptInfo(value, max) {
  const s = cleanText(value).replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return clipWith(s, max)
}

// ---- Markdown from agents -----------------------------------------------------------------------------------------

// Lines longer than this skip the emphasis patterns: their lazy matching is quadratic in the worst case, and an
// agent can print a megabyte on one line. Such lines lose formatting, never content.
const INLINE_MAX = 2000

function stripInline(s) {
  if (s.length > INLINE_MAX) return s.replace(/\*\*|__|~~|`/g, '')
  return s
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '$1')
    .replace(/(?<![\p{L}\p{N}*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\p{L}\p{N}*])/gu, '$1')
    .replace(/(?<![\p{L}\p{N}_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\p{L}\p{N}_])/gu, '$1')
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/

/**
 * Agent Markdown as plain text (a table row as `Seebox | 12 € | 50 GB`): for summaries, documents' captions and the "Zusammenfassung" detail level.
 * @param {unknown} md
 */
export function stripMarkdown(md) {
  const out = []
  let fence = null
  const lines = cleanText(md).split('\n')
  const tables = tableLines(lines)
  for (const [i, line] of lines.entries()) {
    const row = tables.get(i)
    if (row !== undefined) {
      if (row !== null) out.push(stripInline(row))
      continue
    }
    const f = FENCE.exec(line)
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2]) fence = null
      else out.push(line)
      continue
    }
    if (f) { fence = f[1]; continue }
    if (RULE.test(line)) { out.push(''); continue }
    out.push(stripInline(line
      .replace(/^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/, '$1')
      .replace(/^\s{0,3}>\s?/, '')
      .replace(/^(\s*)[-*+]\s+(?=\S)/, '$1• ')))
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Emphasis and links in a piece of text that holds no code span (Telegram forbids code inside bold and the like). */
function emphasisHtml(text) {
  if (text.length > INLINE_MAX) return escapeHtml(text)
  const links = []
  // \u0000 cannot occur in escaped text (cleanText drops it), so the placeholders cannot collide with content.
  const escaped = escapeHtml(text).replace(/\[([^\]\n]{1,300})\]\((https?:\/\/[^\s()]{1,2000})\)/g, (_, label, url) => {
    links.push(`<a href="${url}">${label}</a>`)
    return `\u0000${links.length - 1}\u0000`
  })
  let s = escaped
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '<b>$1</b>')
    .replace(/__(?=\S)(.+?)(?<=\S)__/g, '<b>$1</b>')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '<s>$1</s>')
    .replace(/(?<![\p{L}\p{N}*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\p{L}\p{N}*])/gu, '<i>$1</i>')
    .replace(/(?<![\p{L}\p{N}_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\p{L}\p{N}_])/gu, '<i>$1</i>')
  // Overlapping markers ("**a *b** c*") would give crossing tags, which Telegram rejects with "can't parse
  // entities" and the whole message is lost. Plain text is the safe fallback.
  if (!isBalancedHtml(s)) s = escaped
  return s.replace(/\u0000(\d+)\u0000/g, (_, k) => links[Number(k)])
}

function inlineHtml(line) {
  let out = ''
  let last = 0
  for (const m of line.matchAll(/`([^`\n]+)`/g)) {
    out += emphasisHtml(line.slice(last, m.index)) + `<code>${escapeHtml(m[1])}</code>`
    last = m.index + m[0].length
  }
  return out + emphasisHtml(line.slice(last))
}

/**
 * Agent Markdown as Telegram HTML: code blocks → <pre><code class="language-x">, `code`, **bold**, *italic*,
 * ~~strike~~, [links](https://…) (http and https only), headings bold, > quotes, list bullets, tables without their
 * frame. Everything else is escaped text. The result is always balanced HTML.
 * @param {unknown} md
 */
export function markdownToHtml(md) {
  const lines = cleanText(md).split('\n')
  const tables = tableLines(lines)
  const out = []
  let quoteLines = null
  const flushQuote = () => {
    if (quoteLines && quoteLines.some(l => l.trim())) out.push(`<blockquote>${quoteLines.join('\n')}</blockquote>`)
    quoteLines = null
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const row = tables.get(i)
    if (row !== undefined) {
      flushQuote()
      if (row !== null) out.push(inlineHtml(row))
      continue
    }
    const f = FENCE.exec(line)
    if (f) {
      flushQuote()
      const body = []
      for (i++; i < lines.length; i++) {
        const close = FENCE.exec(lines[i])
        if (close && close[1][0] === f[1][0] && close[1].length >= f[1].length && !close[2]) break
        body.push(lines[i])
      }
      const code = escapeHtml(body.join('\n'))
      if (!code.trim()) continue
      const lang = /^[\w+#.-]{1,24}$/.test(f[2]) ? f[2] : ''
      out.push(lang ? `<pre><code class="language-${lang}">${code}</code></pre>` : `<pre>${code}</pre>`)
      continue
    }
    const q = /^\s{0,3}>\s?(.*)$/.exec(line)
    // Plain text inside quotes: Telegram's rules for entities inside a blockquote are not clear enough to risk a
    // rejected message (which loses the whole message, not just its formatting).
    if (q) { (quoteLines ??= []).push(escapeHtml(stripInline(q[1]))); continue }
    flushQuote()
    const h = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)
    if (h) out.push(h[1] ? `<b>${escapeHtml(stripInline(h[1]))}</b>` : '')
    else if (RULE.test(line)) out.push('')
    else out.push(inlineHtml(line.replace(/^(\s*)[-*+]\s+(?=\S)/, '$1• ')))
  }
  flushQuote()
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

// ---- HTML structure -----------------------------------------------------------------------------------------------

const TOKEN = /<\/?([a-zA-Z][\w-]*)(?:\s[^<>]*)?\/?>|&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[a-zA-Z]{2,8});|[\s\S]/gu

/** Tags, entities and single code points. A cut between tokens never splits a tag, an entity or a surrogate pair. */
function tokenize(html) {
  const out = []
  for (const m of html.matchAll(TOKEN)) {
    const raw = m[0]
    if (m[1]) out.push({ type: raw[1] === '/' ? 'close' : raw.endsWith('/>') ? 'self' : 'open', name: m[1].toLowerCase(), raw })
    else out.push({ type: 'text', name: '', raw })
  }
  return out
}

/** True when every tag is closed in the right order (what Telegram needs to accept the text). */
export function isBalancedHtml(html) {
  const stack = []
  for (const tok of tokenize(String(html ?? ''))) {
    if (tok.type === 'open') stack.push(tok.name)
    else if (tok.type === 'close' && stack.pop() !== tok.name) return false
  }
  return stack.length === 0
}

/** Telegram HTML back to plain text (for .md documents and summaries). */
export function htmlToText(html) {
  const named = { lt: '<', gt: '>', amp: '&', quot: '"' }
  return String(html ?? '')
    .replace(/<\/?[a-zA-Z][^<>]*>/g, '')
    .replace(/&(#\d{1,7}|#[xX][\da-fA-F]{1,6}|[a-zA-Z]{2,8});/g, (m, e) => {
      if (e[0] !== '#') return named[e] ?? m
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : m
    })
}

const closeTags = stack => stack.toReversed().map(s => `</${s.name}>`).join('')
const openTags = stack => stack.map(s => s.raw).join('')

/** One token applied to the open-tag stack. Stacks are never mutated: split candidates keep references to them. */
function applyToken(stack, tok) {
  if (tok.type === 'open') return { stack: [...stack, tok], emit: tok.raw }
  if (tok.type === 'close') {
    const k = stack.findLastIndex(s => s.name === tok.name)
    // A close tag without an opener would make the part invalid; drop it. (Our own HTML never has one.)
    if (k < 0) return { stack, emit: '' }
    return { stack: stack.slice(0, k), emit: closeTags(stack.slice(k + 1)) + tok.raw }
  }
  if (tok.type === 'skip') return { stack, emit: '' }
  return { stack, emit: tok.raw }
}

/** How good a cut right after token j is: 3 paragraph or block end, 2 line end, 1 space, 0 anywhere else. */
function breakPriority(tokens, j) {
  const tok = tokens[j]
  if (tok.type === 'close' && (tok.name === 'pre' || tok.name === 'blockquote')) return 3
  if (tok.raw === '\n') return tokens[j - 1]?.raw === '\n' ? 3 : 2
  if (tok.raw === ' ' || tok.raw === '\t') return 1
  return 0
}

/**
 * Splits Telegram HTML into parts of at most `limit` UTF-16 units each. Every part is valid on its own: tags open at
 * a cut are closed at the end of the part and opened again, with their attributes, at the start of the next one
 * (a <pre> block simply continues). Cuts prefer paragraph ends, then line ends, then spaces, and never split a tag,
 * an entity or a surrogate pair. The visible text of all parts together is exactly the input's.
 * @param {string} html balanced Telegram HTML
 * @param {number} [limit]
 * @returns {string[]}
 */
export function splitHtml(html, limit = TEXT_LIMIT) {
  const src = String(html ?? '')
  if (!src) return []
  if (src.length <= limit) return [src]
  if (!(limit >= 16)) throw new RangeError('splitHtml: limit too small')
  const tokens = tokenize(src)
  const parts = []
  let i = 0
  let stack = []
  while (i < tokens.length) {
    // Deeply nested tags with long attributes could leave no room for text; drop the formatting then.
    if (openTags(stack).length + closeTags(stack).length > limit / 2) stack = []
    let body = openTags(stack)
    let cur = stack
    const candidates = []
    let j = i
    for (; j < tokens.length; j++) {
      const { stack: next, emit } = applyToken(cur, tokens[j])
      if (body.length + emit.length + closeTags(next).length > limit) break
      body += emit
      cur = next
      const prio = breakPriority(tokens, j)
      if (prio) candidates.push({ j: j + 1, body, stack: cur, prio })
    }
    if (j >= tokens.length) {
      if (htmlToText(body).length) parts.push(body + closeTags(cur))
      break
    }
    if (j === i) {
      // Not even one token fits: an opening tag with a huge attribute. Keep its text, lose the tag.
      if (tokens[i].type === 'open' || tokens[i].type === 'self') tokens[i] = { type: 'skip', name: tokens[i].name, raw: '' }
      else stack = []
      continue
    }
    let pick = null
    for (const c of candidates) if (c.body.length >= limit / 2 && (!pick || c.prio >= pick.prio)) pick = c
    pick ??= { j, body, stack: cur }
    if (htmlToText(pick.body).length) parts.push(pick.body + closeTags(pick.stack))
    i = pick.j
    stack = pick.stack
  }
  return parts
}

/** Cuts HTML to one part of at most `limit` units, ending in '…' when something was cut. Stays balanced. */
export function fitHtml(html, limit = TEXT_LIMIT) {
  const src = String(html ?? '')
  if (src.length <= limit) return src
  return (splitHtml(src, limit - 1)[0] ?? '') + '…'
}

// ---- callback_data ------------------------------------------------------------------------------------------------

/**
 * Kinds of cards that carry buttons. The router maps them to its targets; the choices per kind are listed in
 * CHOICES (question choices are `<step>:<action>` so a late tap on an older step is recognised as stale).
 */
export const CB = Object.freeze({
  question: 'q', // cardId = request id; choice `<step>:o<n>` option n (1-based), `<step>:t<n>` toggle, `<step>:next`,
  //                `<step>:back`, `<step>:own` (own answer → ForceReply), `<step>:pc` (rest on the PC)
  approval: 'a', // cardId = request id; choice accept | decline | cancel | note | more | stop
  plan: 'p', //     cardId = request id; choice accept | revise | full
  finished: 'f', // cardId = thread handle (or caller's id) of done/error/limit/info cards; choice reply | full
  receipt: 'r', //  cardId = pending_input id; choice other | discard | recall | ignore | undo | retry
  picker: 'k', //   cardId = pending_input id; choice c<i> (candidate index, 0-based) | new | more | discard
  closed: 'e', //   cardId = pending_input id; choice send | discard  ("closed elsewhere" ask)
  overview: 'o', // cardId = 'ov'; choice h<handle> (show that thread's open card) | show (post the overview)
  takeover: 'w', // cardId = caller's id; choice yes | no
  notice: 'n', //   cardId = caller's id; choice send (edited message: send again)
})

// Kinds are short lowercase words: render uses one letter (CB), other modules may use longer ones (pairing).
const KIND_RE = /^[a-z]{1,8}$/
const PART_RE = /^[A-Za-z0-9_.:-]+$/

/**
 * Builds callback_data. Throws when a part has characters outside [A-Za-z0-9_.:-] or the result is over 64 bytes:
 * both are programming errors (ids are short, choices fixed) and must not reach Telegram, which would reject the
 * whole message with BUTTON_DATA_INVALID.
 * @param {string} kind one of CB
 * @param {string} cardId
 * @param {string} choice
 */
export function encodeCallback(kind, cardId, choice) {
  const k = String(kind ?? '')
  const id = String(cardId ?? '')
  const c = String(choice ?? '')
  if (!KIND_RE.test(k) || !PART_RE.test(id) || !PART_RE.test(c)) {
    throw new TypeError(`callback_data parts must match [A-Za-z0-9_.:-]: ${JSON.stringify([k, id, c])}`)
  }
  const data = `v1|${k}|${id}|${c}`
  if (Buffer.byteLength(data, 'utf8') > CALLBACK_LIMIT) throw new RangeError(`callback_data over ${CALLBACK_LIMIT} bytes: ${data}`)
  return data
}

/**
 * Reads callback_data. Returns null for anything that is not exactly `v1|kind|cardId|choice` within 64 bytes,
 * including data from old bot versions or other programs that used the same bot.
 * @param {unknown} data
 * @returns {{ kind: string, cardId: string, choice: string } | null}
 */
export function decodeCallback(data) {
  if (typeof data !== 'string' || !data || Buffer.byteLength(data, 'utf8') > CALLBACK_LIMIT) return null
  const parts = data.split('|')
  if (parts.length !== 4 || parts[0] !== 'v1') return null
  const [, kind, cardId, choice] = parts
  if (!KIND_RE.test(kind) || !PART_RE.test(cardId) || !PART_RE.test(choice)) return null
  return { kind, cardId, choice }
}

/**
 * Splits a question choice `<step>:<action>` → { step, action, n } (n for o<n>/t<n>), or null. A bare number ("2")
 * reads as option 2 without a step (step null), so a caller that does not track steps still understands it.
 */
export function parseQuestionChoice(choice) {
  const s = String(choice ?? '')
  if (/^\d{1,3}$/.test(s)) return { step: null, action: 'option', n: Number(s) }
  const m = /^(\d{1,3}):(o|t)?(\d{1,3}|next|back|own|pc)$/.exec(s)
  if (!m) return null
  if (m[2]) return /^\d+$/.test(m[3]) ? { step: Number(m[1]), action: m[2] === 'o' ? 'option' : 'toggle', n: Number(m[3]) } : null
  return /^\d+$/.test(m[3]) ? null : { step: Number(m[1]), action: m[3], n: null }
}

// ---- building blocks ----------------------------------------------------------------------------------------------

/** A text as HTML: the template and every value escaped. */
function ht(lang, key, params) {
  return format(escapeHtml(template(lang, key)), params, escapeHtml)
}
function htn(lang, key, n, params = {}) {
  return ht(lang, pluralKey(key, n), { n, ...params })
}

/**
 * Agent names and the colour dot of the identity line (plan K3: Claude coral, Codex blue, Gemini and Antigravity
 * purple, OpenCode green; others a neutral dot, gold stays Void Code's own).
 */
const AGENTS = {
  claudeagent: ['Claude', '🟠'], claude: ['Claude', '🟠'],
  codex: ['Codex', '🔵'],
  gemini: ['Gemini', '🟣'], antigravity: ['Antigravity', '🟣'],
  opencode: ['OpenCode', '🟢'],
  cursor: ['Cursor', '⚪'], grok: ['Grok', '⚪'], fx: ['fx', '⚪'], kiro: ['Kiro', '⚪'], muse: ['Muse', '⚪'], pi: ['Pi', '⚪'],
}

/**
 * Display name and dot for a provider instance id ('claudeAgent', 'codex', …). A custom instance keeps the name the
 * caller passes (`name`), or its id.
 * @param {unknown} provider
 * @param {unknown} [name]
 */
export function agentInfo(provider, name) {
  const known = AGENTS[String(provider ?? '').toLowerCase()]
  const label = cleanLabel(name) || known?.[0] || cleanLabel(provider) || 'Agent'
  return { name: truncate(label, 24), dot: known?.[1] ?? '⚪' }
}

/**
 * @typedef {object} Meter  something that fills up, as a card shows it: the context window or a usage limit
 * @property {'context'|'hours'|'day'|'week'|'month'|'other'} kind
 * @property {number|null} [hours]
 * @property {string|null} [label]
 * @property {number} percent
 * @property {number|null} [resetsAt]
 */

/**
 * What a meter is called, by what it covers: "Kontextfenster", "5-Stunden-Limit", "Wochenlimit", "Monatslimit"
 * (Codex' free plan). short: "Kontext", "5 Std.", "Woche", for a line that holds several.
 * @param {string} lang
 * @param {Meter} meter
 * @param {{ short?: boolean }} [o]
 */
export function limitName(lang, meter, { short = false } = {}) {
  return t(resolveLang(lang), `limit.${short ? 'short.' : ''}${meter.kind}`, { n: meter.hours, name: meter.label })
}

/** A limit's name where its account stands above it: "5 Stunden", "Woche". */
export function windowName(lang, meter) {
  return meter.kind === 'hours' ? tn(resolveLang(lang), 'limit.window', meter.hours) : limitName(lang, meter, { short: true })
}

/** From this age on a reading of the limits is no longer judged, only shown with its time. */
export const LIMITS_OLD_MS = 60 * 60_000

/**
 * The limits as /status lists them, in the picture and in the text: a block per account, and one per group where the
 * provider meters groups apart ("Antigravity · Gemini"). Limits that have started anew since the reading are left out.
 * @param {import('./limits.mjs').Account[]} [accounts]
 * @param {number} now
 * @returns {{ driver: string, title: string, checkedAt: number|null, old: boolean, windows: import('./limits.mjs').Window[] }[]}
 */
export function limitBlocks(accounts, now) {
  const blocks = []
  for (const a of accounts ?? []) {
    const windows = a.windows.filter(w => !w.resetsAt || w.resetsAt > now)
    for (const group of new Set(windows.map(w => w.group ?? null))) {
      blocks.push({
        driver: a.driver,
        title: [a.provider, a.account, group].filter(Boolean).join(' · '),
        checkedAt: a.checkedAt,
        old: !a.checkedAt || now - a.checkedAt > LIMITS_OLD_MS,
        windows: windows.filter(w => (w.group ?? null) === group),
      })
    }
  }
  return blocks
}

/** How close a meter is to its end: null, 'high' from 80 %, 'full' from 95 %. */
export function meterLevel(meter) {
  return meter.percent >= 95 ? 'full' : meter.percent >= 80 ? 'high' : null
}

/** Number and percent sign: '84 %', '84%' in English. */
export const percentText = (lang, percent) => t(resolveLang(lang), 'limit.percent', { n: percent })

/** A count with its thousands apart: '12.904', '12,904' in English. */
export const countText = (lang, n) => new Intl.NumberFormat(resolveLang(lang) === 'en' ? 'en-US' : 'de-DE', { useGrouping: 'always' }).format(n)

/** The lines a run changed: ['+197', '−87']; a side with none is left out. */
export function linesText(lang, { additions = 0, deletions = 0 }) {
  return [additions > 0 ? `+${countText(lang, additions)}` : '', deletions > 0 ? `−${countText(lang, deletions)}` : '']
}

/** When a limit starts anew: 'neu 23:40' today, 'neu Mi 09:00' within the week, else 'neu 09.01. 09:00'. */
export function resetText(at, now, { lang, timeZone } = {}) {
  const d = toDate(at)
  if (!d) return ''
  const l = resolveLang(lang)
  const day = x => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(x)
  const locale = l === 'en' ? 'en-US' : 'de-DE'
  // A week from now is the same weekday as today: that needs the date.
  const days = Math.round((Date.parse(day(d)) - Date.parse(day(now))) / 86_400_000)
  const date = days === 0 ? '' : days > 0 && days < 7
    ? new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone }).format(d).replace(/\.$/, '')
    : new Intl.DateTimeFormat(locale, { day: l === 'en' ? 'numeric' : '2-digit', month: l === 'en' ? 'short' : '2-digit', timeZone }).format(d)
  return t(l, 'limit.reset', { time: [date, formatTime(d, { timeZone })].filter(Boolean).join(' ') })
}

/**
 * @typedef {object} ThreadRef what a card says about its thread
 * @property {string} [provider] providerInstanceId ('claudeAgent', 'codex', …)
 * @property {string} [agent] display name override (custom providers)
 * @property {string} [model] shown in the topic view instead of project › title
 * @property {string} [project] project title
 * @property {string} [title] thread title
 * @property {string} [handle] two-character handle like 'K7' (without #)
 * @property {number|null} [topicId] forum topic, null in the flat view (render does not use it; outbox does)
 */

// What T3 calls the project of threads without one, and the app's own name: neither tells the reader anything.
const NO_PROJECT = /^(no project|void code)$/i

/** A project's title as the chat shows it: '' when there is none worth naming. */
export function projectName(name) {
  const s = cleanLabel(publicText(name))
  return NO_PROJECT.test(s) ? '' : s
}

/** A thread's title as the chat shows it. A title is often the user's first message, so it can hold a password. */
export function titleText(thread) {
  return cleanLabel(publicText(thread?.title))
}

/** The handle if it looks like one, else ''. Handles come from the store alphabet; anything else is not shown. */
export function validHandle(handle) {
  const h = String(handle ?? '').trim().replace(/^#/, '').toUpperCase()
  return /^[A-Z0-9]{2,4}$/.test(h) ? h : ''
}

/**
 * Line 1: `🟠 <b>Claude</b> · Webshop › Login-Refactor` (flat) or `🟠 <b>Claude</b> · Opus` (topic view, where the
 * topic already names the thread).
 * @param {ThreadRef} [thread]
 * @param {'flat'|'topic'} [view]
 */
export function identityLine(thread = {}, view = 'flat') {
  const { name, dot } = agentInfo(thread.provider, thread.agent)
  const head = `${dot} <b>${escapeHtml(name)}</b>`
  if (view === 'topic') {
    const model = truncate(thread.model, 32)
    return model ? `${head} · ${escapeHtml(model)}` : head
  }
  const where = [truncate(projectName(thread.project), 28), truncate(titleText(thread), 48)].filter(Boolean)
  return where.length ? `${head} · ${where.map(escapeHtml).join(' › ')}` : head
}

/**
 * The footer `#K7`: in the flat view on every message, in the topic view only on cards (plan K5). Telegram shows it
 * as a hashtag, so one tap lists every message of the thread.
 * @param {ThreadRef} [thread]
 * @param {{ view?: 'flat'|'topic', isCard?: boolean }} [opts]
 */
export function footerLine(thread, { view = 'flat', isCard = false } = {}) {
  const h = validHandle(thread?.handle)
  if (!h || (view === 'topic' && !isCard)) return ''
  return `#${h}`
}

/**
 * The last line of a card: who it is. `🟠 Claude · Webshop · #K7` (flat) or `🟠 Claude · Opus · #K7` (topic view,
 * #K7 only on cards). A finished run adds how long it took. Too long for one line: the project gives way.
 * @param {ThreadRef} [thread]
 * @param {{ view?: 'flat'|'topic', isCard?: boolean, duration?: string }} [opts] duration: plain text, shown in the
 *   flat view only
 */
export function metaLine(thread = {}, { view = 'flat', isCard = false, duration = '' } = {}) {
  const { name, dot } = agentInfo(thread?.provider, thread?.agent)
  const topic = view === 'topic'
  const where = topic ? truncate(thread?.model, 32) : truncate(projectName(thread?.project), 28)
  const tail = footerLine(thread, { view, isCard })
  const extras = [{ text: where, drop: 1, min: 8 }]
  if (!topic) extras.push({ text: duration })
  const fitted = fitLine({ icon: dot, title: name, extras, tail })
  return [`${dot} ${escapeHtml(fitted.title)}`, ...fitted.extras.map(escapeHtml), tail].filter(Boolean).join(' · ')
}

/** What line 1 calls a thread: its title, else #K7, else the agent's name. Plain text. */
export function threadName(thread = {}) {
  const h = validHandle(thread?.handle)
  return truncate(titleText(thread), 48) || (h ? `#${h}` : '') || agentInfo(thread?.provider, thread?.agent).name
}

/**
 * Line 1 of a card: the thread, and after it a word on what is going on where the content does not say it:
 * `✅ <b>Login-Refactor</b>`, `❓ <b>Login-Refactor</b> · 2 von 3`. The title gives way, the words stay. In the topic
 * view the topic names the thread already, so only what happened: `✅ Fertig · 12 min`.
 * @param {ThreadRef} thread
 * @param {'flat'|'topic'} view
 * @param {string} icon
 * @param {{ add?: string[], short?: string, topicAdd?: string[] }} words plain texts: `add` after the title (flat),
 *   `short` and `topicAdd` in the topic view
 */
function headLine(thread, view, icon, { add = [], short = '', topicAdd = [] } = {}) {
  if (view === 'topic') return [`${icon} ${escapeHtml(short)}`, ...topicAdd.filter(Boolean).map(escapeHtml)].join(' · ')
  const fitted = fitLine({ icon, title: threadName(thread), bold: true, extras: add.map(text => ({ text })) })
  return [`${icon} <b>${escapeHtml(fitted.title)}</b>`, ...fitted.extras.map(escapeHtml)].join(' · ')
}

/** One thread of a list: `🟠 Login-Refactor · 18 min · #K7`, cut to one phone line. */
function listLine(thread, extra = '') {
  const { name, dot } = agentInfo(thread?.provider, thread?.agent)
  const h = validHandle(thread?.handle)
  const tail = h ? `#${h}` : ''
  const fitted = fitLine({ icon: dot, title: truncate(titleText(thread), 48) || name, extras: [{ text: extra }], tail })
  return escapeHtml([`${dot} ${fitted.title}`, ...fitted.extras, tail].filter(Boolean).join(' · '))
}

/**
 * D1: the silent card of a running thread while the user is away, edited as it goes (edits never ring).
 * "▶ <b>Login-Refactor</b> · 13 min", where the agent keeps a task list "▰▰▰▱▱ Schritt 3 von 5" and the
 * tasks (✓ done, ▸ current, ◦ open), the meta line, and [■ Stopp] [📋 Übersicht].
 * @param {{ lang?: string, thread: ThreadRef, startedAt?: number, now: number, view?: 'flat'|'topic',
 *   steps?: { text: string, status: 'pending'|'running'|'completed' }[]|null, stepTexts?: boolean }} o
 *   stepTexts false: only how far the list is, not what is on it
 */
export function liveCard(o) {
  const lang = resolveLang(o.lang)
  const view = o.view ?? 'flat'
  const running = [Number.isFinite(o.startedAt) ? formatDuration(o.now - o.startedAt, lang) : '']
  const head = [headLine(o.thread, view, '▶', { add: running, short: t(lang, 'intent.running'), topicAdd: running })]
  const body = []
  const steps = (Array.isArray(o.steps) ? o.steps : []).filter(s => cleanLabel(s?.text))
  if (steps.length) {
    const total = steps.length
    const done = steps.filter(s => s.status === 'completed').length
    let current = steps.findIndex(s => s.status === 'running')
    if (current < 0) current = steps.findIndex(s => s.status !== 'completed')
    const filled = Math.round((done / total) * LIVE_BAR)
    const bar = '▰'.repeat(filled) + '▱'.repeat(LIVE_BAR - filled)
    head.push(`${bar} ${current < 0 ? ht(lang, 'lv.allDone', { total }) : ht(lang, 'lv.step', { n: current + 1, total })}`)
    // At most LIVE_STEPS lines: the last finished ones before the current step, then what comes next.
    let from = 0
    if (total > LIVE_STEPS) from = Math.max(0, Math.min((current < 0 ? total : current) - 2, total - LIVE_STEPS))
    const shown = steps.slice(from, from + LIVE_STEPS)
    const lines = []
    if (from > 0) lines.push(escapeHtml(tn(lang, 'lv.earlier', from)))
    shown.forEach((s, i) => {
      const text = escapeHtml(truncate(publicText(s.text), 60))
      if (from + i === current) lines.push(`▸ <b>${text}</b>`)
      else lines.push(`${s.status === 'completed' ? '✓' : '◦'} ${text}`)
    })
    const after = total - from - shown.length
    if (after > 0) lines.push(escapeHtml(tn(lang, 'o.more', after)))
    if (o.stepTexts !== false) body.push(lines.join('\n'))
  }
  const h = validHandle(o.thread?.handle)
  const row = []
  if (h) row.push(button(t(lang, 'b.stop'), encodeCallback(CB.overview, 'ov', `s${h}`)))
  row.push(button(`📋 ${t(lang, 'b.overview')}`, encodeCallback(CB.overview, 'ov', 'show')))
  return assemble({ head, body, foot: [metaLine(o.thread, { view, isCard: true })], rows: [row], loud: false })
}

/**
 * The pinned line at the top of the chat: who the next message goes to. Pinned once and only edited afterwards
 * (edits never ring). [⇄ Wechseln] lists threads to write to instead. The thread comes first: Telegram's pin bar
 * shows one line, and its button covers the end of it.
 * @param {{ lang?: string, thread?: ThreadRef|null }} [o]
 */
export function pinBar({ lang: l, thread = null } = {}) {
  const lang = resolveLang(l)
  const head = [`✍️ ${ht(lang, 'pb.none')}`]
  if (thread) {
    const proj = truncate(projectName(thread.project), 28)
    head[0] = `✍️ ${agentInfo(thread.provider, thread.agent).dot} <b>${escapeHtml(threadName(thread))}</b>${proj ? ` · ${escapeHtml(proj)}` : ''}`
    head.push(ht(lang, 'pb.to'))
  }
  return assemble({ head, rows: [[button(t(lang, 'b.switch'), encodeCallback(CB.overview, 'ov', 'switch'))]], loud: false })
}

/**
 * "An wen willst du schreiben?" with one button per recent thread (choice w<handle>); the current one is ticked.
 * @param {{ lang?: string, threads?: ThreadRef[], current?: string|null }} [o] current: the handle written to now
 */
export function switchList({ lang: l, threads = [], current = null } = {}) {
  const lang = resolveLang(l)
  const rows = threads
    .filter(th => validHandle(th?.handle))
    .slice(0, 8)
    .map(th => {
      const h = validHandle(th.handle)
      const mark = current && h === validHandle(current) ? '✓ ' : ''
      return [button(`${mark}${threadLabel(th, { dot: true, project: true, titleMax: 28 })}`, encodeCallback(CB.overview, 'ov', `w${h}`))]
    })
  return assemble({ head: [`✍️ ${ht(lang, 'pb.pick')}`], rows, loud: false })
}

/** A thread named in running text: `#K7 Login-Refactor`, with the dot and project when asked for. Plain text. */
export function threadLabel(thread = {}, { dot = false, project = false, titleMax = 40 } = {}) {
  const h = validHandle(thread.handle)
  const title = truncate(titleText(thread), titleMax)
  const parts = []
  if (dot) parts.push(agentInfo(thread.provider, thread.agent).dot)
  if (h) parts.push(`#${h}`)
  if (title) parts.push(title)
  if (!h && !title) parts.push(agentInfo(thread.provider, thread.agent).name)
  let label = parts.join(' ')
  const proj = project ? truncate(projectName(thread.project), 24) : ''
  if (proj) label += ` · ${proj}`
  return label
}

/**
 * A time of day like 14:32 in the given (or the system's) time zone.
 * @param {number|string|Date} at
 * @param {{ timeZone?: string }} [opts]
 */
export function formatTime(at, { timeZone } = {}) {
  const d = toDate(at)
  if (!d) return ''
  return new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(d)
}

/** A point in time relative to `now`: '16:00' today, 'morgen 07:00', else '09.12. 16:00' / 'Dec 9, 16:00'. */
export function formatWhen(at, now, { lang, timeZone } = {}) {
  const d = toDate(at)
  const n = toDate(now) ?? new Date()
  if (!d) return ''
  const l = resolveLang(lang)
  const day = x => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(x)
  const time = formatTime(d, { timeZone })
  if (day(d) === day(n)) return time
  if (day(d) === day(new Date(n.getTime() + 86_400_000))) return t(l, 'time.tomorrow', { time })
  const date = new Intl.DateTimeFormat(l === 'en' ? 'en-US' : 'de-DE', { day: l === 'en' ? 'numeric' : '2-digit', month: l === 'en' ? 'short' : '2-digit', timeZone }).format(d)
  return l === 'en' ? `${date}, ${time}` : `${date} ${time}`
}

/** A run's duration: '< 1 min', '12 min', '1 h 5 min'. */
export function formatDuration(ms, lang) {
  const l = resolveLang(lang)
  const m = Math.floor(Math.max(0, Number(ms) || 0) / 60_000)
  if (m < 1) return t(l, 'dur.lt1')
  if (m < 60) return t(l, 'dur.min', { m })
  const h = Math.floor(m / 60)
  return m % 60 ? t(l, 'dur.hmin', { h, m: m % 60 }) : t(l, 'dur.h', { h })
}

function toDate(at) {
  if (at === null || at === undefined || at === '') return null
  const d = at instanceof Date ? at : new Date(typeof at === 'number' ? at : String(at))
  return Number.isNaN(d.getTime()) ? null : d
}

/** An inline button; style is one of 'success' (green), 'danger' (red), 'primary' (blue) (Bot API 9.4). */
function button(text, data, style) {
  const b = { text: truncate(text, BUTTON_LABEL_MAX) || '·', callback_data: data }
  if (style) b.style = style
  return b
}

function chunk(list, size) {
  const rows = []
  for (let k = 0; k < list.length; k += size) rows.push(list.slice(k, k + size))
  return rows
}

/**
 * Puts a message together: head lines, body lines (cut to fit if needed, never the rest), notes about the body and
 * the footer. null/false lines are left out; '' is a blank line; blank lines never pile up. A footer under content
 * gets one blank line before it.
 */
function assemble(parts) {
  return compose(parts).msg
}

/** assemble() plus whether the body had to be cut, for the card where that decides what may be offered. */
function compose({ head = [], body = [], notes = [], foot = [], rows = [], loud = false, limit = TEXT_LIMIT }) {
  // '' entries are blank lines we add; they are dropped at the start, at the end and after another blank line.
  // Content lines are never touched (a command in <pre> keeps its own blank lines).
  const kept = []
  const footer = body.some(Boolean) || notes.some(Boolean) ? ['', ...foot] : foot
  for (const [part, list] of [['h', head], ['b', body], ['n', notes], ['f', footer]]) {
    for (const line of list) {
      if (line === null || line === undefined || line === false) continue
      const s = String(line)
      if (s === '' && (!kept.length || kept.at(-1).s === '')) continue
      kept.push({ part, s })
    }
  }
  while (kept.length && kept.at(-1).s === '') kept.pop()
  const textOf = items => items.map(x => x.s).join('\n')
  const bodyItems = kept.filter(x => x.part === 'b')
  const bodyText = textOf(bodyItems)
  const budget = limit - (textOf(kept).length - bodyText.length)
  let cut = false
  if (bodyText.length > budget && bodyItems.length) {
    cut = true
    kept.splice(kept.indexOf(bodyItems[0]), bodyItems.length, { part: 'b', s: fitHtml(bodyText, Math.max(32, budget)) })
  }
  let text = textOf(kept).trim() || '…'
  if (text.length > limit) {
    cut = true
    text = fitHtml(text, limit)
  }
  const msg = { text, parse_mode: 'HTML', disable_notification: !loud }
  const keyboard = rows.filter(r => Array.isArray(r) && r.length)
  if (keyboard.length) msg.reply_markup = { inline_keyboard: keyboard }
  return { msg, cut }
}

/**
 * Splits plain text into a lead of one or two whole sentences (at most LEAD_MAX characters) and the rest. A text
 * that is short anyway stays whole. When even the first sentence is too long, the lead ends at a word with "…" and
 * the rest goes on from there.
 * @param {string} plain
 * @returns {{ lead: string, rest: string }}
 */
export function splitLead(plain) {
  const text = String(plain ?? '').trim()
  if (text.length <= LEAD_MAX + LEAD_SLACK) return { lead: text, rest: '' }
  const ends = []
  const re = /[.!?…]["“”'’»«)\]]*(?=\s)|\n/g
  for (let m; (m = re.exec(text)) && m.index < LEAD_MAX;) ends.push(m[0] === '\n' ? m.index : m.index + m[0].length)
  let cut = 0
  let sentences = 0
  for (const end of ends) {
    if (end > LEAD_MAX) break
    if (text.slice(cut, end).trim()) sentences++
    cut = end
    // Two sentences, or a short line (a heading) and what follows, as long as the lead stays short.
    if (sentences >= 2 && cut >= LEAD_SHORT) break
  }
  if (!cut || !text.slice(0, cut).trim()) {
    const words = text.slice(0, LEAD_MAX)
    const space = words.lastIndexOf(' ')
    const at = space > LEAD_MAX / 2 ? space : LEAD_MAX
    return { lead: `${text.slice(0, at).trimEnd()} …`, rest: `… ${text.slice(at).trimStart()}` }
  }
  const rest = text.slice(cut).trim()
  if (rest.length <= LEAD_SLACK) return { lead: text, rest: '' }
  return { lead: text.slice(0, cut).trim(), rest }
}

/** splitLead() for Markdown that never ends the lead inside a table: the table goes into the rest as a whole. */
function leadAndRest(md) {
  const plain = stripMarkdown(md)
  const split = splitLead(plain)
  if (!split.rest) return split
  const lines = md.split('\n')
  const [table] = tablesOf(lines)
  if (!table) return split
  const before = stripMarkdown(lines.slice(0, table.start).join('\n'))
  // An answer that starts with its table has no lead.
  if (!before) return { lead: '', rest: plain }
  const { lead, rest } = splitLead(before)
  return { lead, rest: [rest, stripMarkdown(lines.slice(table.start).join('\n'))].filter(Boolean).join('\n\n') }
}

/**
 * Body text from agent Markdown at a detail level: a lead of one or two sentences, the rest folded into an
 * expandable quote in the same message. 'full' shows the formatted text when it fits. Returns the HTML and whether
 * something was left out (then the card offers "📄 Ganze Antwort").
 */
function detailBody(markdown, detail, { fullMax = FULL_BODY_MAX, restMax = REST_MAX } = {}) {
  const md = cleanText(markdown).trim()
  // 'hint' keeps the content on the PC, so there is no "📄 Ganze Antwort" either: that would undo the setting.
  if (!md || detail === 'hint') return { html: '', clipped: false }
  if (detail === 'full') {
    // Markdown three times the card's room will not fit as HTML either; skip the conversion.
    const full = md.length <= fullMax * 3 ? markdownToHtml(md) : ''
    if (full && full.length <= fullMax) return { html: full, clipped: false }
  }
  const { lead, rest } = leadAndRest(md.slice(0, SUMMARY_SOURCE_MAX))
  let clipped = md.length > SUMMARY_SOURCE_MAX
  const parts = lead ? [escapeHtml(lead)] : []
  if (rest) {
    // Plain text inside the quote on purpose: Telegram does not allow every entity inside a blockquote.
    const r = escapeClip(rest, restMax)
    clipped ||= r.clipped
    parts.push(`<blockquote expandable>${r.html}</blockquote>`)
  }
  return { html: parts.join('\n'), clipped }
}

const isRecommended = opt => /\((?:empfohlen|recommended)\)/i.test(cleanText(opt?.label))

function answerText(lang, answer) {
  const s = cleanLabel(publicText(Array.isArray(answer) ? answer.map(cleanLabel).filter(Boolean).join(', ') : answer))
  return s ? quote(lang, truncate(s, 60)) : ''
}

// ---- cards: requests ----------------------------------------------------------------------------------------------

/**
 * @typedef {object} Question one question of a T3 user_input request (UserInputQuestion)
 * @property {string} [id]
 * @property {string} [header]
 * @property {string} question
 * @property {{ label: string, description?: string, value?: string }[]} [options]
 * @property {boolean} [multiSelect]
 * @property {number} [minSelections]
 * @property {boolean} [allowCustomAnswer]
 */

/** A question with its texts as they may leave the PC; the options keep their values, which are what is sent back. */
function publicQuestion(q) {
  return {
    ...q,
    header: publicText(q.header),
    question: publicText(q.question),
    options: (Array.isArray(q.options) ? q.options : []).filter(Boolean)
      .map(o => ({ ...o, label: publicText(o.label ?? o.value), description: publicText(o.description) })),
  }
}

/**
 * A question card (rings by default). With several questions it is a step card that is edited in place: the
 * current step, earlier answers as ✓ lines, ‹ Zurück / Weiter ›, and "Rest am PC" (plan 4.3).
 * Multi-select steps show toggles ☐/☑ and send with Weiter ›/Senden.
 * @param {object} o
 * @param {string} [o.lang]
 * @param {ThreadRef} o.thread
 * @param {string} o.cardId request id used in callback_data
 * @param {Question[]} o.questions
 * @param {number} [o.step] current question (0-based)
 * @param {Array<string|string[]|undefined>} [o.answers] answers given so far, by step
 * @param {number[]} [o.selected] toggled options of the current multi-select step (1-based)
 * @param {boolean} [o.allowCustom] own answer allowed (default: question.allowCustomAnswer !== false)
 * @param {'flat'|'topic'} [o.view]
 * @param {boolean} [o.loud]
 */
export function questionCard(o) {
  const lang = resolveLang(o.lang)
  const questions = Array.isArray(o.questions) && o.questions.length ? o.questions : [{ question: '' }]
  const total = questions.length
  const step = Math.min(Math.max(0, Math.trunc(Number(o.step) || 0)), total - 1)
  const q = publicQuestion(questions[step] ?? {})
  const options = Array.isArray(q.options) ? q.options.filter(Boolean) : []
  const multi = q.multiSelect === true && options.length > 0
  const selected = new Set((o.selected ?? []).map(Number))
  const allowCustom = o.allowCustom ?? q.allowCustomAnswer !== false
  const view = o.view ?? 'flat'
  const id = o.cardId
  const cb = action => encodeCallback(CB.question, id, `${step}:${action}`)

  const head = headLine(o.thread, view, '❓', {
    add: total > 1 ? [t(lang, 'sx.step', { n: step + 1, total })] : [],
    short: total > 1 ? t(lang, 'intent.questionStep', { n: step + 1, total }) : t(lang, 'intent.question'),
  })

  const body = []
  const text = cleanText(q.question).trim() || cleanLabel(q.header)
  if (text) body.push(escapeClip(text, QUESTION_MAX).html)
  // How many may be picked: from two required answers on, that line says it all.
  const minimum = Math.trunc(Number(q.minSelections) || 0)
  if (multi) body.push(minimum > 1 ? ht(lang, 'q.minSelect', { n: minimum }) : ht(lang, 'q.multi'))
  const shown = options.slice(0, OPTIONS_SHOWN)
  const labelOf = opt => cleanLabel(opt?.label ?? opt?.value ?? '')
  // The answers sit on the buttons. What a button cannot show (a long label, a description) is listed under the
  // question as well, folded away: Telegram cuts button texts on phones after about 30 characters.
  if (shown.some(opt => labelOf(opt).length > BUTTON_FITS || cleanLabel(opt.description))) {
    const optionLines = (labelMax, withDesc) => shown.map(opt => {
      const desc = withDesc ? cleanLabel(opt.description) : ''
      return `• ${escapeClip(labelOf(opt), labelMax).html}${desc ? ` – ${escapeClip(desc, OPTION_DESC_MAX).html}` : ''}`
    })
    let lines = optionLines(OPTION_LABEL_MAX, true)
    if (lines.join('\n').length > OPTIONS_BLOCK_MAX) lines = optionLines(OPTION_LABEL_MAX, false)
    if (lines.join('\n').length > OPTIONS_BLOCK_MAX) lines = optionLines(Math.floor(OPTIONS_BLOCK_MAX / Math.max(1, shown.length)) - 8, false)
    body.push(`<blockquote expandable>${lines.join('\n')}</blockquote>`)
  }
  if (options.length > shown.length) body.push(htn(lang, 'q.moreOptions', options.length - shown.length))
  // Earlier answers of a long form: the last five are enough to see where one is.
  for (let k = Math.max(0, step - 5); k < step; k++) {
    const a = answerText(lang, o.answers?.[k])
    if (a) body.push(`✓ ${ht(lang, 'q.prev', { n: k + 1, answer: a })}`)
  }
  if (allowCustom && !options.length) body.push(ht(lang, 'q.textOnly'))

  // Short answers share a row ("Ja" "Nein"), longer ones get a row each so the text stays readable.
  const longest = Math.max(0, ...shown.map(opt => labelOf(opt).length + (multi ? 2 : 0)))
  const perRow = longest <= 7 ? 3 : longest <= 15 ? 2 : 1
  const rows = []
  if (multi) {
    rows.push(...chunk(shown.map((opt, k) => button(`${selected.has(k + 1) ? '☑' : '☐'} ${labelOf(opt) || k + 1}`, cb(`t${k + 1}`))), perRow))
  } else {
    rows.push(...chunk(shown.map((opt, k) => button(labelOf(opt) || String(k + 1), cb(`o${k + 1}`), isRecommended(opt) ? 'primary' : undefined)), perRow))
  }
  const others = []
  if (step > 0) others.push(button(t(lang, 'b.back'), cb('back')))
  if (multi) others.push(button(t(lang, step === total - 1 ? 'b.send' : 'b.next'), cb('next'), 'primary'))
  if (allowCustom) others.push(button(t(lang, 'b.own'), cb('own')))
  if (total > 1) others.push(button(t(lang, 'b.restPc'), cb('pc')))
  rows.push(...chunk(others, 2))

  return assemble({
    head: [head],
    body,
    foot: [metaLine(o.thread, { view, isCard: true })],
    rows,
    loud: o.loud ?? true,
  })
}

/** What an approval asks for, secrets hidden. The caller did that already; anything found here also keeps Allow off. */
function redactedApproval(o) {
  let redacted = o.redacted === true
  const red = value => {
    if (value === null || value === undefined || value === '') return value
    const r = safeRedact(value)
    redacted ||= r.redacted
    return r.text
  }
  const texts = { command: red(o.command), prompt: red(o.prompt), cwd: red(o.cwd), reason: red(o.reason), appName: red(o.appName) }
  const files = Array.isArray(o.files) ? o.files.map(f => (f ? { ...f, path: red(f.path) } : f)) : o.files
  return { ...o, ...texts, files, redacted }
}

const DEFAULT_DECISIONS = Object.freeze(['cancel', 'decline', 'acceptForSession', 'accept'])

/**
 * An approval card (rings by default). Per decision F2 the phone only ever offers "Einmal erlauben" (accept),
 * "Ablehnen" (decline, or cancel when the request has no decline) and "Ablehnen + Notiz" (decline with feedback,
 * only when the provider supports feedback). acceptForSession and acceptAlways are never offered.
 *
 * Allow appears only when everything that is asked for is visible on the card: a redacted or hidden-character
 * command, anything cut (command, file list, prompt, folder, reason, the asking tool's name, or all of them together
 * because the message would be too long), or a request without any details leave only Ablehnen (plan 4.3, 8.4).
 * "🔎 Mehr zeigen" (choice 'more') sends the whole content (approvalDetails); after that the caller may render the
 * card again with shownInFull to offer Allow. Redacted or hidden-character content never gets Allow.
 * @param {object} o
 * @param {string} [o.lang]
 * @param {ThreadRef} o.thread
 * @param {string} o.cardId
 * @param {string} [o.requestKind] command | file-change | file-read | permission | mcp-elicitation | dynamic_tool_call
 * @param {string} [o.command]
 * @param {string} [o.cwd]
 * @param {string} [o.reason]
 * @param {string} [o.prompt] the request's own text (permission, tool question); shown as a quote
 * @param {{ path: string, added?: number, removed?: number }[]} [o.files]
 * @param {string} [o.appName] tool or MCP server that asks
 * @param {{ decision: string }[]} [o.options] decisions the request allows (T3 approval options)
 * @param {boolean} [o.supportsFeedback] the live approval accepts a note with decline
 * @param {boolean} [o.redacted] the redactor removed secrets from the content
 * @param {boolean} [o.pcOnly] the first card of this request could not offer Allow, so no later one does
 * @param {'full'|'summary'|'hint'} [o.detail] 'hint' = "Freigabe nötig in #Q4 – am PC entscheiden" with Ablehnen only
 * @param {boolean} [o.fullAccess] the thread runs in full-access mode (warning line)
 * @param {boolean} [o.shownInFull] the whole content was already sent (approvalDetails)
 * @param {boolean} [o.repeat] re-sent because a typed "ja" cannot approve (plan K6)
 * @param {boolean} [o.canStop] show ■ Stopp (default true)
 * @param {'flat'|'topic'} [o.view]
 * @param {boolean} [o.loud]
 */
export function approvalCard(input) {
  const o = redactedApproval(input)
  const lang = resolveLang(o.lang)
  const view = o.view ?? 'flat'
  const cb = choice => encodeCallback(CB.approval, o.cardId, choice)
  const decisions = Array.isArray(o.options) && o.options.length ? o.options.map(x => x?.decision) : DEFAULT_DECISIONS
  const canAccept = decisions.includes('accept')
  const deny = decisions.includes('decline') ? 'decline' : decisions.includes('cancel') ? 'cancel' : null
  const foot = [metaLine(o.thread, { view, isCard: true })]

  if (o.detail === 'hint') {
    const h = validHandle(o.thread?.handle)
    return assemble({
      head: [`🔐 ${h ? ht(lang, 'a.hint', { handle: h }) : ht(lang, 'a.hintNoHandle')}`],
      foot: view === 'topic' ? foot : [],
      rows: deny ? [[button(t(lang, 'b.deny'), cb(deny), 'danger')]] : [],
      loud: o.loud ?? true,
    })
  }

  const known = ['command', 'file-change', 'file-read', 'permission', 'mcp-elicitation', 'dynamic_tool_call']
  const kind = known.includes(o.requestKind) ? o.requestKind : cleanText(o.command).trim() ? 'command' : 'other'
  const app = truncate(o.appName, 32)
  const head = headLine(o.thread, view, '🔐', { short: t(lang, 'intent.approval') })

  const body = [ht(lang, `a.ask.${kind}`)]
  if (app) body.push(escapeHtml(app))
  if (o.repeat) body.push(ht(lang, 'a.buttonsOnly'))
  let truncated = app !== cleanLabel(o.appName)
  const hidden = [o.command, o.prompt, o.cwd, o.reason, o.appName, ...(Array.isArray(o.files) ? o.files.map(f => f?.path) : [])].some(hasHiddenChars)
  let hasContent = false
  const command = revealHiddenChars(o.command).trim()
  if (command) {
    hasContent = true
    const lines = command.split('\n')
    const firstLines = lines.length > COMMAND_LINES ? lines.slice(0, COMMAND_LINES).join('\n') : command
    const c = escapeClip(firstLines, COMMAND_MAX)
    truncated ||= c.clipped || lines.length > COMMAND_LINES
    body.push(`<pre>${c.html}${lines.length > COMMAND_LINES && !c.clipped ? '\n…' : ''}</pre>`)
  }
  const files = Array.isArray(o.files) ? o.files.filter(f => f && cleanText(f.path).trim()) : []
  if (files.length) {
    hasContent = true
    for (const f of files.slice(0, FILES_SHOWN)) {
      const p = escapeClip(revealHiddenChars(f.path).trim(), 200)
      truncated ||= p.clipped
      const counts = [Number.isFinite(f.added) ? `+${f.added}` : '', Number.isFinite(f.removed) ? `−${f.removed}` : ''].filter(Boolean).join(' ')
      body.push(`<code>${p.html}</code>${counts ? ` · ${counts}` : ''}`)
    }
    if (files.length > FILES_SHOWN) {
      truncated = true
      body.push(htn(lang, 'a.moreFiles', files.length - FILES_SHOWN))
    }
  }
  const prompt = revealHiddenChars(o.prompt).trim()
  if (prompt && prompt !== command) {
    hasContent = true
    const p = escapeClip(prompt, 1200)
    truncated ||= p.clipped
    body.push(`<blockquote>${p.html}</blockquote>`)
  }
  const cwd = revealHiddenChars(o.cwd).trim()
  if (cwd) {
    const p = escapeClip(cwd, 300)
    truncated ||= p.clipped
    body.push(`${ht(lang, 'a.in')} <code>${p.html}</code>`)
  }
  const reason = revealHiddenChars(o.reason).trim()
  if (reason) {
    const p = escapeClip(reason, REASON_MAX)
    truncated ||= p.clipped
    body.push(`${ht(lang, 'a.reason')}: ${quote(lang, p.html)}`)
  }

  const redacted = o.redacted === true
  const card = cut => {
    const needsFull = cut && !o.shownInFull
    const denyOnly = redacted || hidden || needsFull || !hasContent || o.pcOnly === true
    // Notes, not body: what is said about the content must survive when the content is cut.
    const notes = []
    if (o.fullAccess) notes.push(`⚠ ${ht(lang, 'a.fullAccess')}`)
    if (redacted) notes.push(ht(lang, 'a.secret'))
    else if (hidden) notes.push(ht(lang, 'a.hidden'))
    else if (needsFull) notes.push(ht(lang, 'a.tooLong'))
    else if (!hasContent) notes.push(ht(lang, 'a.noDetails'))
    else if (o.pcOnly) notes.push(ht(lang, 'a.pcOnly'))

    const row1 = []
    if (canAccept && !denyOnly) row1.push(button(t(lang, 'b.allowOnce'), cb('accept'), 'success'))
    if (deny) row1.push(button(t(lang, 'b.deny'), cb(deny), 'danger'))
    const others = []
    if (!denyOnly && deny === 'decline' && o.supportsFeedback === true) others.push(button(t(lang, 'b.denyNote'), cb('note')))
    if (cut && !redacted && !o.shownInFull) others.push(button(t(lang, 'b.more'), cb('more')))
    if (o.canStop !== false) others.push(button(t(lang, 'b.stop'), cb('stop')))
    return compose({ head: [head], body, notes, foot, rows: [row1, ...chunk(others, 2)], loud: o.loud ?? true })
  }
  // Every part fits its own limit, but together they can still be too long for one message: then the end of the
  // content is missing, and the card must not offer more than one with a cut command does.
  const whole = card(truncated)
  return whole.cut && !truncated ? card(true).msg : whole.msg
}

/**
 * The whole content of an approval after "🔎 Mehr zeigen": as messages, or as a .txt document when it is long. All
 * that a card can show and therefore cut. Returns sends (see layoutLong). No buttons: the decision stays on the card.
 */
export function approvalDetails(o = {}) {
  const { thread, view = 'flat', command, prompt, files, cwd, reason, appName } = redactedApproval(o)
  const lang = resolveLang(o.lang)
  const pieces = []
  const plain = []
  const app = cleanLabel(appName)
  if (app) {
    pieces.push(escapeHtml(app))
    plain.push(app)
  }
  const cmd = revealHiddenChars(command).trim()
  if (cmd) {
    pieces.push(`<pre>${escapeHtml(cmd)}</pre>`)
    plain.push(cmd)
  }
  for (const f of Array.isArray(files) ? files : []) {
    const p = revealHiddenChars(f?.path).trim()
    if (!p) continue
    const counts = [Number.isFinite(f.added) ? `+${f.added}` : '', Number.isFinite(f.removed) ? `−${f.removed}` : ''].filter(Boolean).join(' ')
    pieces.push(`<code>${escapeHtml(p)}</code>${counts ? ` · ${counts}` : ''}`)
    plain.push(counts ? `${p} · ${counts}` : p)
  }
  const pr = revealHiddenChars(prompt).trim()
  if (pr && pr !== cmd) {
    pieces.push(escapeHtml(pr))
    plain.push(pr)
  }
  const dir = revealHiddenChars(cwd).trim()
  if (dir) {
    pieces.push(`${ht(lang, 'a.in')} <code>${escapeHtml(dir)}</code>`)
    plain.push(`${t(lang, 'a.folder')}: ${dir}`)
  }
  const why = revealHiddenChars(reason).trim()
  if (why) {
    const line = `${t(lang, 'a.reason')}: ${quote(lang, why)}`
    pieces.push(escapeHtml(line))
    plain.push(line)
  }
  const h = validHandle(thread?.handle)
  return layoutLong({
    lang,
    head: headLine(thread, view, '🔎', { add: [t(lang, 'sx.approval')], short: t(lang, 'intent.details') }),
    body: pieces.join('\n'),
    foot: metaLine(thread, { view, isCard: true }),
    fullText: plain.join('\n\n'),
    filename: `freigabe${h ? `-${h}` : ''}.txt`,
  })
}

/**
 * A plan card (rings by default): "📋 <b>Suche reparieren</b> · Plan · 5 Schritte", the plan as plain text (the
 * first lines visible, the rest in an expandable quote), ✅ Umsetzen / ✏️ Ändern …, and 📄 Ganzer Plan when it had to
 * be cut.
 * Plain text inside the quote on purpose: Telegram does not allow every entity inside a blockquote.
 * @param {{ lang?: string, thread: ThreadRef, cardId: string, markdown: string, detail?: 'full'|'summary'|'hint', view?: 'flat'|'topic', loud?: boolean }} o
 */
export function planCard(o) {
  const lang = resolveLang(o.lang)
  const view = o.view ?? 'flat'
  const cb = choice => encodeCallback(CB.plan, o.cardId, choice)
  const foot = [metaLine(o.thread, { view, isCard: true })]
  if (o.detail === 'hint') {
    const h = validHandle(o.thread?.handle)
    return assemble({ head: [`📋 ${h ? ht(lang, 'p.hint', { handle: h }) : ht(lang, 'p.hintNoHandle')}`], foot: view === 'topic' ? foot : [], loud: o.loud ?? true })
  }
  const md = cleanText(o.markdown)
  const steps = countPlanSteps(md)
  const count = steps ? tn(lang, 'p.steps', steps) : ''
  const head = headLine(o.thread, view, '📋', { add: [t(lang, 'sx.plan'), count], short: t(lang, 'intent.plan'), topicAdd: [count] })
  const plain = stripMarkdown(md)
  const lines = plain.split('\n')
  const visible = []
  let used = 0
  for (const line of lines) {
    if (visible.length >= 8 || used + line.length > 600) break
    visible.push(line)
    used += line.length + 1
  }
  const rest = lines.slice(visible.length).join('\n').trim()
  const body = [escapeHtml(visible.join('\n').trimEnd())]
  let clipped = false
  if (rest) {
    const r = escapeClip(rest, 2400)
    clipped = r.clipped
    body.push(`<blockquote expandable>${r.html}</blockquote>`)
  }
  const rows = [[button(t(lang, 'b.implement'), cb('accept'), 'success'), button(t(lang, 'b.revise'), cb('revise'))]]
  if (clipped) rows.push([button(t(lang, 'b.fullPlan'), cb('full'))])
  return assemble({
    head: [head],
    body,
    foot,
    rows,
    loud: o.loud ?? true,
  })
}

/** Top-level steps of a plan: numbered items, else bullet items, at the left margin. 0 when none. */
export function countPlanSteps(markdown) {
  const lines = cleanText(markdown).split('\n')
  let fence = false
  let numbered = 0
  let bullets = 0
  for (const line of lines) {
    if (FENCE.test(line)) { fence = !fence; continue }
    if (fence) continue
    if (/^\d{1,3}[.)]\s+\S/.test(line)) numbered++
    else if (/^[-*+]\s+\S/.test(line)) bullets++
  }
  return numbered || bullets
}

// Outcomes whose words already name the PC ("Am PC beantwortet").
const SAYS_PC = new Set(['answeredPc', 'decidedPc', 'restPc'])

/**
 * A closed card, edited in place over the original (edits never ring): the thread, what became of it, the footer,
 * no buttons. Example: `✓ <b>Login-Refactor</b>` over `Beantwortet: „Nur alte“ · 14:33`. In the topic view the
 * outcome is line 1.
 * @param {object} o
 * @param {string} [o.lang]
 * @param {ThreadRef} o.thread
 * @param {'answered'|'answeredPc'|'decidedPc'|'approved'|'declined'|'planAccepted'|'planRevised'|'expired'|'cancelled'|'superseded'|'restPc'|'undeliverable'} o.state
 * @param {string|string[]} [o.answer] the answer or note to quote
 * @param {'telegram'|'pc'} [o.via]
 * @param {number|string|Date} [o.at]
 * @param {string} [o.timeZone]
 * @param {'flat'|'topic'} [o.view]
 */
export function closedCard(o) {
  const lang = resolveLang(o.lang)
  const view = o.view ?? 'flat'
  const marks = { answered: '✓', answeredPc: '✓', decidedPc: '✓', approved: '✓', declined: '⛔', planAccepted: '✓', planRevised: '✏️', expired: '⌛', cancelled: '✗', superseded: '↻', restPc: '↪', undeliverable: '⚠' }
  const state = Object.hasOwn(marks, o.state) ? o.state : 'cancelled'
  let line = ht(lang, `closed.${state}`)
  const a = answerText(lang, o.answer)
  if (a) line += `: ${escapeHtml(a)}`
  const extra = []
  // Telegram is where the reader is, so only the PC is worth saying, and once.
  if (o.via === 'pc' && !SAYS_PC.has(state)) extra.push(ht(lang, 'via.pc'))
  const time = formatTime(o.at, { timeZone: o.timeZone })
  if (time) extra.push(escapeHtml(time))
  if (extra.length) line += ` · ${extra.join(' · ')}`
  const topic = view === 'topic'
  return assemble({
    head: [topic ? `${marks[state]} ${line}` : headLine(o.thread, view, marks[state])],
    body: topic ? [] : [line],
    foot: [metaLine(o.thread, { view, isCard: true })],
    loud: false,
  })
}

/** "🔑 #K7 Login-Refactor braucht ein Geheimnis – bitte am PC …" Secrets never travel over Telegram. */
export function secretNotice({ lang: l, thread, loud = true } = {}) {
  const lang = resolveLang(l)
  return assemble({ head: [`🔑 ${ht(lang, 's.notice', { who: threadLabel(thread) })}`], loud })
}

/** One loud reminder for a blocking request that is still open (plan K20), sent as a reply to the card. */
export function reminderCard({ lang: l, thread, what = 'approval', loud = true } = {}) {
  const lang = resolveLang(l)
  const w = ['question', 'approval', 'plan', 'secret'].includes(what) ? what : 'approval'
  return assemble({ head: [`⏰ ${ht(lang, 'r.open', { what: t(lang, `what.${w}`), who: threadLabel(thread) })}`], loud })
}

// ---- cards: results -----------------------------------------------------------------------------------------------

/**
 * What a finished run changed: "README.md geändert (+4 −2)", "login.ts und session.ts geändert (…)", from three files
 * on "7 Dateien geändert (+197 −87)". Plain text; '' without files.
 * @param {string} lang
 * @param {{ count: number, additions: number, deletions: number, files?: { name: string }[], shared?: boolean }|null} [files]
 *   shared: another thread works in the same folder, so the changes may be its own
 */
export function filesLine(lang, files) {
  if (!(files?.count > 0)) return ''
  const names = (files.files ?? []).map(f => clipName(cleanLabel(f?.name), FILE_NAME_MAX)).filter(Boolean)
  const what = files.count <= 2 && names.length === files.count
    ? names.join(` ${t(lang, 'd.and')} `)
    : tn(lang, 'd.files', files.count, { n: countText(lang, files.count) })
  const sums = linesText(lang, files).filter(Boolean).join(' ')
  return t(lang, files.shared ? 'd.changedInFolder' : 'd.changed', { what }) + (sums ? ` (${sums})` : '')
}

/** A file name cut in the middle, so its beginning and its ending stay readable. */
function clipName(name, max) {
  const chars = graphemes(name)
  if (chars.length <= max) return name
  const tail = Math.floor(max / 3)
  return `${chars.slice(0, max - tail - 1).join('')}…${chars.slice(-tail).join('')}`
}

/** "Noch offen: Anleitung ergänzen und 2 weitere". Plain text; '' when nothing is open. */
export function openLine(lang, open) {
  const text = truncate(open?.text, OPEN_TASK_MAX)
  if (!text) return ''
  return t(lang, open.more > 0 ? 'd.openMore' : 'd.open', { task: text, n: open.more })
}

/**
 * The meters in words: the calm ones together in one line ("Kontext 41 % · 5 Std. 62 %"), each one near its end on its
 * own ("Wochenlimit 84 %, neu Mi 09:00"). Plain texts. `before` stands at the start of the first line.
 */
export function meterLines(lang, meters = [], { now, timeZone, before = '' } = {}) {
  const calm = meters.filter(m => !meterLevel(m)).map(m => `${limitName(lang, m, { short: true })} ${percentText(lang, m.percent)}`)
  const near = meters.filter(meterLevel).map(m => [`${limitName(lang, m)} ${percentText(lang, m.percent)}`, m.resetsAt ? resetText(m.resetsAt, now, { lang, timeZone }) : ''].filter(Boolean).join(', '))
  return [[before, ...calm].filter(Boolean).join(' · '), ...near].filter(Boolean)
}

/** From when to when a run worked: "21:53 bis 22:05"; within one minute only that one. */
export function rangeText(lang, range, { timeZone } = {}) {
  const from = formatTime(range?.from, { timeZone })
  const to = formatTime(range?.to, { timeZone })
  return from && to && from !== to ? t(lang, 'd.range', { from, to }) : to || from
}

/**
 * A finished run: "✅ <b>Login-Refactor</b>" (" · fragt nach" for a soft question), the answer at the detail level:
 * 'summary' (default, ~300 characters without Markdown), 'full' (formatted, cut at ~3000) or 'hint' (no text, then
 * the word "Fertig"), a line each for the changed files, the open task and the meters, and how long it took in the
 * footer (in the topic view after "Fertig"). Buttons: 📄 Ganze Antwort when text was left out. Silent by default; the
 * notifier decides when it rings (plan K9).
 *
 * The card shows what it is given: what stands in a picture is left out by the caller (donecard.mjs).
 * @param {{ lang?: string, thread: ThreadRef, cardId?: string, markdown?: string, durationMs?: number,
 *   files?: object|null, open?: { text: string, more: number }|null, meters?: Meter[], range?: { from: number, to: number }|null,
 *   now?: number, timeZone?: string, asksBack?: boolean, detail?: 'full'|'summary'|'hint', view?: 'flat'|'topic',
 *   loud?: boolean, caption?: boolean }} o
 *   caption: the text goes under a picture, where Telegram takes 1024 characters
 */
export function doneCard(o) {
  const lang = resolveLang(o.lang)
  const asks = o.asksBack ? t(lang, 'sx.asks') : ''
  const short = [t(lang, 'intent.done'), o.asksBack ? t(lang, 'intent.doneAsks') : ''].filter(Boolean).join(' · ')
  const duration = Number.isFinite(o.durationMs) ? formatDuration(o.durationMs, lang) : ''
  const head = headLine(o.thread, o.view ?? 'flat', '✅', { add: [asks], short, topicAdd: [duration] })
  const notes = [filesLine(lang, o.files), openLine(lang, o.open), ...meterLines(lang, o.meters, { now: o.now, timeZone: o.timeZone, before: rangeText(lang, o.range, o) })]
  return resultCard(o, lang, head, { word: t(lang, 'intent.done'), duration, notes: notes.filter(Boolean) })
}

/**
 * How long Telegram counts a text with HTML: the tags do not count, an entity counts as its one character, and the
 * length is in UTF-16 units (what the 1024 of a caption means).
 * @param {string} html
 */
export function captionLength(html) {
  return String(html ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:lt|gt|amp|quot|#39|#x27);/g, '_')
    .length
}

/** An agent message relayed while the thread is followed with "Alles" (💬 Nachricht). Silent by default. */
export function messageCard(o) {
  const lang = resolveLang(o.lang)
  const word = t(lang, 'intent.message')
  return resultCard(o, lang, headLine(o.thread, o.view ?? 'flat', '💬', { short: word }), { word })
}

/** `word` says what the card is when there is no text to show and line 1 is only the thread's title. */
function resultCard(o, lang, first, { word, duration, notes = [] }) {
  const view = o.view ?? 'flat'
  const id = o.cardId ?? (validHandle(o.thread?.handle) || 'x')
  // Under a picture the caption has 1024 characters, so less of the rest is folded in.
  const room = CAPTION_REST_MAX - notes.join('\n').length
  const { html: text, clipped } = detailBody(o.markdown, o.detail ?? 'summary', o.caption ? { fullMax: room, restMax: room } : {})
  // Replying needs no button: whatever the user writes next goes to the thread that spoke last (or a swipe on the
  // card). Only an answer that did not fit gets one.
  const row = []
  if (o.replyButton) row.push(button(t(lang, 'b.reply'), encodeCallback(CB.finished, id, 'reply')))
  if (clipped) row.push(button(t(lang, 'b.fullAnswer'), encodeCallback(CB.finished, id, 'full')))
  const rows = [row]
  return assemble({
    head: [first],
    body: text ? [text] : view === 'topic' ? [] : [escapeHtml(word)],
    notes: notes.map(escapeHtml),
    foot: [metaLine(o.thread, { view, isCard: false, duration })],
    rows,
    loud: o.loud ?? false,
  })
}

/**
 * The whole answer after "📄 Ganze Antwort": formatted messages, or a .md document with a summary when it would
 * take more than four messages (plan K18). Returns sends (see layoutLong).
 */
export function fullAnswer({ lang: l, thread, markdown, view = 'flat', kind = 'answer' } = {}) {
  const lang = resolveLang(l)
  const h = validHandle(thread?.handle)
  const isPlan = kind === 'plan'
  return layoutLong({
    lang,
    head: headLine(thread, view, '📄', {
      add: [t(lang, isPlan ? 'sx.fullPlan' : 'sx.fullAnswer')],
      short: t(lang, isPlan ? 'intent.fullPlan' : 'intent.fullAnswer'),
    }),
    // Text this long becomes a document anyway; converting it would only cost time.
    body: cleanText(markdown).length > TEXT_LIMIT * MAX_PARTS ? escapeHtml(markdown) : markdownToHtml(markdown),
    foot: metaLine(thread, { view }),
    fullText: cleanText(markdown),
    filename: `${isPlan ? 'plan' : 'antwort'}${h ? `-${h}` : ''}.md`,
  })
}

/** Several runs finished close together while the user was away: one loud message (plan K9). */
export function doneBatch({ lang: l, items = [], loud = true } = {}) {
  const lang = resolveLang(l)
  const list = items.filter(Boolean)
  const body = list.slice(0, 10).map(it => listLine(it.thread, Number.isFinite(it.durationMs) ? formatDuration(it.durationMs, lang) : ''))
  if (list.length > 10) body.push(htn(lang, 'd.more', list.length - 10))
  return assemble({
    head: [`✅ ${htn(lang, 'd.batch', list.length)}`],
    body,
    rows: [[button(t(lang, 'b.overview'), encodeCallback(CB.overview, 'ov', 'show'))]],
    loud,
  })
}

/**
 * A failed run: "⚠ <b>Login-Refactor</b> · abgebrochen", the reason as a line and the error text in a quote (not at
 * detail 'hint').
 * @param {{ lang?: string, thread: ThreadRef, cardId?: string, errorClass?: string, message?: string,
 *   detail?: 'full'|'summary'|'hint', view?: 'flat'|'topic', loud?: boolean }} o
 */
export function errorCard(o) {
  const lang = resolveLang(o.lang)
  const view = o.view ?? 'flat'
  const id = o.cardId ?? (validHandle(o.thread?.handle) || 'x')
  const why = ['provider_error', 'transport_error', 'permission_error', 'validation_error'].includes(o.errorClass) ? t(lang, `e.${o.errorClass}`) : ''
  const msg = o.detail === 'hint' ? '' : excerpt(o.message, 400)
  return assemble({
    head: [headLine(o.thread, view, '⚠', { add: [t(lang, 'sx.failed')], short: t(lang, 'intent.error') })],
    body: [why && escapeHtml(why), msg && `<blockquote>${escapeHtml(msg)}</blockquote>`].filter(Boolean),
    foot: [metaLine(o.thread, { view, isCard: false })],
    rows: o.replyButton ? [[button(t(lang, 'b.reply'), encodeCallback(CB.finished, id, 'reply'))]] : [],
    loud: o.loud ?? true,
  })
}

/**
 * A usage limit: "⏸ <b>Login-Refactor</b> · Limit", "Wieder frei ca. 16:00." and, when T3 resumes on its own, a line
 * saying so. `gaveUp`: the notice that T3 stopped trying, under the same first line.
 * @param {{ lang?: string, thread: ThreadRef, resetAt?: number|string|Date, autoResume?: boolean, gaveUp?: boolean, now?: number|Date,
 *   timeZone?: string, view?: 'flat'|'topic', loud?: boolean }} o
 */
export function limitCard(o) {
  const lang = resolveLang(o.lang)
  const view = o.view ?? 'flat'
  const when = formatWhen(o.resetAt, o.now, { lang, timeZone: o.timeZone })
  return assemble({
    head: [headLine(o.thread, view, '⏸', { add: [t(lang, 'sx.limit')], short: t(lang, 'intent.limit') })],
    body: o.gaveUp
      ? [ht(lang, 'l.gaveUp')]
      : [when && ht(lang, 'l.freeAt', { time: when }), o.autoResume && ht(lang, 'l.autoResume')].filter(Boolean),
    foot: [metaLine(o.thread, { view, isCard: false })],
    loud: o.loud ?? true,
  })
}

// ---- receipts (always silent, sent as a reply to the user's message) ---------------------------------------------

const RECEIPT_REASONS = ['only', 'handle', 'answer', 'oldest', 'olderCard', 'soft', 'picked']

/**
 * An inferred route waits 5 s before it is sent (plan 5.5):
 * "↪ an 🟠 #K7 Login-Refactor · Webshop – einzige offene Frage · in 5 s" [Anderer Thread] [Verwerfen].
 * @param {{ lang?: string, cardId: string, thread: ThreadRef, reason?: string, seconds?: number }} o
 */
export function receiptPending(o) {
  const lang = resolveLang(o.lang)
  const who = threadLabel(o.thread, { dot: true, project: true })
  const s = o.seconds ?? UNDO_SECONDS
  const line = RECEIPT_REASONS.includes(o.reason)
    ? ht(lang, 'rc.pending', { who, reason: t(lang, `rc.reason.${o.reason}`), s })
    : ht(lang, 'rc.pendingPlain', { who, s })
  const cb = choice => encodeCallback(CB.receipt, o.cardId, choice)
  return assemble({
    head: [`↪ ${line}`],
    rows: [[button(t(lang, 'b.otherThread'), cb('other')), button(t(lang, 'b.discard'), cb('discard'))]],
  })
}

/**
 * A typed "ja"/"nein" that may decide an approval (only under the K6 conditions) waits 5 s with ↩ Rückgängig.
 * @param {{ lang?: string, cardId: string, thread: ThreadRef, decision: 'accept'|'decline', seconds?: number }} o
 */
export function receiptDecision(o) {
  const lang = resolveLang(o.lang)
  const d = o.decision === 'accept' ? 'accept' : 'decline'
  return assemble({
    head: [`🔐 ${ht(lang, `rc.decision.${d}`, { who: threadLabel(o.thread), s: o.seconds ?? UNDO_SECONDS })}`],
    rows: [[button(t(lang, 'b.undo'), encodeCallback(CB.receipt, o.cardId, 'undo'))]],
  })
}

/**
 * After the wait, edited into: "↪ an #K7 ✓ zugestellt". A queued message can be taken back (↩ Zurückholen, 2 min);
 * once the agent read it (steered or started) only "✋ Doch nicht" (the agent is asked to ignore it) can follow (plan K7).
 * A decided approval reads "Erlaubt für #Q4" / "Abgelehnt für #Q4".
 * @param {{ lang?: string, cardId?: string, thread: ThreadRef, mode?: 'sent'|'queued'|'steered'|'started',
 *   decision?: 'accept'|'decline', recallable?: boolean }} o
 */
export function receiptDelivered(o) {
  const lang = resolveLang(o.lang)
  const who = threadLabel(o.thread, { titleMax: 30 })
  if (o.decision === 'accept' || o.decision === 'decline') {
    return assemble({ head: [`🔐 ${ht(lang, `rc.decided.${o.decision}`, { who })}`] })
  }
  const mode = ['queued', 'steered', 'started'].includes(o.mode) ? o.mode : 'sent'
  const rows = []
  if (o.cardId && mode === 'queued' && o.recallable !== false) rows.push([button(t(lang, 'b.recall'), encodeCallback(CB.receipt, o.cardId, 'recall'))])
  if (o.cardId && (mode === 'steered' || mode === 'started')) rows.push([button(t(lang, 'b.ignore'), encodeCallback(CB.receipt, o.cardId, 'ignore'))])
  return assemble({ head: [`↪ ${ht(lang, `rc.${mode}`, { who })}`], rows })
}

/** A certain route (reply, tag, topic) only gets "→ #K7" (plan 4.3). */
export function receiptSure({ thread } = {}) {
  return assemble({ head: [`→ ${escapeHtml(threadLabel(thread, { titleMax: 30 }))}`] })
}

/**
 * Final receipt states: 'discarded', 'recalled', 'undone', 'ignoreSent', or 'failed' with [Erneut].
 * @param {{ lang?: string, state: 'discarded'|'recalled'|'undone'|'ignoreSent'|'failed', thread?: ThreadRef, cardId?: string }} o
 */
export function receiptFinal(o) {
  const lang = resolveLang(o.lang)
  const state = ['discarded', 'recalled', 'undone', 'ignoreSent', 'failed'].includes(o.state) ? o.state : 'discarded'
  const who = threadLabel(o.thread ?? {}, { titleMax: 30 })
  const rows = state === 'failed' && o.cardId ? [[button(t(lang, 'b.retry'), encodeCallback(CB.receipt, o.cardId, 'retry'))]] : []
  const mark = state === 'failed' ? '⚠' : '↪'
  return assemble({ head: [`${mark} ${ht(lang, `rc.${state}`, { who })}`], rows })
}

// ---- picker and asks ----------------------------------------------------------------------------------------------

const BADGES = { question: '❓', approval: '🔐', plan: '📋', running: '▶' }

/**
 * "Für welchen Thread ist das?" with the held text as a quote and one button per candidate (at most 6, then
 * "Mehr …"). The text stays held until a tap (plan 5.5). Candidates are addressed by index (choice c<i>) into the
 * list the caller stores with the pending input, because thread ids are too long for callback_data.
 * @param {object} o
 * @param {string} [o.lang]
 * @param {string} o.cardId pending_input id
 * @param {string} [o.excerpt] the held text (shown quoted, cut)
 * @param {{ thread: ThreadRef, badge?: 'question'|'approval'|'plan'|'running'|null }[]} o.candidates
 * @param {boolean} [o.more] there are more candidates than shown
 * @param {boolean} [o.allowNew] offer ➕ Neuer Thread … (not in Phase 1)
 * @param {'title'|'none'|'nudge'|'stop'|'backlog'} [o.heading]
 * @param {number} [o.backlog] number of held messages for heading 'backlog'
 * @param {boolean} [o.loud]
 */
export function picker(o) {
  const lang = resolveLang(o.lang)
  const cb = choice => encodeCallback(CB.picker, o.cardId, choice)
  const heading = o.heading === 'backlog'
    ? htn(lang, 'k.backlog', Math.max(1, Math.trunc(Number(o.backlog) || 1)))
    : ht(lang, { none: 'k.none', nudge: 'k.nudge', stop: 'k.stop' }[o.heading] ?? 'k.title')
  const body = []
  const ex = cleanText(publicText(o.excerpt)).replace(/\s+/g, ' ').trim()
  if (ex) body.push(escapeHtml(quote(lang, truncate(ex, 60))))
  const rows = (o.candidates ?? []).slice(0, PICKER_MAX).map((c, i) => {
    const badge = BADGES[c?.badge] ? ` ${BADGES[c.badge]}` : ''
    return [button(threadLabel(c?.thread, { dot: true, project: true, titleMax: 28 }) + badge, cb(`c${i}`))]
  })
  if (o.more) rows.push([button(t(lang, 'b.moreThreads'), cb('more'))])
  const last = []
  if (o.allowNew) last.push(button(t(lang, 'b.newThread'), cb('new')))
  last.push(button(t(lang, 'b.discardIcon'), cb('discard')))
  rows.push(last)
  return assemble({ head: [heading], body, rows, loud: o.loud ?? false })
}

/**
 * The user replied to a card that is closed already: ask, never send on our own (plan 5.2 fixed rules):
 * "#K7: schon am PC beantwortet („Nur inaktive…“, 14:31). Trotzdem als neue Nachricht an #K7 senden?" [Senden] [Verwerfen]
 * @param {{ lang?: string, cardId: string, thread: ThreadRef, reason: 'answeredPc'|'expired'|'cancelled'|'runEnded',
 *   answer?: string|string[], at?: number|string|Date, timeZone?: string }} o
 */
export function closedElsewhereAsk(o) {
  const lang = resolveLang(o.lang)
  const reason = ['answeredPc', 'expired', 'cancelled', 'runEnded'].includes(o.reason) ? o.reason : 'answeredPc'
  const tag = threadLabel(o.thread, { titleMax: 30 })
  const bits = []
  if (reason === 'answeredPc') {
    const a = cleanLabel(publicText(Array.isArray(o.answer) ? o.answer.map(cleanLabel).join(', ') : o.answer))
    if (a) bits.push(quote(lang, truncate(a, 24)))
  }
  const time = formatTime(o.at, { timeZone: o.timeZone })
  if (time) bits.push(time)
  const detail = bits.length ? ` (${bits.join(', ')})` : ''
  const cb = choice => encodeCallback(CB.closed, o.cardId, choice)
  return assemble({
    head: [ht(lang, `x.${reason}`, { who: tag, detail }), ht(lang, 'x.ask', { who: tag })],
    rows: [[button(t(lang, 'b.send'), cb('send'), 'primary'), button(t(lang, 'b.discard'), cb('discard'))]],
  })
}

/**
 * A ForceReply prompt after "✏️ Eigene Antwort", "💬 Ablehnen + Notiz" or "💬 Antworten": its own message, no
 * buttons, with a placeholder in the input field (plan 4.3; force_reply inside an inline keyboard has none).
 * @param {{ lang?: string, thread: ThreadRef, purpose?: 'answer'|'note'|'reply' }} o
 */
export function forceReplyPrompt(o) {
  const lang = resolveLang(o.lang)
  const purpose = ['answer', 'note', 'reply'].includes(o.purpose) ? o.purpose : 'answer'
  const h = validHandle(o.thread?.handle)
  const icon = purpose === 'answer' ? '✏️' : '💬'
  const placeholder = truncate(h ? t(lang, `fr.ph.${purpose}`, { handle: h }) : t(lang, 'fr.ph.plain'), PLACEHOLDER_LIMIT)
  const msg = assemble({ head: [`${icon} ${ht(lang, `fr.${purpose}`, { who: threadLabel(o.thread) })}`] })
  msg.reply_markup = { force_reply: true, input_field_placeholder: placeholder }
  return msg
}

// ---- overview, status and notices ---------------------------------------------------------------------------------

/** Whether a thread shares its title with another one of the list, whatever the case; both then show their tag. */
export function sameTitles(threads) {
  const key = thread => threadName(thread).toLowerCase()
  const keys = threads.map(key)
  const twice = new Set(keys.filter((k, i) => keys.indexOf(k) !== i))
  return thread => twice.has(key(thread))
}

/**
 * One button per thread of the overview. Under the picture only the dot and the title, the picture says the rest;
 * without it also what a thread waits for (`🟠 Login-Refactor · Frage`), how far a running one is (`· 5 von 8 fertig`)
 * or its project. Too long: the project goes first, then the title is cut. Two buttons that would read the same, or
 * name threads with the same title, get their tag.
 * @param {{ thread: ThreadRef, kind?: string, steps?: { done: number, total: number }|null }[]} list only threads with
 *   a handle; `kind` when it waits
 */
function overviewButtons(list, lang, pictured) {
  const extraOf = x => {
    if (pictured) return []
    if (x.kind) return [{ text: t(lang, `what.${x.kind}`) }]
    if (x.steps?.total > 0) return [{ text: t(lang, 'o.progress', x.steps) }]
    return [{ text: truncate(projectName(x.thread.project), 28), drop: 1 }]
  }
  const label = (x, tagged) => {
    const { dot } = agentInfo(x.thread.provider, x.thread.agent)
    const tag = `#${validHandle(x.thread.handle)}`
    const title = threadName(x.thread)
    const tail = tagged && title !== tag ? tag : ''
    const fitted = fitLine({ icon: dot, title, extras: extraOf(x), tail })
    return [`${dot} ${fitted.title}`, ...fitted.extras, tail].filter(Boolean).join(' · ')
  }
  const labels = list.map(x => label(x, false))
  const twice = sameTitles(list.map(x => x.thread))
  return list.map((x, i) => button(
    twice(x.thread) || labels.indexOf(labels[i]) !== labels.lastIndexOf(labels[i]) ? label(x, true) : labels[i],
    encodeCallback(CB.overview, 'ov', `h${validHandle(x.thread.handle)}`),
    x.kind ? 'primary' : undefined,
  ))
}

/**
 * The overview (/threads, never rings): the counts as text and one button per thread, the ones that wait for the user
 * first, five of each. A tap (choice h<handle>) shows the open card, or asks for a message to a thread that just works.
 *   <b>2 warten auf dich</b> · 3 arbeiten
 *   Heute fertig: 4 · Ruhezeit bis 07:00
 * With offlineSince only "<b>Offline seit 22:41</b>", no buttons.
 * @param {object} o
 * @param {string} [o.lang]
 * @param {string} [o.timeZone]
 * @param {number|string|Date|null} [o.offlineSince]
 * @param {{ thread: ThreadRef, kind?: 'question'|'approval'|'plan'|'secret' }[]} [o.waiting]
 * @param {{ thread: ThreadRef, steps?: { done: number, total: number }|null }[]} [o.working] the running threads that do not wait
 * @param {number} [o.doneToday]
 * @param {number|string|Date|null} [o.quietUntil] set while quiet hours are on
 * @param {boolean} [o.pictured] the text goes under the picture (cardimage.mjs boardImage), which lists the threads:
 *   without what they wait for, how far they are and how many more there are
 */
export function overviewCard(o) {
  const lang = resolveLang(o.lang)
  const tz = { timeZone: o.timeZone }
  if (o.offlineSince) return assemble({ head: [`<b>${ht(lang, 'o.offline', { time: formatTime(o.offlineSince, tz) })}</b>`] })
  const waiting = (o.waiting ?? []).filter(w => w?.thread).map(w => ({ thread: w.thread, kind: ['question', 'approval', 'plan', 'secret'].includes(w.kind) ? w.kind : 'question' }))
  const working = (o.working ?? []).filter(w => w?.thread)
  const counts = []
  if (waiting.length) counts.push(htn(lang, 'o.waiting', waiting.length))
  if (working.length) counts.push(htn(lang, 'o.working', working.length))
  const done = Math.trunc(Number(o.doneToday) || 0)
  const day = [done > 0 ? ht(lang, 'o.doneToday', { n: done }) : '', o.quietUntil ? ht(lang, 'o.quietUntil', { time: formatTime(o.quietUntil, tz) }) : ''].filter(Boolean)
  const listed = [...waiting.slice(0, OVERVIEW_ROWS), ...working.slice(0, OVERVIEW_ROWS)].filter(x => validHandle(x.thread.handle))
  const more = waiting.length + working.length - listed.length
  return assemble({
    head: [
      counts.length ? [`<b>${counts[0]}</b>`, ...(o.pictured ? [] : counts.slice(1))].join(' · ') : ht(lang, 'o.nothing'),
      day.join(' · ') || null,
      more > 0 && !o.pictured ? htn(lang, 'o.more', more) : null,
    ],
    rows: overviewButtons(listed, lang, o.pictured === true).map(b => [b]),
  })
}

/** One line per block of limits: `Claude: 5 Std. 38 % (neu 23:40), Woche 84 % (neu Mi 09:00)`. Plain texts. */
function limitTexts(lang, accounts, now, { timeZone } = {}) {
  return limitBlocks(accounts, now).map(b => {
    const windows = b.windows.map(w => {
      const reset = w.resetsAt ? ` (${resetText(w.resetsAt, now, { lang, timeZone })})` : ''
      return `${limitName(lang, w, { short: true })} ${percentText(lang, w.percent)}${reset}`
    })
    const asOf = b.old && b.checkedAt ? ` · ${t(lang, 'limit.asOf', { time: formatWhen(b.checkedAt, now, { lang, timeZone }) })}` : ''
    return `${b.title}: ${windows.join(', ')}${asOf}`
  })
}

/**
 * /status, answered without an agent (zero tokens):
 *   <b>Verbunden</b> · du bist weg
 *   2 warten · 3 arbeiten · 4 heute fertig
 *   Ruhezeit bis 07:00
 * and the limits, unless they stand in the picture above it. When the bot writes is named only where it is not the
 * usual "when you are away".
 * @param {{ lang?: string, t3State?: 'ready'|'connecting'|'offline'|'no-access',
 *   presence?: 'here'|'away'|'unknown', mode?: 'away'|'always'|'followed', quiet?: { from: string, to: string, active?: boolean }|null,
 *   waiting?: number, working?: number, doneToday?: number, mutedUntil?: number|string|Date|null, locked?: boolean,
 *   limits?: import('./limits.mjs').Account[], now?: number, timeZone?: string }} o
 */
export function statusCard(o) {
  const lang = resolveLang(o.lang)
  const tz = { timeZone: o.timeZone }
  const t3 = ['ready', 'connecting', 'offline', 'no-access'].includes(o.t3State) ? o.t3State : 'offline'
  const first = [`<b>${ht(lang, `st.t3.${t3}`)}</b>`]
  // "No access" already says to look at the PC.
  if (t3 !== 'no-access' && (o.presence === 'here' || o.presence === 'away')) first.push(ht(lang, o.presence === 'here' ? 'st.pcHere' : 'st.pcAway'))
  const [waiting, working, done] = [o.waiting, o.working, o.doneToday].map(n => Math.max(0, Math.trunc(Number(n) || 0)))
  const counts = [waiting ? htn(lang, 'st.waiting', waiting) : '', working ? htn(lang, 'o.working', working) : ''].filter(Boolean)
  if (!counts.length) counts.push(ht(lang, 'st.openNone'))
  if (done) counts.push(ht(lang, 'st.doneToday', { n: done }))
  const lines = [counts.join(' · ')]
  if (['always', 'followed'].includes(o.mode)) lines.push(ht(lang, `st.mode.${o.mode}`))
  if (o.quiet?.from && o.quiet.to) lines.push(o.quiet.active ? ht(lang, 'o.quietUntil', { time: o.quiet.to }) : ht(lang, 'st.quiet', { from: o.quiet.from, to: o.quiet.to }))
  if (o.mutedUntil) lines.push(ht(lang, 'st.mutedUntil', { time: formatTime(o.mutedUntil, tz) }))
  if (o.locked) lines.push(`🔒 ${ht(lang, 'st.locked')}`)
  lines.push(...limitTexts(lang, o.limits, o.now ?? Date.now(), tz).map(escapeHtml))
  return assemble({ head: [first.join(' · '), ...lines] })
}

/**
 * Someone else wrote to the bot: one silent notice to the owner (at most one per stranger and day; the caller
 * counts). The name is the stranger's own text, so it is cleaned of direction tricks and cut short.
 * @param {{ lang?: string, firstName?: string, lastName?: string, username?: string, count?: number }} o
 */
export function strangerNotice(o) {
  const lang = resolveLang(o.lang)
  const full = truncate([o.firstName, o.lastName].map(cleanLabel).filter(Boolean).join(' '), 40)
  const user = /^[A-Za-z0-9_]{3,32}$/.test(String(o.username ?? '')) ? `@${o.username}` : ''
  const name = [full, user && `(${user})`].filter(Boolean).join(' ') || t(lang, 'sg.unknown')
  const count = Math.trunc(Number(o.count) || 0)
  return assemble({ head: [`👤 ${count > 1 ? ht(lang, 'sg.noticeCount', { name, n: count }) : ht(lang, 'sg.notice', { name })}`] })
}

/** The welcome after pairing (plan 4.3). */
export function welcomeCard({ lang: l, pcName } = {}) {
  const lang = resolveLang(l)
  return assemble({
    head: [`<b>${ht(lang, 'w.title', { pc: truncate(pcName, 32) || 'PC' })}</b>`],
    body: [ht(lang, 'w.l1'), ...['w.l2', 'w.l3', 'w.l4', 'w.l5'].map(k => `• ${ht(lang, k)}`), ht(lang, 'w.cmds')],
    loud: true,
  })
}

/** /hilfe in six lines. */
export function helpCard({ lang: l } = {}) {
  const lang = resolveLang(l)
  return assemble({ head: ['h.l1', 'h.l2', 'h.l3', 'h.l4', 'h.l5', 'h.l6'].map(k => ht(lang, k)) })
}

/**
 * Taking over a bot that another program used (plan 9), sent into the existing chat:
 * "✦ Void Code möchte diesen Bot übernehmen …" [✓ Ja, das bin ich] [✗ Nein].
 */
export function takeoverAsk({ lang: l, cardId } = {}) {
  const lang = resolveLang(l)
  const cb = choice => encodeCallback(CB.takeover, cardId, choice)
  return assemble({
    head: [`✦ ${ht(lang, 'to.title')}`],
    body: [ht(lang, 'to.l1'), ht(lang, 'to.l2')],
    rows: [[button(t(lang, 'b.yesMe'), cb('yes'), 'success'), button(t(lang, 'b.no'), cb('no'))]],
    loud: true,
  })
}

/** An edit of a message that was already sent is not applied on its own: say so and offer [Neu senden]. */
export function editedNotice({ lang: l, cardId } = {}) {
  const lang = resolveLang(l)
  return assemble({ head: [ht(lang, 'm.edited')], rows: [[button(t(lang, 'b.sendAgain'), encodeCallback(CB.notice, cardId, 'send'))]] })
}

/**
 * "💤 PC schläft. Deine Nachrichten warten." (silent). reason 'disabled' when the
 * extension is switched off.
 * @param {{ lang?: string, reason?: 'suspend'|'quit'|'disabled' }} o
 */
export function offlineLine({ lang: l, reason = 'quit' } = {}) {
  const lang = resolveLang(l)
  const r = ['suspend', 'quit', 'disabled'].includes(reason) ? reason : 'quit'
  return assemble({ head: [`${r === 'disabled' ? '⏻' : '💤'} ${ht(lang, `off.${r}`)}`] })
}

/** "Wieder da – 3 Nachrichten nachgeholt." (silent), plus a line when Telegram dropped older updates (> 24 h). */
export function onlineAgain({ lang: l, caughtUp = 0, expired = false } = {}) {
  const lang = resolveLang(l)
  const n = Math.max(0, Math.trunc(Number(caughtUp) || 0))
  return assemble({ head: [n ? htn(lang, 'on.caughtUp', n) : ht(lang, 'on.back')], body: expired ? [ht(lang, 'on.expired')] : [] })
}

/** "Du bist weg · 2 Threads laufen" and a line per thread (silent, once per change to away). */
export function awayLine({ lang: l, running = [] } = {}) {
  const lang = resolveLang(l)
  const list = running.filter(Boolean)
  const body = list.slice(0, 5).map(th => listLine(th))
  if (list.length > 5) body.push(htn(lang, 'd.more', list.length - 5))
  return assemble({ head: [htn(lang, 'away.running', list.length)], body })
}

/**
 * One loud message at the end of quiet hours: "🌅 Über Nacht: 2 Fragen offen, 3 fertig" with the threads listed.
 * @param {{ lang?: string, open?: { thread: ThreadRef, kind: 'question'|'approval'|'plan' }[],
 *   done?: { thread: ThreadRef, durationMs?: number }[], loud?: boolean }} o
 */
export function morningSummary(o) {
  const lang = resolveLang(o.lang)
  const open = (o.open ?? []).filter(Boolean)
  const done = (o.done ?? []).filter(Boolean)
  const count = kind => open.filter(x => x.kind === kind).length
  const parts = []
  const q = count('question') + open.filter(x => !['question', 'approval', 'plan'].includes(x.kind)).length
  if (q) parts.push(tn(lang, 'mo.q', q))
  if (count('approval')) parts.push(tn(lang, 'mo.a', count('approval')))
  if (count('plan')) parts.push(tn(lang, 'mo.p', count('plan')))
  if (done.length) parts.push(tn(lang, 'mo.d', done.length))
  const body = []
  for (const x of open.slice(0, 8)) body.push(listLine(x.thread, t(lang, `what.${['question', 'approval', 'plan'].includes(x.kind) ? x.kind : 'question'}`)))
  if (open.length > 8) body.push(htn(lang, 'd.more', open.length - 8))
  for (const x of done.slice(0, 8)) body.push(listLine(x.thread, Number.isFinite(x.durationMs) ? formatDuration(x.durationMs, lang) : ''))
  if (done.length > 8) body.push(htn(lang, 'd.more', done.length - 8))
  return assemble({
    head: [`🌅 ${ht(lang, 'mo.title', { parts: parts.join(', ') || t(lang, 'mo.nothing') })}`],
    body,
    rows: [[button(t(lang, 'b.overview'), encodeCallback(CB.overview, 'ov', 'show'))]],
    loud: o.loud ?? true,
  })
}

/**
 * A short line from the texts table, for command answers and media replies ('c.unknown', 'm.voice', 'pair.ok' …).
 * @param {{ lang?: string, key: string, params?: Record<string, unknown>, icon?: string, loud?: boolean }} o
 */
export function notice({ lang: l, key, params, icon, loud = false } = {}) {
  const lang = resolveLang(l)
  const text = ht(lang, key, params)
  return assemble({ head: [icon ? `${icon} ${text}` : text], loud })
}

/**
 * What was understood of a voice note (plan 7.1 "Echo"), as a silent reply to it: short ones in one line, long ones
 * folded after the first sentences, so the chat stays readable.
 * @param {{ lang?: string, text: string }} o
 */
export function voiceEcho({ lang: l, text } = {}) {
  const lang = resolveLang(l)
  const [open, close] = lang === 'en' ? ['“', '”'] : ['„', '“']
  const said = cleanText(publicText(text)).replace(/\s+/g, ' ').trim()
  const room = 3600
  const all = said.length > room ? `${said.slice(0, room).replace(/\s+\S*$/, '')} …` : said
  if (all.length <= 280) return assemble({ head: [`🎙 <i>${escapeHtml(open + all + close)}</i>`], loud: false })
  const cut = all.slice(0, 220)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '))
  const first = end > 80 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + ' …'
  const rest = all.slice(first.replace(/ …$/, '').length).trim()
  return {
    text: `🎙 <i>${escapeHtml(open + first)}</i>\n<blockquote expandable>${escapeHtml(rest + close)}</blockquote>`,
    parse_mode: 'HTML',
    disable_notification: true,
  }
}

// ---- long texts ---------------------------------------------------------------------------------------------------

/**
 * @typedef {{ method: 'sendMessage', params: { text: string, parse_mode: 'HTML', disable_notification: boolean, reply_markup?: object } }
 *   | { method: 'sendDocument', params: { caption: string, parse_mode: 'HTML', disable_notification: boolean, reply_markup?: object },
 *       file: { field: 'document', filename: string, contentType: string, data: string } }} Send
 * One Bot API call. The outbox adds chat_id (and message_thread_id) and passes `file` as the multipart upload.
 */

/**
 * Lays out a message whose body may be long (plan K18):
 * - fits → one message;
 * - up to `maxParts` messages → split with tag continuation, "(1/3)" markers, the head on the first part, the
 *   footer on every part (so a reply to any part finds the thread), buttons on the last part, and only the first
 *   part may ring;
 * - more → one .md (or .txt) document whose caption is head + a summary of at most 600 characters + footer.
 * @param {object} o
 * @param {string} [o.lang]
 * @param {string} [o.head] HTML (identity and intent)
 * @param {string} o.body HTML
 * @param {string} [o.foot] HTML (#K7)
 * @param {string} [o.fullText] the original text for the document (Markdown); default: the body as plain text
 * @param {string} [o.filename]
 * @param {object} [o.reply_markup]
 * @param {boolean} [o.loud]
 * @param {number} [o.limit]
 * @param {number} [o.maxParts]
 * @param {number} [o.summaryMax]
 * @returns {Send[]}
 */
export function layoutLong(o) {
  const lang = resolveLang(o.lang)
  const limit = o.limit ?? TEXT_LIMIT
  const maxParts = o.maxParts ?? MAX_PARTS
  const head = fitHtml(String(o.head ?? ''), 600)
  const body = String(o.body ?? '')
  const tag = fitHtml(String(o.foot ?? ''), 200)
  // As on the cards: a blank line between the content and the footer.
  const foot = tag && body ? `\n${tag}` : tag
  const loud = o.loud === true
  const glue = (...xs) => xs.filter(Boolean).join('\n')
  const message = (text, markup, ring) => {
    const params = { text, parse_mode: 'HTML', disable_notification: !ring }
    if (markup) params.reply_markup = markup
    return { method: 'sendMessage', params }
  }

  const whole = glue(head, body, foot)
  if (whole.length <= limit) return [message(whole || '…', o.reply_markup, loud)]

  const budget = limit - head.length - foot.length - 2 - ' (9/9)'.length
  // Each part holds at most `budget` units of body, so a body this long needs more parts than allowed anyway.
  const chunks = body.length > budget * maxParts ? null : splitHtml(body, budget)
  if (chunks && chunks.length <= maxParts) {
    const n = chunks.length
    return chunks.map((c, k) => message(
      glue(k === 0 ? head : '', c + (n > 1 ? ` (${k + 1}/${n})` : ''), foot),
      k === n - 1 ? o.reply_markup : undefined,
      loud && k === 0,
    ))
  }

  const data = o.fullText !== undefined ? cleanText(o.fullText) : htmlToText(body)
  const plain = o.fullText !== undefined ? stripMarkdown(data.slice(0, SUMMARY_SOURCE_MAX)) : data
  const fileLine = `📄 ${ht(lang, 'long.asFile')}`
  const room = CAPTION_LIMIT - glue(head, '', fileLine, foot).length - 4
  let max = Math.max(0, Math.min(o.summaryMax ?? SUMMARY_LIMIT, room))
  let caption
  for (;;) {
    const summary = max > 0 ? escapeHtml(excerpt(plain, max)) : ''
    caption = glue(head, summary, fileLine, foot)
    if (caption.length <= CAPTION_LIMIT || max === 0) break
    max = Math.max(0, max - (caption.length - CAPTION_LIMIT) - 1)
  }
  if (caption.length > CAPTION_LIMIT) caption = fitHtml(caption, CAPTION_LIMIT)
  const filename = safeFilename(o.filename)
  const params = { caption, parse_mode: 'HTML', disable_notification: !loud }
  if (o.reply_markup) params.reply_markup = o.reply_markup
  return [{
    method: 'sendDocument',
    params,
    file: { field: 'document', filename, contentType: filename.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'text/markdown; charset=utf-8', data },
  }]
}

/** A file name Telegram and Windows both accept: letters, digits, dot, dash, underscore; .md unless .txt. */
export function safeFilename(name) {
  let base = cleanLabel(name).replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60)
  if (!base) base = 'antwort.md'
  if (!/\.(md|txt)$/i.test(base)) base += '.md'
  return base
}
