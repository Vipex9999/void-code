// "Discover skills", the list and the search (void/extensions/skills/catalog.mjs, search.mjs): what people type in German
// or English finds the skill they mean, a list from the net is trusted with nothing, and the one that comes with the app
// is in order.
//   node --test void/tests/skills-discover-search.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { CATEGORIES, MAKERS, createCatalog, readCatalog, shippedCatalog, shippedTexts } from '../extensions/skills/catalog.mjs'

const catalog = createCatalog()
const search = (query, more = {}) => catalog.discover({ query, language: 'de', ...more }).skills
const names = query => search(query).map(skill => skill.name)

test('everyday questions: the right one is among the first three', () => {
  const asked = {
    'pdf zusammenfügen': 'pdf', 'PDFs verbinden': 'pdf', 'zwei PDF-Dateien zu einer machen': 'pdf', 'Formular ausfüllen': 'pdf', 'Text aus einem Scan lesen': 'pdf', 'merge pdf': 'pdf', 'Seiten drehen': 'pdf',
    'Brief schreiben': 'docx', Lebenslauf: 'docx', 'Word-Dokument': 'docx', Worddokument: 'docx', 'write a letter': 'docx',
    'Excel Tabelle auswerten': 'xlsx', Haushaltsbuch: 'xlsx', spreadsheet: 'xlsx', Tabellenkalkulation: 'xlsx',
    'Präsentation für die Schule': 'pptx', Foliensatz: 'pptx', 'Vortrag halten': 'pptx', Powerpoint: 'pptx', slides: 'pptx',
    'schöne Webseite gestalten': 'frontend-design', Homepage: 'frontend-design', 'website design': 'frontend-design',
    'Sprachnachricht in Text': 'transcribe', 'Interview abtippen': 'transcribe', Untertitel: 'transcribe', 'transcribe audio': 'transcribe', 'Aufnahme transkribieren': 'transcribe',
    'Text vorlesen lassen': 'speech', 'read text aloud': 'speech', Plakat: 'canvas-design', Einladungskarte: 'canvas-design', 'make a poster': 'canvas-design',
    Notizen: 'obsidian-markdown', Zettelkasten: 'obsidian-markdown', Mindmap: 'json-canvas', 'Video schneiden': 'gemini-omni-flash-api', 'Musik machen': 'gemini-api-cli',
    'Besprechung vorbereiten': 'notion-meeting-intelligence', Bildschirmfoto: 'screenshot', 'Fehler im Code finden': 'find-bugs', 'Code aufräumen': 'code-simplifier', 'Browser automatisieren': 'playwright',
    'App in den App Store bringen': 'eas-app-stores', 'eigenen Skill schreiben': 'skill-creator', 'Zahlungen in Webseite einbauen': 'stripe-best-practices', 'langsame Webseite': 'web-perf', Kubernetes: 'gke-basics',
  }
  const missed = Object.entries(asked).filter(([query, name]) => !names(query).slice(0, 3).includes(name)).map(([query, name]) => `${query}: ${name} not in ${names(query).slice(0, 3)}`)
  assert.deepEqual(missed, [])
})

test('misspelled, without umlauts, and while still typing', () => {
  for (const query of ['pfd', 'exel', 'excell', 'prsentation', 'presentation', 'praesentation', 'prasentation', 'PRÄSENTATION', 'transkripieren', 'transkrib', 'obsidain', 'bildschrimfoto', 'pd', 'pdf zus', 'präsen']) assert.ok(search(query).length > 0, query)
  assert.deepEqual([names('pfd')[0], names('exel')[0], names('praesentation')[0], names('transkripieren')[0], names('präsen')[0]], ['pdf', 'xlsx', 'pptx', 'transcribe', 'pptx'])
})

test('no answer is better than a wrong one', () => {
  for (const query of ['asdfgh', 'Kochrezept', 'Wetter morgen', 'xyz', '???', '   .  ', 'der die das', '日本']) assert.deepEqual(names(query), [], query)
  // A few good ones instead of everything that has the word in its small print.
  assert.deepEqual(search('pdf').map(skill => skill.id), ['anthropics/skills/skills/pdf', 'openai/skills/skills/.curated/pdf'])
  assert.ok(search('präsentation').length <= 3)
})

