// The download button and the badges under the README's title, as pictures of our own in assets/badges: a badge service that is down for a
// while leaves broken pictures at the top of the page. The release step runs this again, so the version stays right.
//   node tools/badges.mjs            writes assets/badges/*.svg from release.json
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DIR = 'assets/badges'

// Widths of Verdana at 11 px, from the space to "~". They set how wide a badge is; textLength then holds the text to
// that width in every font.
const WIDTHS = [3.87, 4.33, 5.05, 9, 6.99, 11.84, 7.99, 2.95, 5, 5, 6.99, 9, 4, 5, 4, 5, 6.99, 6.99, 6.99, 6.99, 6.99, 6.99, 6.99,
  6.99, 6.99, 6.99, 5, 5, 9, 9, 9, 6, 11, 7.52, 7.54, 7.68, 8.48, 6.96, 6.32, 8.53, 8.27, 4.63, 5, 7.62, 6.12, 9.27, 8.23, 8.66,
  6.63, 8.66, 7.65, 7.52, 6.78, 8.05, 7.52, 10.88, 7.54, 6.77, 7.54, 5, 5, 5, 9, 6.99, 6.99, 6.61, 6.85, 5.73, 6.85, 6.55, 3.87,
  6.85, 6.96, 3.02, 3.79, 6.51, 3.02, 10.7, 6.96, 6.68, 6.85, 6.85, 4.69, 5.73, 4.33, 6.96, 6.51, 9, 6.51, 6.51, 5.78, 6.98, 5,
  6.98, 9]
const width = text => Math.round([...text].reduce((sum, c) => sum + (c === '·' ? 4 : WIDTHS[c.charCodeAt(0) - 32]), 0))
const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// A colour per subject, the same in the badges, the tiles and the headings of the README: [on dark, on white].
export const COLOURS = {
  gold: ['#ffc85a', '#a86f00'],
  blue: ['#6cb8ff', '#0b6bcb'],
  coral: ['#ff9d7a', '#c2491d'],
  violet: ['#bda4ff', '#6f42c1'],
  green: ['#6fd896', '#1a7f45'],
  teal: ['#5fd3cc', '#0f7b76'],
}

// Symbols from Lucide, https://lucide.dev, ISC License, Copyright (c) Lucide Contributors. 24 by 24, drawn as lines.
export const SYMBOLS = {
  tag: '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5"/>',
  layers: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>',
  hammer: '<path d="m15 12-9.373 9.373a1 1 0 0 1-3.001-3L12 9"/><path d="m18 15 4-4"/><path d="m21.5 11.5-1.914-1.914A2 2 0 0 1 19 8.172v-.344a2 2 0 0 0-.586-1.414l-1.657-1.657A6 6 0 0 0 12.516 3H9l1.243 1.243A6 6 0 0 1 12 8.485V10l2 2h1.172a2 2 0 0 1 1.414.586L18.5 14.5"/>',
  'app-window': '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M14 4v4"/><path d="M18 4v4"/><path d="M2 8h20"/>',
  terminal: '<path d="M12 19h8"/><path d="m4 17 6-6-6-6"/>',
  scale: '<path d="M12 3v18"/><path d="m19 8 3 8a5 5 0 0 1-6 0zV7"/><path d="M3 7h1a17 17 0 0 0 8-2 17 17 0 0 0 8 2h1"/><path d="m5 8 3 8a5 5 0 0 1-6 0zV7"/><path d="M7 21h10"/>',
  download: '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
}
const symbol = (name, x, y, size, colour) => `<g transform="translate(${x} ${y}) scale(${size / 24})" fill="none" stroke="${colour}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${SYMBOLS[name]}</g>`

/** Symbol and label on dark, the value on the badge's colour: readable on GitHub's dark and white pages alike. */
export function badge({ label, value, icon, colour }) {
  const [a, b] = [width(label), width(value)]
  if (!Number.isFinite(a + b)) throw new Error(`badge "${label}: ${value}": a character without a width`)
  const fill = COLOURS[colour][0]
  const left = a + 34
  const total = left + b + 18
  const text = (x, length, words, ink) =>
    `<text x="${x}" y="17" textLength="${length}" fill="${ink}">${escape(words)}</text>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="26" viewBox="0 0 ${total} 26" role="img" aria-label="${escape(`${label}: ${value}`)}">
<title>${escape(`${label}: ${value}`)}</title>
<clipPath id="r"><rect width="${total}" height="26" rx="6"/></clipPath>
<g clip-path="url(#r)"><rect width="${total}" height="26" fill="#1b1b20"/><rect x="${left}" width="${b + 18}" height="26" fill="${fill}"/></g>
${symbol(icon, 8, 6.5, 13, fill)}
<g font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11" text-rendering="geometricPrecision">${text(26, a, label, '#e6e6ea')}${text(left + 9, b, value, '#15130e')}</g>
</svg>
`
}

/** The one thing to press on the page. */
export function button({ label, icon }) {
  const total = 268
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="52" viewBox="0 0 ${total} 52" role="img" aria-label="${escape(label)}">
<title>${escape(label)}</title>
<rect width="${total}" height="52" rx="12" fill="${COLOURS.gold[0]}"/>
${symbol(icon, 26, 15, 22, '#15130e')}
<text x="154" y="32" text-anchor="middle" font-family="Segoe UI,system-ui,-apple-system,Roboto,Helvetica,Arial,sans-serif" font-size="17" font-weight="600" fill="#15130e">${escape(label)}</text>
</svg>
`
}

export function badges({ version, upstream }) {
  return {
    'download.svg': button({ label: 'Download for Windows', icon: 'download' }),
    'release.svg': badge({ label: 'release', value: `v${version}`, icon: 'tag', colour: 'gold' }),
    't3-code.svg': badge({ label: 'based on T3 Code', value: upstream, icon: 'layers', colour: 'violet' }),
    'build.svg': badge({ label: 'built', value: 'in public', icon: 'hammer', colour: 'green' }),
    'windows.svg': badge({ label: 'Windows', value: 'x64', icon: 'app-window', colour: 'blue' }),
    'linux.svg': badge({ label: 'Linux', value: 'beta', icon: 'terminal', colour: 'teal' }),
    'license.svg': badge({ label: 'license', value: 'free to use · all rights reserved', icon: 'scale', colour: 'coral' }),
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const made = badges(JSON.parse(fs.readFileSync(path.join(ROOT, 'release.json'), 'utf8')))
  fs.mkdirSync(path.join(ROOT, DIR), { recursive: true })
  for (const [name, svg] of Object.entries(made)) fs.writeFileSync(path.join(ROOT, DIR, name), svg)
  console.log(`${Object.keys(made).length} badges in ${DIR}`)
}
