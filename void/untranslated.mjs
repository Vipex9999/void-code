// Step 1d, after add-texts.mjs (Z3): which texts of the web app's English catalog have no German entry? Those are
// T3 Code's texts (add-texts.mjs already stops the build for ours), so this only reports: the count and the list go
// into the run's summary, and the list goes to the smoke test, which looks for them on screen.
//   node void/untranslated.mjs <checkout> [--out untranslated.json] [--summary <file>]
// With --base <older checkout> it lists only the texts the newer version adds without German (for the evaluation of a
// new T3 Code version, which reads the count).
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// gt 3 stores a text with values as parts: [["name"], " is on."] is "{name} is on.".
export function flatText(v) {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map(p => (typeof p === 'string' ? p : Array.isArray(p) ? `{${p[0]}}` : '')).join('')
  return null
}

/** English texts without a German entry, sorted, each once. */
export function untranslated(en, de) {
  const texts = new Set()
  for (const [key, value] of Object.entries(en)) {
    if (de[key] !== undefined) continue
    const text = flatText(value)
    if (text && /[A-Za-z]{2}/.test(text)) texts.add(text)
  }
  return [...texts].sort((a, b) => a.localeCompare(b, 'en'))
}

/** Texts without German in the newer list that the older one did not have already. */
export function added(list, baseList) {
  const known = new Set(baseList)
  return list.filter(t => !known.has(t))
}

export function summary(list, limit = 300) {
  const lines = ['### Sprachprüfung: T3-Texte ohne Deutsch', '', list.length ? `${list.length} Texte ohne deutschen Eintrag.` : 'Alle Texte haben einen deutschen Eintrag.']
  if (list.length) {
    lines.push('', '<details>', `<summary>${list.length} Texte</summary>`, '', ...list.slice(0, limit).map(t => `- ${t.replace(/</g, '&lt;')}`))
    if (list.length > limit) lines.push(`- … und ${list.length - limit} weitere`)
    lines.push('', '</details>')
  }
  return lines.join('\n') + '\n'
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2)
  const root = path.resolve(args.find(a => !a.startsWith('--')) ?? '')
  const opt = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
  const missingIn = checkout => {
    const dir = path.join(checkout, 'apps/web/src/i18n/translations')
    const read = f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
    return untranslated(read('en.json'), read('de.json'))
  }
  let list = missingIn(root)
  if (opt('base')) list = added(list, missingIn(path.resolve(opt('base'))))
  if (opt('out')) fs.writeFileSync(opt('out'), JSON.stringify(list, null, 2) + '\n')
  if (opt('summary')) fs.appendFileSync(opt('summary'), summary(list))
  console.log(`Void Code: ${list.length} texts of T3 Code without German.`)
}