test("the big clouds stand behind everything else, unless they are meant", () => {
  for (const query of ['datenbank', 'text', 'app veröffentlichen']) {
    const first = search(query).findIndex(skill => skill.category === 'cloud')
    assert.ok(first === -1 || first >= 3, query)
  }
  assert.equal(search('Azure Kosten')[0].name, 'cost-estimation')
  assert.ok(search('Google BigQuery').slice(0, 5).every(skill => skill.repo === 'google/skills'))
})

test('nothing anybody types can hold it up or break it', () => {
  const started = performance.now()
  for (const query of ['a'.repeat(100_000), 'ab '.repeat(50_000), '\\', '(.*)+$', '__proto__', 'constructor', '\u202E', 'ä'.repeat(300)]) assert.ok(Array.isArray(search(query)))
  for (let n = 0; n < 50; n++) search('pdf dateien zusammenfügen und übersetzen')
  assert.ok(performance.now() - started < 5000)
})

test('before anybody types: a few to start with, and the categories', () => {
  const start = catalog.discover({ language: 'de' })
  assert.deepEqual(start.skills.map(skill => skill.title), ['PDF-Dateien', 'Word-Dokumente', 'Excel-Tabellen', 'Präsentationen', 'Schöne Oberflächen', 'Obsidian-Notizen', 'Ton zu Text'])
  assert.deepEqual([start.count, start.makers], [shippedCatalog().skills.size, Object.keys(MAKERS).length])
  assert.deepEqual(catalog.discover({ language: 'en' }).skills.map(skill => skill.title).slice(0, 2), ['PDF files', 'Word documents'])
  assert.deepEqual(Object.keys(start.skills[0]), ['id', 'name', 'title', 'text', 'by', 'repo', 'path', 'category', 'notes', 'date', 'english'])
  for (const category of CATEGORIES) {
    const { skills, found } = catalog.discover({ category, language: 'de' })
    assert.ok(found >= 8 && skills.length <= 60 && skills.every(skill => skill.category === category), category)
  }
  assert.ok(catalog.discover({ query: 'text', category: 'media', language: 'de' }).skills.every(skill => skill.category === 'media'))
})

test('what is known to be harmful is neither shown nor counted', () => {
  const isRevoked = ({ repo, path: at }) => repo === 'openai/skills' || at === 'skills/pdf'
  assert.deepEqual(search('pdf', { isRevoked }).filter(skill => skill.name === 'pdf'), [])
  const start = catalog.discover({ language: 'de', isRevoked })
  assert.deepEqual(start.skills.map(skill => skill.name), ['docx', 'xlsx', 'pptx', 'frontend-design', 'obsidian-markdown'])
  assert.ok(start.count < shippedCatalog().skills.size)
})

test('the list that comes with the app: every entry counts and has its German text', () => {
  const file = name => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../extensions/skills/catalog', name), 'utf8'))
  const [{ skills }, texts] = [shippedCatalog(), shippedTexts()]
  assert.equal(skills.size, file('skills.json').skills.length)
  assert.ok(skills.size > 600)
  assert.deepEqual([...skills.keys()].filter(id => !texts[id]), [])
  assert.deepEqual(Object.keys(texts).filter(id => !skills.has(id)), [])
  for (const [id, { c, de, en, ...more }] of Object.entries(texts)) {
    assert.deepEqual(more, {}, id)
    assert.ok(CATEGORIES.includes(c), id)
    // One short line each, no dashes and no formal "Sie".
    for (const [title, text] of [de, en].filter(Boolean)) assert.ok(title.length <= 45 && text.length <= 95 && /[.?]$/.test(text) && !/[—–]| - |\bSie\b|\bIhre?\b/.test(`${title} ${text}`), `${id}: ${title} ${text}`)
  }
  const titles = Object.values(texts).map(({ de }) => de[0])
  assert.equal(new Set(titles).size, titles.length)
})

