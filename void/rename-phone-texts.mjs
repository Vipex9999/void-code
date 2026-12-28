// The phone app's texts: T3 Code's name becomes ours, in English and in every translation, and our own texts get German.
//   node void/rename-phone-texts.mjs <checkout> before     after apply-source.mjs, before rename-texts.mjs
//   node void/rename-phone-texts.mjs <checkout>            after rename-texts.mjs and add-texts.mjs
//
// Why two steps: a translation is found by a hash of its English text. rename-texts.mjs changes texts in the packages both
// apps share, but only moves the PC app's catalogs along. So the first step writes down what the phone app's texts are
// called before, and the second moves the phone app's translations to their new places. Nothing may get lost on the way.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { leftoverCommand, leftoverT3, namesOurCommand, renameCommand, renameCommandsInSource, renameFormalGerman, renameRestOfT3, renameSourceLine, renameText, renameWays } from './text-rules.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** The only file that names what the app is built from, and says so (void/phone). */
const KEEP = new Set(['features/settings/SettingsLegalRouteScreen.tsx'])

// The phone's hints name its own pages ("Settings → Environments" is one of them) and so stay as they are. These few mean
// the PC app, whose pages have other names in Void Code (void/text-rules.mjs has them for the PC's own hints).
const PC_WAYS = [
  [/\bSettings → Access in (?=T3 Code|Void Code)/g, 'Settings → Connections → Sharing & access in '],
  [/\bEinstellungen → Zugriff\b/g, 'Einstellungen → Verbindungen → Freigabe & Zugriff'],
  [/\bweb or desktop Settings → Providers\b/g, 'web or desktop Settings → Agents → Providers'],
  [/\bDesktop-Einstellungen unter Anbieter\b/g, 'Desktop-Einstellungen unter Agenten → Anbieter'],
]
// Who reads a report must stay true: "T3 Code team" is T3's, not ours. text-rules.mjs knows the short form.
const TEAM = [[/\bT3 Code team\b/g, 'T3 team'], [/\bT3[ -]Code-Team\b/g, 'T3-Team']]
const replaceAll = (text, rules) => rules.reduce((s, [from, to]) => s.replace(from, to), text)

/** One text of the phone app, English or German. */
export const renamePhoneText = (text, name) => renameText(replaceAll(replaceAll(text, PC_WAYS), TEAM), name)

/** A source file of the phone app. Comments stay; what is shown changes. */
export const renamePhoneSource = (source, name) => {
  const line = l => /^\s*(\/\/|\*|\/\*)/.test(l) ? l : renameSourceLine(replaceAll(replaceAll(l, PC_WAYS), TEAM), name)
  return renameCommandsInSource(source.split('\n').map(line).join('\n'))
}

const deep = (v, fn) => typeof v === 'string' ? fn(v) : Array.isArray(v) ? v.map(x => deep(x, fn)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, fn)])) : v

/** gt stores a text with values as parts: [["name"], " is on."] is "{name} is on."; null for anything richer. */
const flat = v => typeof v === 'string' ? v
  : Array.isArray(v) && v.every(p => typeof p === 'string' || (Array.isArray(p) && p.length === 1 && typeof p[0] === 'string'))
    ? v.map(p => typeof p === 'string' ? p : `{${p[0]}}`).join('')
    : null
