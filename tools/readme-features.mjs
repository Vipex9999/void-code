// The README's feature list comes from the extensions themselves: every
// void/features/<id>/feature.json with a "readme" block is one feature, so a new extension shows up by itself.
//
//   "readme": { "order": 10, "text": "what it does", "points": ["**Lead.** …"],
//               "media": [{ "src": "assets/x.webp", "alt": "what it shows", "caption": "one line under it",
//                           "avif": "assets/x.avif", "still": "assets/x-still.webp" }] }     (these two for a film)
//
//   node tools/readme-features.mjs          rewrites the part of README.md between the feature markers
//   node tools/readme-features.mjs --check  only checks it (void/tests/readme.test.mjs does the same in the build)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { heading } from './readme-tiles.mjs'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const START = '<!-- features:start · made by tools/readme-features.mjs from void/features/*/feature.json, do not edit by hand -->'
export const END = '<!-- features:end -->'

/** Every extension with a "readme" block, in their "order", then by folder name. */
export function loadFeatures(root = ROOT) {
  const dir = path.join(root, 'void/features')
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, 'feature.json')))
    .map(entry => ({ id: entry.name, ...JSON.parse(fs.readFileSync(path.join(dir, entry.name, 'feature.json'), 'utf8')) }))
    .filter(feature => feature.readme)
    .sort((a, b) => (a.readme.order ?? 100) - (b.readme.order ?? 100) || a.id.localeCompare(b.id))
}

const quote = text => text.replace(/"/g, '&quot;')

/** A picture or film. AVIF makes a film a quarter as big; the WebP is for browsers without it, and who has asked their
 *  system for less motion gets the still picture. */
export function picture({ src, alt, avif, still }) {
  const img = `<img src="${src}" alt="${quote(alt)}" width="100%" />`
  if (!avif && !still) return img
  return ['<picture>', still && `<source media="(prefers-reduced-motion: reduce)" srcset="${still}" />`,
    avif && `<source type="image/avif" srcset="${avif}" />`, img, '</picture>'].filter(Boolean).join('')
}

/** The first points stand open, the rest unfolds: one look at a feature fits on one screen. */
const OPEN = 3

export function section(features) {
  const parts = features.map(feature => {
    const points = feature.readme.points.map(point => `- ${point}`)
    const open = points.length > OPEN + 1 ? OPEN : points.length
    return [
      heading(feature.id, feature.name),
      '',
      feature.readme.text,
      ...(feature.readme.media ?? []).flatMap(item => [
        '',
        `<p align="center">${picture(item)}<br /><sub>${item.caption}</sub></p>`,
      ]),
      '',
      ...points.slice(0, open),
      ...(open < points.length
        ? ['', '<details>', `<summary><strong>More about ${feature.name}</strong></summary>`, '', ...points.slice(open), '', '</details>']
        : []),
    ].join('\n')
  })
  return [START, '', parts.join('\n\n'), '', END].join('\n')
}

export function withSection(readme, features) {
  const start = readme.indexOf(START)
  const end = readme.indexOf(END)
  if (start < 0 || end < start) throw new Error('README.md has no feature markers')
  return readme.slice(0, start) + section(features) + readme.slice(end + END.length)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = path.join(ROOT, 'README.md')
  const readme = fs.readFileSync(file, 'utf8')
  const next = withSection(readme, loadFeatures())
  if (process.argv.includes('--check')) {
    if (next !== readme) {
      console.error('README.md is behind void/features/*/feature.json: run node tools/readme-features.mjs')
      process.exit(1)
    }
  } else if (next !== readme) {
    fs.writeFileSync(file, next)
    console.log('README.md: feature list updated.')
  }
}
