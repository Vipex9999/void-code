// The README's feature list and the feature animation come from the extensions themselves: every
// void/features/<id>/feature.json with a "readme" block is one feature, so a new extension shows up by itself.
//
//   "readme": { "order": 10, "tagline": "one line for the animation", "text": "what it does", "points": ["**Lead.** …"] }
//
//   node tools/readme-features.mjs          rewrites the part of README.md between the feature markers
//   node tools/readme-features.mjs --check  only checks it (void/tests/readme.test.mjs does the same in the build)
//   python tools/features-anim.py           draws assets/features.gif from the same data (needs Windows fonts)
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const START = '<!-- features:start · made by tools/readme-features.mjs from void/features/*/feature.json, do not edit by hand -->'
export const END = '<!-- features:end -->'
export const TAGLINE_MAX = 60

/** Every extension with a "readme" block, in their "order", then by folder name. */
export function loadFeatures(root = ROOT) {
  const dir = path.join(root, 'void/features')
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, 'feature.json')))
    .map(entry => ({ id: entry.name, ...JSON.parse(fs.readFileSync(path.join(dir, entry.name, 'feature.json'), 'utf8')) }))
    .filter(feature => feature.readme)
    .sort((a, b) => (a.readme.order ?? 100) - (b.readme.order ?? 100) || a.id.localeCompare(b.id))
}

export function section(features) {
  const parts = features.map(feature => [
    `### ${feature.name}`,
    '',
    feature.readme.text,
    '',
    ...feature.readme.points.map(point => `- ${point}`),
  ].join('\n'))
  return [START, '', parts.join('\n\n'), '', END].join('\n')
}

/** What the animation shows; its hash says whether assets/features.gif is up to date. */
export const animInput = features => features.map(feature => ({ name: feature.name, tagline: feature.readme.tagline }))
export const animHash = features => crypto.createHash('sha256').update(JSON.stringify(animInput(features))).digest('hex')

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
