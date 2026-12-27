// The cards for the Telegram film, made by Telegram Remote itself: the same code that writes to a real chat builds
// their texts, buttons and pictures (void/features/telegram/lib), so the film cannot show what the bot does not send.
// Only the threads are made up. No bot, no Telegram, no running Void Code.
//   node telegram-cards.mjs <out dir>       then: node render.mjs Telegram <out dir> ../../assets/telegram.webp
import fs from 'node:fs'
import path from 'node:path'
import { composeDone, NO_FACTS } from '../../void/features/telegram/lib/donecard.mjs'
import { approvalCard, closedCard, overviewCard } from '../../void/features/telegram/lib/render.mjs'
import { createImageRenderer } from '../../void/features/telegram/lib/imagecards.mjs'

if (!process.argv[2]) throw new Error('usage: node telegram-cards.mjs <out dir>')
const out = path.resolve(process.argv[2])
fs.mkdirSync(out, { recursive: true })

const MIN = 60_000
const at = (hour, minute) => Date.UTC(2026, 11, 28, hour, minute)
const same = { lang: 'en', timeZone: 'UTC' }
const thread = (title, project, handle, provider = 'claudeAgent') => ({ title, project, handle, provider })
const MIGRATION = thread('Database migration', 'Garden Planner', 'Q4', 'codex')
const LOGIN = thread('Login refactor', 'Web Shop', 'K7')
const INVOICES = thread('Invoices as PDF', 'Web Shop', 'M2')
const SEARCH = thread('Repair the search', 'Recipe Book', 'T5', 'antigravity')

const images = createImageRenderer({ log: (level, text) => console.error(level, text) })
const cards = {}
const add = (name, msg, image = null) => { cards[name] = { text: msg.text, buttons: msg.reply_markup?.inline_keyboard?.map(row => row.map(({ text, style }) => ({ text, style }))) ?? [], image } }
const draw = async (name, spec) => {
  const png = await images.render(spec)
  if (!png) throw new Error(`${name}: the picture could not be drawn`)
  fs.writeFileSync(path.join(out, `telegram-${name}.png`), png)
  const view = new DataView(png.buffer, png.byteOffset)
  return { file: `telegram-${name}.png`, width: view.getUint32(16), height: view.getUint32(20) }
}

// 1 · An approval, and the same card once it is answered.
add('approval', approvalCard({
  ...same, thread: MIGRATION, cardId: 'a1', requestKind: 'command', command: 'npm run db:migrate -- --env=staging', reason: 'Apply the new schema', supportsFeedback: true,
}))
add('approved', closedCard({ ...same, thread: MIGRATION, state: 'approved', at: at(14, 34) }))

// 2 · A finished run, as a picture.
const limit = (kind, hours, percent, resetsAt) => ({ kind, hours, label: null, group: null, percent, resetsAt, minutes: null, elapsed: null })
const answer = 'The sign-in now runs through one service, and all 38 tests are green.'
const done = composeDone({
  ...same, thread: LOGIN, view: 'flat', now: at(14, 46), detail: 'summary', pictures: true, source: answer, text: answer,
  durationMs: 12 * MIN, startedAt: at(14, 34), completedAt: at(14, 46),
  facts: { ...NO_FACTS, files: { count: 7, additions: 197, deletions: 87, files: [], partial: false }, context: 41, limits: [limit('hours', 5, 62, at(16, 20)), limit('week', null, 84, at(9, 0) + 2 * 24 * 60 * MIN)] },
})
add('done', done.image.caption, await draw('done', { ...done.image.spec, now: at(14, 46) }))

// 3 · /threads: who waits, how far the others are.
const now = at(14, 52)
const board = {
  ...same, now,
  waiting: [{ thread: MIGRATION, kind: 'question', since: now - 3 * MIN }],
  working: [
    { thread: INVOICES, startedAt: now - 24 * MIN, steps: { done: 5, total: 8, current: 'Adjust the print layout' } },
    { thread: SEARCH, startedAt: now - 6 * MIN, steps: { done: 1, total: 4, current: 'Reproduce the bug' } },
  ],
}
add('threads', overviewCard({ ...board, doneToday: 4, pictured: true }), await draw('threads', { kind: 'board', ...board }))

await images.stop()
fs.writeFileSync(path.join(out, 'telegram.json'), `${JSON.stringify({ cards }, null, 2)}\n`)
console.log(`${Object.keys(cards).join(', ')} → ${out}`)
