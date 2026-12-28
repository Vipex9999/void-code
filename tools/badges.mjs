// The badges under the README's title, as pictures of our own in assets/badges: a badge service that is down for a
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

export function badge({ label, value, gold = false }) {
  const [a, b] = [width(label), width(value)]
  if (!Number.isFinite(a + b)) throw new Error(`badge "${label}: ${value}": a character without a width`)
  const left = a + 16
  const total = left + b + 16
  const text = (x, length, words, fill) =>
    `<text x="${x}" y="15" textLength="${length}" fill="${fill}">${escape(words)}</text>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="22" role="img" aria-label="${escape(`${label}: ${value}`)}">
<title>${escape(`${label}: ${value}`)}</title>
<clipPath id="r"><rect width="${total}" height="22" rx="5"/></clipPath>
<g clip-path="url(#r)"><rect width="${total}" height="22" fill="#17171a"/><rect x="${left}" width="${b + 16}" height="22" fill="${gold ? '#ffc85a' : '#34343a'}"/></g>
<rect x=".5" y=".5" width="${total - 1}" height="21" rx="4.5" fill="none" stroke="${gold ? '#ffc85a' : '#45454d'}"/>
<g font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11" text-rendering="geometricPrecision">${text(8, a, label, '#d6d6da')}${text(left + 8, b, value, gold ? '#1c1508' : '#ffffff')}</g>
</svg>
`
}

export function badges({ version, upstream }) {
  return {
    'release.svg': badge({ label: 'release', value: `v${version}`, gold: true }),
    't3-code.svg': badge({ label: 'based on T3 Code', value: upstream }),
    'build.svg': badge({ label: 'built', value: 'in public' }),
    'windows.svg': badge({ label: 'Windows', value: 'x64' }),
    'license.svg': badge({ label: 'license', value: 'free to use · all rights reserved' }),
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const made = badges(JSON.parse(fs.readFileSync(path.join(ROOT, 'release.json'), 'utf8')))
  fs.mkdirSync(path.join(ROOT, DIR), { recursive: true })
  for (const [name, svg] of Object.entries(made)) fs.writeFileSync(path.join(ROOT, DIR, name), svg)
  console.log(`${Object.keys(made).length} badges in ${DIR}`)
}
