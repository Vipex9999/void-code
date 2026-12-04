// Which releases to take down: those at or below <last>, once at least <min> releases are newer than it.
//   gh release list --json tagName --jq '.[].tagName' | node tools/retire-releases.mjs v0.1.13-void.9 3
// Prints one tag per line. Only the releases go; their git tags stay, because the release workflow reads the
// tags to number the next version.
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { compareVersions } from '../void/extensions/whats-new.mjs'

const VERSION = /^v?\d+\.\d+\.\d+(-void\.\d+)?$/

export function toRetire(tags, last, min) {
  const known = tags.map(tag => tag.trim()).filter(tag => VERSION.test(tag))
  const newer = known.filter(tag => compareVersions(tag, last) > 0)
  if (newer.length < min) return []
  return known.filter(tag => compareVersions(tag, last) <= 0)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [last, min] = process.argv.slice(2)
  if (!last || !VERSION.test(last) || !(Number(min) > 0)) {
    console.error('usage: … | retire-releases.mjs <last tag to retire> <newer releases needed>')
    process.exit(2)
  }
  for (const tag of toRetire(fs.readFileSync(0, 'utf8').split('\n'), last, Number(min))) console.log(tag)
}
