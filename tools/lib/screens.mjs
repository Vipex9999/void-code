// What the smoke test photographs (Z2) and how it reads the text on screen (Z3). Plain functions, so the rules are
// tested without starting the app (void/tests/screens.test.mjs).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')

/** Window widths of every picture: wide, medium, narrow. */
export const WIDTHS = [1280, 900, 600]
export const HEIGHT = 860

/**
 * The views, in this order. `hash` is the route (the desktop app routes by hash); `thread` takes the seeded thread's
 * route found during the run. `voidPage`: a page of Void Code, where English left over in German (and German in
 * English) fails the run. `sidebar`: the sidebar is opened first where the window is too narrow for it.
 */
export const VIEWS = [
  // The index starts a draft in the latest project: T3 Code's start screen (#/new is the page of prompt links).
  { id: 'new-thread', hash: '#/' },
  { id: 'thread', thread: true },
  { id: 'sidebar', thread: true, sidebar: true },
  { id: 'appearance', hash: '#/settings/appearance' },
  // Pages made of parts of T3 Code's, one per kind: rearranged, new, and new from two of its pages.
  { id: 'settings-general', hash: '#/settings/general' },
  { id: 'settings-models', hash: '#/settings/models' },
  { id: 'settings-sidebar', hash: '#/settings/sidebar' },
  // Void Code's own pages.
  { id: 'computer-use', hash: '#/settings/computer-use', voidPage: true },
  { id: 'telegram', hash: '#/settings/telegram', voidPage: true },
  { id: 'cloud-sync', hash: '#/settings/cloud-sync', voidPage: true },
  { id: 'token-optimizer', hash: '#/settings/token-optimizer', voidPage: true },
  { id: 'skills', hash: '#/settings/skills', voidPage: true },
  { id: 'void-about', hash: '#/settings/void-about', voidPage: true },
  // setup: the extension's setup window, opened on its page (data-void-open-setup-details).
  { id: 'setup-token-optimizer', hash: '#/settings/token-optimizer', voidPage: true, setup: 'token-optimizer' },
  { id: 'setup-computer-use', hash: '#/settings/computer-use', voidPage: true, setup: 'computer-use' },
  { id: 'setup-telegram', hash: '#/settings/telegram', voidPage: true, setup: 'telegram' },
  { id: 'setup-cloud-sync', hash: '#/settings/cloud-sync', voidPage: true, setup: 'cloud-sync' },
]

export function shotName(view, width) {
  return `${view}-${width}.png`
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * A matcher for catalog texts on screen. A text matches a whole line, or with its {placeholders} any value; a long
 * text (25 characters and more) also inside a line. Short words never match inside a line: "Open" in German text is
 * no leftover.
 */
export function textMatcher(texts) {
  const rules = texts.filter(t => typeof t === 'string' && /[A-Za-z]{2}/.test(t)).map(text => {
    if (/\{\w+\}/.test(text)) {
      const source = text.split(/\{\w+\}/).map(escape).join('.+?')
      return { text, re: new RegExp(text.length >= 25 ? source : `^${source}$`) }
    }
    return { text, re: null }
  })
  return visible => {
    const lines = String(visible ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    const set = new Set(lines)
    const hits = []
    for (const r of rules) {
      const hit = r.re ? lines.some(l => r.re.test(l)) : set.has(r.text) || (r.text.length >= 25 && lines.some(l => l.includes(r.text)))
      if (hit) hits.push(r.text)
    }
    return hits
  }
}

/** The English server texts the window translates (V3), from serverTexts.ts once it exists. */
export function serverTexts(file = path.join(REPO, 'void/web/apps/web/src/components/void/serverTexts.ts')) {
  if (!fs.existsSync(file)) return []
  const source = fs.readFileSync(file, 'utf8')
  return [...source.matchAll(/^\s*"((?:[^"\\]|\\.)+)"\s*:/gm)].map(m => JSON.parse(`"${m[1]}"`))
}

/** German texts of Void Code that differ from their English, from void/i18n/de.json. */
export function germanTexts(file = path.join(REPO, 'void/i18n/de.json')) {
  const de = JSON.parse(fs.readFileSync(file, 'utf8'))
  return Object.entries(de).filter(([en, text]) => en !== text && /[a-zäöüß]{3}/i.test(text)).map(([, text]) => text)
}

/** German on an English page: umlauts or ß, or a whole line that is one of our German texts. */
export function germanHits(visible, german = []) {
  const lines = String(visible ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const known = new Set(german)
  return [...new Set(lines.filter(l => /[äöüÄÖÜß]/.test(l) || known.has(l)))]
}

/**
 * Z3 for one view. German: catalog texts without German and the known server texts; on a Void Code page or for a
 * server text that is a failure, anything else goes into the report. English: German on a Void Code page fails.
 */
export function languageFindings({ lang, view, visible, untranslatedMatch, serverMatch, german }) {
  if (lang === 'de') {
    const server = serverMatch(visible)
    const other = untranslatedMatch(visible).filter(t => !server.includes(t))
    return {
      failures: [...server.map(t => `${view.id}: server text left in English: ${t}`), ...(view.voidPage ? other.map(t => `${view.id}: English on a Void Code page: ${t}`) : [])],
      report: view.voidPage ? [] : other.map(t => `${view.id}: ${t}`),
    }
  }
  return {
    failures: view.voidPage ? germanHits(visible, german).map(t => `${view.id}: German on an English page: ${t}`) : [],
    report: [],
  }
}
