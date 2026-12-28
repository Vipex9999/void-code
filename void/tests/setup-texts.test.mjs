// V8: the setup window speaks everyday language. A step's title, its sentence and its state name no programs,
// paths or services; those belong in "tech", which the window shows only under "Show technical details".
import './lib/isolate.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { voidSettingsTexts } from '../settings-pages.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const EXTENSIONS = ['computer-use', 'telegram', 'cloud-sync', 'token-optimizer'].map(id => path.join(ROOT, 'features', id, 'extension.mjs'))

// "Gemini CLI" is a product name; the Claude CLI is just "Claude" in the window.
const TECH = /\b(?:python|venv|plugins?|hooks?|mcp|winget|csc|dpapi|json|toml|userdata)\b|~\/|\b(?<!Gemini[ -])CLI\b|\bT3\b/i

// On Linux the user installs Python, with the system's own tools, so there its name has to be said.
const SAID_ON_PURPOSE = new Set(['Python 3 is missing. Install it with your package manager.', 'Python 3 fehlt. Installiere es über deine Paketverwaltung.'])

/** The English and German of every title, description and detail written as t('…', '…') in an extension. */
function mainTexts(file) {
  const source = fs.readFileSync(file, 'utf8')
  const texts = []
  const call = /\b(title|description|detail):\s*(?:[^,]*?\?\s*)?t\(\s*(['"`])((?:\\.|(?!\2).)*)\2\s*,\s*(['"`])((?:\\.|(?!\4).)*)\4/gs
  for (const match of source.matchAll(call)) texts.push({ field: match[1], en: match[3], de: match[5] })
  return texts
}

test('the extensions write their setup steps as t() texts this test can read', () => {
  for (const file of EXTENSIONS) assert.ok(mainTexts(file).length >= 5, path.basename(path.dirname(file)))
})

test('no technical words in the main texts of the setup steps', () => {
  const found = []
  for (const file of EXTENSIONS) {
    for (const text of mainTexts(file)) {
      for (const lang of ['en', 'de']) {
        if (TECH.test(text[lang]) && !SAID_ON_PURPOSE.has(text[lang])) found.push(`${path.basename(path.dirname(file))} ${text.field} (${lang}): ${text[lang]}`)
      }
    }
  }
  assert.deepEqual(found, [])
})

test('the rule catches what it is meant to catch', () => {
  for (const bad of ['Python 3.12', 'Not set up in the Claude CLI yet.', 'the plugin "void-computer"', '~/.codex/config.toml', 'T3 refused the session.']) {
    assert.ok(TECH.test(bad), bad)
  }
  for (const fine of ['In Gemini CLI threads', 'Helper program', 'Not set up for Claude yet.', 'Telegram refuses the token']) {
    assert.ok(!TECH.test(fine), fine)
  }
})

// Void Code's own features are normal parts of it, each on its page in the settings. "Extension" is a word for the code;
// in the window it stays only where one can search by it, for whoever remembers the old name.
test('no text of the window and no feature calls itself an extension', () => {
  const EXTENSION = /erweiterung|\bextensions?\b/i
  const german = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n', 'de.json'), 'utf8'))
  const searchWords = new Set(voidSettingsTexts())
  const found = Object.entries(german)
    .filter(([en, de]) => !searchWords.has(en) && (EXTENSION.test(en) || EXTENSION.test(de)))
    .map(([en, de]) => `de.json: ${en} -> ${de}`)
  for (const file of EXTENSIONS) {
    const meta = JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'feature.json'), 'utf8'))
    for (const field of ['name', 'description', 'summary']) {
      if (EXTENSION.test(JSON.stringify(meta[field]))) found.push(`${meta.name}, ${field}`)
    }
    for (const text of mainTexts(file)) {
      if (EXTENSION.test(`${text.en} ${text.de}`)) found.push(`${meta.name}, ${text.field}: ${text.en}`)
    }
  }
  assert.deepEqual(found, [])
  assert.ok([...searchWords].some(words => EXTENSION.test(`${words} ${german[words]}`)), 'the search still knows the old word')
})

// Of two entries for the same English text only the last one counts, without a word about the other.
test('no English text has two German ones in de.json', () => {
  const texts = [...fs.readFileSync(path.join(ROOT, 'i18n', 'de.json'), 'utf8').matchAll(/^ {2}"((?:[^"\\]|\\.)*)":/gm)].map(m => m[1])
  assert.ok(texts.length > 500, String(texts.length))
  assert.deepEqual(texts.filter((text, i) => texts.indexOf(text) !== i), [])
})
