// Where computer use spends its time, from the figures the service keeps (void/features/computer-use/metrics.mjs).
// Reads one file, sends nothing anywhere.
//   node tools/computer-use-timing.mjs [metrics.jsonl]
//   node tools/computer-use-timing.mjs [metrics.jsonl] --a 2026-12-01..2026-12-10 --b 2026-12-11..
// Without a file: the one of the installed app. A period is from..to, either end may be left out, days count whole.
// One line in the file is one call of the model, taken here as one round.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Longer than this between two calls of a takeover is not the model thinking (an approval, the user).
const THINKING_LIMIT_MS = 120_000
// Rounds with only these look at the screen or wait; they move nothing.
const LOOKING = new Set(['screenshot', 'read_screen', 'zoom', 'wait', 'wait_for', 'cursor_position'])
const HANDS = new Set(['left_click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'mouse_move', 'left_click_drag', 'left_mouse_down', 'left_mouse_up', 'scroll', 'type', 'key', 'hold_key', 'open_application', 'write_clipboard'])

export function parseLines(content) {
  const calls = []
  for (const line of content.split('\n')) {
    try {
      const call = JSON.parse(line)
      if (call && Number.isFinite(Date.parse(call.at)) && Number.isFinite(call.ms) && typeof call.tool === 'string') calls.push(call)
    } catch {}
  }
  return calls
}

/** "from..to" as [from, to) in milliseconds; a day as `to` counts whole. */
export function parsePeriod(text) {
  const parts = String(text).split('..')
  const time = value => {
    const at = Date.parse(value)
    if (Number.isNaN(at)) throw new Error(`Not a date: ${value}`)
    return at
  }
  if (parts.length !== 2) throw new Error(`Not a period (from..to): ${text}`)
  const [from, to] = parts
  return [from ? time(from) : -Infinity, to ? time(to) + (/^\d{4}-\d\d-\d\d$/.test(to) ? 86_400_000 : 0) : Infinity]
}

const sum = (list, value) => list.reduce((total, item) => total + (value(item) || 0), 0)
const median = values => {
  const sorted = values.toSorted((a, b) => a - b)
  if (!sorted.length) return 0
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
const stepsOf = call => (call.tool === 'computer_batch' ? (call.steps ?? []) : [call.tool])

export function analyze(calls, [from, to] = [-Infinity, Infinity]) {
  const list = calls.filter(c => Date.parse(c.at) >= from && Date.parse(c.at) < to).toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))
  let thinkingMs = 0
  let gaps = 0
  const ends = new Map()
  for (const call of list) {
    if (!Number.isInteger(call.take)) continue
    const start = Date.parse(call.at)
    const gap = start - ends.get(call.take)
    if (gap >= 0 && gap <= THINKING_LIMIT_MS) {
      thinkingMs += gap
      gaps++
    }
    ends.set(call.take, start + call.ms)
  }
  const looking = list.filter(c => stepsOf(c).length && stepsOf(c).every(step => LOOKING.has(step)))
  const errors = {}
  for (const call of list) if (call.error) errors[call.error] = (errors[call.error] ?? 0) + 1
  const callMs = sum(list, c => c.ms)
  const waitMs = sum(list, c => c.waitMs)
  const engineMs = sum(list, c => c.engineMs)
  const pauseMs = sum(list, c => c.pauseMs)
  const settleMs = sum(list, c => c.settleMs)
  // Older lines name only the bytes of their pictures.
  const sized = !list.some(c => c.imageBytes > 0 && !c.imagePixels)
  return {
    rounds: list.length,
    takes: ends.size,
    thinkingMs,
    thinkingPerGapMs: gaps ? thinkingMs / gaps : 0,
    waitMs,
    runningMs: callMs - waitMs,
    engineMs,
    settleMs,
    pauseMs,
    otherMs: Math.max(0, callMs - waitMs - engineMs - pauseMs),
    totalMs: thinkingMs + callMs,
    handsPerRound: list.length ? sum(list, c => stepsOf(c).filter(step => HANDS.has(step)).length) / list.length : 0,
    lookingRounds: looking.length,
    lookingMs: sum(looking, c => c.ms),
    medianCallMs: median(list.map(c => c.ms)),
    medianPictureBytes: median(list.map(c => c.imageBytes).filter(bytes => bytes > 0)),
    pixelsPerRound: sized && list.length ? sum(list, c => c.imagePixels) / list.length : null,
    errors,
  }
}

const seconds = ms => `${(ms / 1000).toFixed(1)} s`
// What pictures cost Claude: about one token for each 28 × 28 pixels.
const tokens = pixels => (pixels === null ? 'not measured' : `about ${Math.round(pixels / 784)} tokens`)
const share = (part, whole) => `${whole ? Math.round((100 * part) / whole) : 0} %`
const timed = (ms, whole) => `${seconds(ms)} (${share(ms, whole)})`

const ROWS = [
  ['Rounds', r => String(r.rounds)],
  ['Takeovers', r => String(r.takes)],
  ['Total time', r => seconds(r.totalMs)],
  ['  model thinking', r => timed(r.thinkingMs, r.totalMs)],
  ['  waiting (wait)', r => timed(r.waitMs, r.totalMs)],
  ['  running', r => timed(r.runningMs, r.totalMs)],
  ['    in the engine', r => seconds(r.engineMs)],
  ['      waiting for a quiet screen', r => seconds(r.settleMs)],
  ['    own pauses', r => seconds(r.pauseMs)],
  ['    rest', r => seconds(r.otherMs)],
  ['Thinking per round', r => seconds(r.thinkingPerGapMs)],
  ['Actions per round', r => r.handsPerRound.toFixed(1)],
  ['Looking-only rounds', r => `${r.lookingRounds} (${share(r.lookingRounds, r.rounds)}), ${seconds(r.lookingMs)}`],
  ['Call, median', r => seconds(r.medianCallMs)],
  ['Picture, median', r => `${Math.round(r.medianPictureBytes / 1000)} KB`],
  ['Pictures per round', r => tokens(r.pixelsPerRound)],
  ['Errors', r => Object.entries(r.errors).map(([kind, n]) => `${kind} ${n}`).join(', ') || 'none'],
]

/** A table with one column per result. */
export function report(results, titles = []) {
  const rows = [...(titles.length ? [['', ...titles]] : []), ...ROWS.map(([label, value]) => [label, ...results.map(value)])]
  const widths = rows[0].map((_, i) => Math.max(...rows.map(row => row[i].length)))
  return rows.map(row => row.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()).join('\n')
}

function main(args) {
  let file = path.join(os.homedir(), '.void', 'void', 'computer-use', 'metrics.jsonl')
  const periods = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--a' || args[i] === '--b') periods.push({ title: args[i + 1], period: parsePeriod(args[++i]) })
    else file = args[i]
  }
  const calls = parseLines(fs.readFileSync(file, 'utf8'))
  if (!periods.length) return console.log(report([analyze(calls)]))
  console.log(report(periods.map(p => analyze(calls, p.period)), periods.map(p => p.title)))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