test('a list from the net is read as if a stranger had written it', () => {
  const now = Date.parse('2026-12-28')
  const good = { repo: 'anthropics/skills', path: 'skills/pdf', commit: 'a'.repeat(40), date: 1, name: 'pdf', description: 'x', license: 'MIT', notes: ['scripts'], files: [['SKILL.md', 1, 'b'.repeat(64)], ['a/b.py', 1, 'b'.repeat(64)]] }
  const read = (entry, more) => readCatalog({ version: 1, at: now, skills: [entry, { ...good, path: 'skills/docx', name: 'docx' }], ...more }, now)?.skills
  assert.deepEqual(read(good).get('anthropics/skills/skills/pdf'), { id: 'anthropics/skills/skills/pdf', ...good })
  const files = (...paths) => ({ files: [...paths.map(file => [file, 1, 'b'.repeat(64)])] })
  for (const [what, bad] of Object.entries({
    // Nobody can add a maker, or point at another place of one, by changing the list.
    maker: { repo: 'evil/skills' }, proto: { repo: '__proto__' }, spelled: { repo: 'Anthropics/skills' }, place: { path: 'other/pdf' }, up: { path: 'skills/../other/pdf' }, root: { path: 'skills' }, name: { name: 'docx' }, long: { path: `skills/${'x/'.repeat(120)}pdf` },
    branch: { commit: 'main' }, short: { commit: 'abc' }, date: { date: 'x' }, licence: { license: 'GPL' }, none: { license: null }, notes: { notes: ['<b>'] }, text: { description: 'x'.repeat(2001) }, hidden: { description: 'a\u202Eb' }, type: { description: {} },
    outside: files('SKILL.md', '../x'), absolute: files('SKILL.md', 'C:/x'), hooks: files('SKILL.md', '.claude/settings.json'), empty: { files: [] }, main: files('README.md'), sum: { files: [['SKILL.md', 1, 'x']] }, size: { files: [['SKILL.md', -1, 'b'.repeat(64)]] }, big: { files: [['SKILL.md', 1e9, 'b'.repeat(64)]] }, twice: files('SKILL.md', 'skill.md'), many: files('SKILL.md', ...Array.from({ length: 400 }, (_, n) => `f${n}`)),
  })) assert.deepEqual([...(read({ ...good, ...bad }) ?? []).keys()], ['anthropics/skills/skills/docx'], what)
  for (const odd of [null, 7, 'x', [], {}]) assert.equal(read(odd).size, 1)
  for (const more of [{ version: 2 }, { at: null }, { at: now + 2 * 86_400_000 }, { skills: {} }, { skills: [] }, { skills: Array(5001).fill(good) }]) assert.equal(read(good, more), undefined, JSON.stringify(more).slice(0, 80))
  for (const none of [null, undefined, [], 'x', 1]) assert.equal(readCatalog(none, now), null)
})

test('a newer list takes the place of the one before, an older one never does', async () => {
  const [first] = shippedCatalog().skills.values()
  const list = createCatalog({ shipped: { at: 5, skills: new Map([[first.id, first]]) }, texts: {} })
  assert.equal(list.discover({ query: first.name }).skills.length, 1)
  const other = { ...first, id: 'anthropics/skills/skills/zebra', path: 'skills/zebra', name: 'zebra' }
  for (const [newer, taken] of [[null, false], [{ at: 5, skills: new Map() }, false], [{ at: 4, skills: new Map() }, false], [{ at: 6, skills: new Map([[other.id, other]]) }, true]]) assert.equal(list.take(newer), taken)
  assert.equal(list.at, 6)
  assert.equal(await list.find(first.id), null)
  // Without a text of its own: the name, the maker's words, and a hint that they are English.
  assert.deepEqual(list.discover({ query: 'zebra', language: 'de' }).skills.map(skill => [skill.title, skill.text, skill.english]), [['Zebra', first.description, true]])
  assert.deepEqual(list.discover({ query: 'zebra', language: 'en' }).skills.map(skill => skill.english), [false])
})