const parts = s => s.split(/(\{\w+\})/).filter(Boolean).map(p => /^\{\w+\}$/.test(p) ? [p.slice(1, -1)] : p)
const placeholders = s => [...String(s).matchAll(/\{(\w+)/g)].map(m => m[1]).sort().join(',')

/** What of T3's a text may still say: its service, an account there, the people who read a report, their chat app. */
const STAYS = /T3[ -]Connect|T3[ -]Chat|T3 [Aa]ccounts?\b|T3-Konto|T3 Code team \(upstream\)|T3-Code-Team \(upstream\)|\bt3 (?:connect|auth pairing create|pair)\b/g
export const leftoverPhone = text => /\bT3\b|\bt3 [a-z]/.test(text.replace(STAYS, ''))

/**
 * The catalogs under their new keys. `old` and `now` are the English catalogs before and after renaming, `catalogs` the
 * languages by file name, `german` our own texts (English to German), `shared` German the PC app has for the same text: a
 * fix taken over later than T3 Code 0.1.16 brings texts both apps show, and its German only for the PC app.
 */
export function moveCatalogs({ old, now, catalogs, german, shared: pc = {}, name }) {
  const problems = []
  // A text of the phone app keeps the ways through the phone's settings; one from a shared package got the PC's.
  const own = (v, english) => deep(v, s => { const t = renamePhoneText(s, name); return namesOurCommand(english) ? renameCommand(t) : t })
  const shared = (v, english) => deep(own(v, english), renameWays)
  const from = new Map()
  for (const [key, v] of Object.entries(old)) {
    const english = JSON.stringify(v)
    for (const [rename, text] of [[own, JSON.stringify(own(v, english))], [shared, JSON.stringify(shared(v, english))]]) {
      const list = from.get(text) ?? []
      if (!list.some(s => s.key === key)) list.push({ key, rename })
      from.set(text, list)
    }
  }
  const byText = new Map()
  for (const [key, v] of Object.entries(now)) byText.set(JSON.stringify(v), [...(byText.get(JSON.stringify(v)) ?? []), key])
  const source = {}
  for (const [text, keys] of byText) {
    const olds = from.get(text) ?? []
    // The same text can stand there several times with another context. Unchanged keys stay; the others pair up in the
    // order of the source, or all share the one there is.
    const free = olds.filter(o => !keys.includes(o.key))
    let next = 0
    for (const key of keys) {
      source[key] = olds.find(o => o.key === key) ?? (free.length === 1 ? free[0] : free[next++]) ?? olds[0]
      if (!source[key]) problems.push(`no text before for ${text}`)
    }
    const changed = keys.filter(k => !olds.some(o => o.key === k)).length
    if (free.length > 1 && changed && changed !== free.length) problems.push(`${text} has ${changed} new keys and ${free.length} old ones`)
  }
  for (const [key, v] of Object.entries(now)) {
    const text = JSON.stringify(v)
    if (leftoverT3(text) || leftoverCommand(text) || leftoverPhone(text)) problems.push(`still T3: ${key} ${text.slice(0, 160)}`)
  }
  const out = {}
  let moved = 0, added = 0
  for (const [file, cat] of Object.entries(catalogs)) {
    if (file === 'en.json') { out[file] = now; continue }
    const next = {}
    for (const key of Object.keys(now)) {
      const s = source[key]
      const value = s && cat[s.key]
      if (value === undefined) continue
      const english = JSON.stringify(old[s.key])
      next[key] = file === 'de.json' ? deep(s.rename(value, english), renameFormalGerman)
        : deep(value, t => {
          const r = namesOurCommand(english) ? renameCommand(renameText(t, name)) : renameText(t, name)
          return /\bT3 account/i.test(english) ? r : renameRestOfT3(r, english, name)
        })
      if (s.key !== key) moved++
    }
    if (file === 'de.json') {
      for (const [key, v] of Object.entries(now)) {
        if (next[key] === undefined) {
          const text = flat(v)
          const value = german[text] ?? pc[text]
          if (value === undefined) problems.push(`no German for ${JSON.stringify(v)}`)
          else if (placeholders(value) !== placeholders(text)) problems.push(`placeholders differ: ${text} -> ${value}`)
          else { next[key] = typeof v === 'string' ? value : parts(value); added++ }
        }
        const de = JSON.stringify(next[key] ?? '')
        if (leftoverT3(de) || leftoverPhone(de)) problems.push(`still T3 in German: ${de.slice(0, 160)}`)
      }
      const texts = new Set(Object.values(now).map(flat))
      for (const text of Object.keys(german)) if (!texts.has(text)) problems.push(`void/i18n/de-phone.json has a text nobody uses: ${text}`)
    } else {
      const used = new Set(Object.values(source).map(s => s?.key))
      const had = Object.keys(cat).filter(k => used.has(k)).length
      if (Object.keys(next).length < had) problems.push(`${file}: ${had} translations before, ${Object.keys(next).length} now`)
    }
    out[file] = next
  }
  return { catalogs: out, problems, moved, added }
}

function main() {
  const root = path.resolve(process.argv[2] ?? '')
  const dir = path.join(root, 'apps/mobile')
  const json = f => JSON.parse(fs.readFileSync(f, 'utf8'))
  const note = path.join(root, '.void-phone-texts.json')
  // The other app in that configuration (apps/mobile-nitro) is T3 Code's trial and no part of ours.
  const generate = () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'void-phone-i18n-'))
    const config = json(path.join(dir, 'gt.config.json'))
    fs.writeFileSync(path.join(tmp, 'gt.config.json'), JSON.stringify({ ...config, locales: [], src: config.src.filter(s => !s.includes('mobile-nitro')), files: { gt: { output: `${tmp}/[locale].json` } } }))
    const r = spawnSync(process.execPath, ['node_modules/gt/bin/main.js', 'generate', '--config', path.join(tmp, 'gt.config.json')], { cwd: dir, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`apps/mobile: gt generate failed\n${r.stdout}${r.stderr}`)
    const out = json(path.join(tmp, 'en.json'))
    fs.rmSync(tmp, { recursive: true, force: true })
    return out
  }
  if (process.argv[3] === 'before') {
    fs.writeFileSync(note, JSON.stringify(generate()))
    return console.log("Void Code: the phone app's texts are written down.")
  }
  if (!fs.existsSync(note)) throw new Error('Run it with "before" first, ahead of rename-texts.mjs')
  const { name } = json(path.join(HERE, 'brand.json'))
  const sources = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? sources(path.join(d, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : [])
  const src = path.join(dir, 'src')
  let touched = 0
  for (const f of sources(src)) {
    if (KEEP.has(path.relative(src, f).split(path.sep).join('/'))) continue
    const text = fs.readFileSync(f, 'utf8')
    const next = renamePhoneSource(text, name)
    if (next !== text) { fs.writeFileSync(f, next); touched++ }
  }
  const translations = path.join(src, 'i18n/translations')
  const catalogs = Object.fromEntries(fs.readdirSync(translations).filter(n => n.endsWith('.json')).map(n => [n, json(path.join(translations, n))]))
  const web = path.join(root, 'apps/web/src/i18n/translations')
  const pcGerman = json(path.join(web, 'de.json'))
  const shared = Object.fromEntries(Object.entries(json(path.join(web, 'en.json'))).flatMap(([key, v]) => typeof v === 'string' && typeof pcGerman[key] === 'string' ? [[v, pcGerman[key]]] : []))
  const { catalogs: out, problems, moved, added } = moveCatalogs({ old: json(note), now: generate(), catalogs, german: json(path.join(HERE, 'i18n/de-phone.json')), shared, name })
  if (problems.length) { console.error(problems.slice(0, 60).join('\n')); throw new Error(`${problems.length} problems with the phone app's texts`) }
  for (const [file, cat] of Object.entries(out)) fs.writeFileSync(path.join(translations, file), JSON.stringify(cat, null, 2) + '\n')
  fs.unlinkSync(note)
  console.log(`Void Code: ${touched} files of the phone app renamed, ${moved} translations moved, ${added} German texts of ours added.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
