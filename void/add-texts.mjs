// Step 1c, after rename-texts.mjs: German for the texts of our own pages (void/web).
//   node void/add-texts.mjs <checkout>
// T3 Code keys translations by a hash of the English text (and its context). rename-texts.mjs has just written
// apps/web's English catalog with every text, ours included; here each of our texts gets its German from
// void/i18n/de.json (English → German). Other languages show the English. A text of ours without German, or
// with other {placeholders} than the English, stops the build. The desktop app's catalog is complete in German, so there
// every text without one is ours (void/names-source.mjs and the like put them into T3 Code's files).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { voidSettingsTexts } from './settings-pages.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(process.argv[2] ?? '')
const dir = path.join(ROOT, 'apps/web/src/i18n/translations')
const json = f => JSON.parse(fs.readFileSync(f, 'utf8'))
const en = json(path.join(dir, 'en.json'))
const de = json(path.join(dir, 'de.json'))
const german = json(path.join(HERE, 'i18n/de.json'))

// Every literal our page files and search entry hand to gt()/msg(), plus the extension names (brand names).
const files = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)])
// The settings group "Void Code": labels and search terms that apply-source writes into T3 Code's files.
const ours = new Set(voidSettingsTexts())
for (const file of files(path.join(HERE, 'web')).filter(f => !/\.test\.tsx?$/.test(f))) {
  const source = fs.readFileSync(file, 'utf8')
  for (const m of source.matchAll(/\b(?:gt|msg)\(\s*"((?:[^"\\]|\\.)*)"/g)) ours.add(JSON.parse(`"${m[1]}"`))
  // Since T3 Code 0.1.14 (gt 3): gt`Turn ${{ name: extension.name }} on`, optionally gt({ context: "…" })`…`.
  // Written as "Turn {name} on" here, the way void/i18n/de.json has it.
  for (const m of source.matchAll(/\b(?:gt|msg)(?:\(\s*\{\s*context:\s*"(?:[^"\\]|\\.)*"\s*\}\s*\))?`((?:[^`\\]|\\.)*)`/g)) {
    ours.add(m[1].replace(/\$\{\{\s*(\w+)(?:\s*:[^}]*)?\s*\}\}/g, '{$1}').replace(/\\(.)/g, '$1'))
  }
  for (const m of source.matchAll(/<T>([^<{]+)<\/T>/g)) ours.add(m[1].trim())
}
const names = fs.readdirSync(path.join(HERE, 'features'), { withFileTypes: true })
  .filter(e => e.isDirectory())
  .map(e => json(path.join(HERE, 'features', e.name, 'feature.json')).name)
for (const name of names) {
  ours.add(name)
  german[name] ??= name
}

const placeholders = s => [...String(s).matchAll(/\{(\w+)/g)].map(m => m[1]).sort().join(',')
const problems = []
let added = 0, desktopAdded = 0
const found = new Set()
// gt 3 stores a text with values as parts: [["name"], " is on."] is "{name} is on.".
const flat = v => typeof v === 'string' ? v
  : Array.isArray(v) && v.every(p => typeof p === 'string' || (Array.isArray(p) && p.length === 1 && typeof p[0] === 'string'))
    ? v.map(p => typeof p === 'string' ? p : `{${p[0]}}`).join('')
    : null
const parts = s => s.split(/(\{\w+\})/).filter(Boolean).map(p => /^\{\w+\}$/.test(p) ? [p.slice(1, -1)] : p)
for (const [key, entry] of Object.entries(en)) {
  const text = flat(entry)
  if (text === null || !ours.has(text)) continue
  found.add(text)
  if (de[key] !== undefined) continue // T3 Code already translates this exact text (e.g. "Try again").
  const value = german[text]
  if (value === undefined) problems.push(`no German for ${JSON.stringify(text)}`)
  else if (placeholders(value) !== placeholders(text)) problems.push(`placeholders differ: ${JSON.stringify(text)} -> ${JSON.stringify(value)}`)
  else {
    de[key] = typeof entry === 'string' ? value : parts(value)
    added++
  }
}
const desktopDir = path.join(ROOT, 'apps/desktop/src/i18n/translations')
const desktopDe = json(path.join(desktopDir, 'de.json'))
for (const [key, entry] of Object.entries(json(path.join(desktopDir, 'en.json')))) {
  if (desktopDe[key] !== undefined) continue
  const text = flat(entry)
  const value = german[text]
  if (value === undefined) problems.push(`no German for the desktop app's ${JSON.stringify(entry)}`)
  else if (placeholders(value) !== placeholders(text)) problems.push(`placeholders differ: ${JSON.stringify(text)} -> ${JSON.stringify(value)}`)
  else {
    desktopDe[key] = typeof entry === 'string' ? value : parts(value)
    desktopAdded++
  }
}
for (const text of ours) if (!found.has(text)) problems.push(`not in the English catalog (did gt generate see our files?): ${JSON.stringify(text)}`)
// The desktop app has a catalog of its own. A text apply-source writes there anew has lost T3 Code's translation; its
// German is in void/i18n/de.json as well.
const desktop = path.join(ROOT, 'apps/desktop/src/i18n/translations')
const desktopEn = json(path.join(desktop, 'en.json')), desktopDe = json(path.join(desktop, 'de.json'))
for (const [key, entry] of Object.entries(desktopEn)) {
  const text = flat(entry)
  if (text === null || desktopDe[key] !== undefined || german[text] === undefined) continue
  desktopDe[key] = typeof entry === 'string' ? german[text] : parts(german[text])
  added++
}
if (problems.length) {
  console.error(problems.join('\n'))
  throw new Error(`${problems.length} problems adding German texts`)
}
fs.writeFileSync(path.join(desktop, 'de.json'), JSON.stringify(desktopDe, null, 2) + '\n')
fs.writeFileSync(path.join(dir, 'de.json'), JSON.stringify(de, null, 2) + '\n')
fs.writeFileSync(path.join(desktopDir, 'de.json'), JSON.stringify(desktopDe, null, 2) + '\n')
console.log(`Void Code: ${added} German texts added for our pages (${ours.size} texts of ours, the rest T3 Code already has), ${desktopAdded} for the desktop app.`)
