// The parts of the web page (site/) that come out of the app itself, so that the page cannot show what the app does not
// have: the figures of the token bar (VoidFigures.tsx) and the cards of Telegram Remote, in English and German, built
// by the bot's own code. Only the threads are made up. Run it again when one of the two changes:
//   cd tools/video && npm ci && cd ../..      (once: React and esbuild come from there)
//   node tools/site-material.mjs             writes site/material/
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { composeDone, NO_FACTS } from '../void/features/telegram/lib/donecard.mjs'
import { approvalCard, awayLine, closedCard, morningSummary } from '../void/features/telegram/lib/render.mjs'
import { createImageRenderer } from '../void/features/telegram/lib/imagecards.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'site/material')
fs.mkdirSync(OUT, { recursive: true })

// ---- the figures ----

const video = createRequire(path.join(ROOT, 'tools/video/package.json'))
const { buildSync } = video('esbuild')
const SOURCE = path.join(ROOT, 'void/web/apps/web/src/components/void/VoidFigures.tsx')
const bundle = path.join(ROOT, 'tools/video/build/site-figures.cjs')
buildSync({
  stdin: {
    contents: `import { renderToStaticMarkup } from 'react-dom/server'; import { createElement } from 'react'
      import { VoidFigure } from ${JSON.stringify(SOURCE)}
      export const draw = props => renderToStaticMarkup(createElement(VoidFigure, props))`,
    resolveDir: path.join(ROOT, 'tools/video'),
  },
  bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', outfile: bundle, nodePaths: [path.join(ROOT, 'tools/video/node_modules')], logLevel: 'error',
})
const { draw } = createRequire(import.meta.url)(bundle)
const figures = {}
for (const kind of ['prompti', 'funkel', 'voidf']) {
  for (const [pose, mood] of [['type', 'calm'], ['think', 'worried'], ['cold', 'calm'], ['error', 'worried'], ['sleep', 'calm'], ['done', 'calm']]) {
    // Every drawing on one page needs ids of its own.
    figures[`${kind}-${pose}`] = draw({ kind, pose, mood, label: '' }).replaceAll(/vf-([gc])-[\w-]*/g, `vf-$1-${kind}-${pose}`).replace(' role="img" aria-label=""', ' aria-hidden="true"')
  }
}
fs.writeFileSync(path.join(OUT, 'figures.json'), `${JSON.stringify(figures, null, 1)}\n`)

// Clawd, for Claude: drawn by the copy of Token Optimizer that Void Code ships, in the light colours as in the app. The
// drawings are under its licence, therefore in a folder of their own.
const { clawdSvg, LIGHT } = await import('../void/features/token-optimizer/plugin/desktop/token-optimizer-desktop/src/clawd.ts')
const clawd = {}
for (const [pose, mood] of [['type', 'calm'], ['think', 'worried'], ['cold', 'calm'], ['error', 'worried']]) {
  const svg = clawdSvg(pose, mood, { animate: true, palette: LIGHT, fadeIn: false })
  // Without <title>: it would show as a hover tooltip.
  clawd[`clawd-${pose}`] = svg.slice(0, svg.indexOf('<title>')).replace(/ role="img" aria-label="[^"]*"/, ' aria-hidden="true"') + svg.slice(svg.indexOf('</title>') + 8)
}
fs.writeFileSync(path.join(ROOT, 'site/clawd/clawd.json'), `${JSON.stringify(clawd, null, 1)}\n`)

// ---- Telegram ----

const MIN = 60_000
const at = (hour, minute, day = 28) => Date.UTC(2026, 11, day, hour, minute)
const TITLES = {
  en: { invoices: 'Invoices as PDF', search: 'Faster product search', nightly: 'Nightly dependency check', ci: 'Fix the failing build', reason: 'Install the PDF library', answer: 'Every order now has an invoice as a PDF, and all 52 tests pass.' },
  de: { invoices: 'Rechnungen als PDF', search: 'Schnellere Produktsuche', nightly: 'Nächtliche Prüfung der Pakete', ci: 'Roten Build reparieren', reason: 'Die PDF-Bibliothek installieren', answer: 'Zu jeder Bestellung gibt es jetzt eine Rechnung als PDF, alle 52 Tests sind grün.' },
}
const images = createImageRenderer({ log: (level, words) => console.error(level, words) })
const cards = {}
for (const [lang, words] of Object.entries(TITLES)) {
  const same = { lang, timeZone: 'UTC' }
  const thread = (title, handle, provider = 'claudeAgent') => ({ title, project: 'Shop', handle, provider })
  const INVOICES = thread(words.invoices, 'M2'), SEARCH = thread(words.search, 'T5', 'codex')
  const NIGHTLY = thread(words.nightly, 'N1', 'codex'), CI = thread(words.ci, 'C3')
  const limit = (kind, hours, percent, resetsAt) => ({ kind, hours, label: null, group: null, percent, resetsAt, minutes: null, elapsed: null })
  const done = composeDone({
    ...same, thread: INVOICES, view: 'flat', now: at(22, 31), detail: 'summary', pictures: true, source: words.answer, text: words.answer,
    durationMs: 12 * MIN, startedAt: at(22, 19), completedAt: at(22, 31),
    facts: { ...NO_FACTS, files: { count: 6, additions: 214, deletions: 12, files: [], partial: false }, context: 41, limits: [limit('hours', 5, 38, at(1, 20, 29)), limit('week', null, 22, at(9, 0, 30))] },
  })
  const png = await images.render({ ...done.image.spec, now: at(22, 31) })
  if (!png) throw new Error('the picture could not be drawn')
  fs.writeFileSync(path.join(OUT, `telegram-done-${lang}.png`), png)
  const view = new DataView(png.buffer, png.byteOffset)
  const card = msg => ({ text: msg.text, buttons: msg.reply_markup?.inline_keyboard?.map(line => line.map(({ text, style }) => ({ text, style }))) ?? [] })
  cards[lang] = {
    away: card(awayLine({ ...same, running: [INVOICES, SEARCH] })),
    approval: card(approvalCard({ ...same, thread: INVOICES, cardId: 'a1', requestKind: 'command', command: 'npm install pdf-lib', reason: words.reason, supportsFeedback: true })),
    approved: card(closedCard({ ...same, thread: INVOICES, state: 'approved', at: at(22, 19) })),
    done: { ...card(done.image.caption), width: view.getUint32(16), height: view.getUint32(20) },
    morning: card(morningSummary({ ...same, open: [], done: [{ thread: SEARCH, durationMs: 41 * MIN }, { thread: NIGHTLY, durationMs: 6 * MIN }, { thread: CI, durationMs: 9 * MIN }] })),
  }
}
await images.stop()
fs.writeFileSync(path.join(OUT, 'telegram.json'), `${JSON.stringify(cards, null, 1)}\n`)
console.log(`${Object.keys(figures).length} figures and the cards of Telegram Remote → site/material`)
