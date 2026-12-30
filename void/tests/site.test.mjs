// The web page (site/): both languages, everything it names is there, and it says what a release and a new extension bring.
//   node --test void/tests/site.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, releaseData } from '../../site/build.mjs'
import { AREAS } from '../../site/features.mjs'
import { HOME, REPO } from '../../site/page.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const files = build()
const pages = Object.keys(files).filter(name => name.endsWith('.html'))
const all = (html, pattern) => [...html.matchAll(pattern)].map(match => match[1])
const words = html => html.replace(/<(script|style|svg)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ')

test('both languages have the same parts', () => {
  assert.deepEqual(pages.sort(), ['de/index.html', 'de/privacy/index.html', 'index.html', 'privacy/index.html'])
  for (const name of ['index.html', 'privacy/index.html']) {
    const parts = html => all(html, /<(?!\/)([a-z][\w-]*)/gi)
    assert.deepEqual(parts(files[`de/${name}`]), parts(files[name]), name)
  }
  for (const [i, area] of AREAS((en, de) => de).entries()) assert.equal(area.items.length, AREAS(en => en)[i].items.length)
})

test('every link and file on the pages leads somewhere', () => {
  const served = name => {
    if (files[name] !== undefined) return true
    const at = name === 'material/preview.jpg' ? 'assets/social-preview.jpg' : `site/${name}`
    return fs.existsSync(path.join(ROOT, at)) && !name.endsWith('.json')
  }
  for (const name of pages) {
    const html = files[name], ids = new Set(all(html, /\sid="([^"]+)"/g))
    assert.equal(ids.size, all(html, /\sid="([^"]+)"/g).length, `${name}: an id twice`)
    assert.doesNotMatch(html, /\{(root|stamp)\}|undefined|\[object/, name)
    for (const link of all(html, /\s(?:href|src)="([^"]+)"/g)) {
      if (/^https:/.test(link)) { assert.ok(link.startsWith(REPO) || link.startsWith(HOME) || link.startsWith('https://docs.github.com/'), `${name}: ${link}`); continue }
      const [file, anchor] = link.replace(/\?[^#]*/, '').split('#')
      const target = file ? path.posix.join(path.posix.dirname(name), file).replace(/^\.\/?/, '') : name
      const page = target === '' || target.endsWith('/') ? `${target}index.html` : target
      assert.ok(served(page), `${name}: ${link}`)
      if (anchor) assert.match(files[page], new RegExp(`\\sid="${anchor}"`), `${name}: ${link}`)
    }
  }
  for (const font of all(files['style.css'], /url\(([^)]+)\)/g)) assert.ok(served(font), font)
})

test('nothing is loaded from elsewhere, as the privacy page says', () => {
  for (const name of pages) assert.deepEqual(all(files[name], /<(?:script|img|iframe|source|video)[^>]*?src="(https?:[^"]+)"/g), [], name)
  for (const name of ['style.css', 'main.js']) assert.doesNotMatch(files[name], /https?:\/\/(?!www\.w3\.org)|@import|fetch\(|sendBeacon|localStorage|document\.cookie/, name)
})

test('the state of every live part is one the script knows', () => {
  for (const name of ['index.html', 'de/index.html']) {
    const parts = new Set(all(files[name], /data-of="([^"]+)"/g))
    for (const part of parts) assert.match(files['main.js'], new RegExp(`['"]${part}['"]|data-do`), `${name}: ${part}`)
    for (const id of all(files[name], /data-open="([^"]+)"/g)) assert.ok(files[name].includes(`data-thread="${id}"`), id)
  }
})

test('a release brings its version, its downloads and its news', () => {
  const { version, files: downloads, news } = releaseData()
  assert.equal(version, JSON.parse(fs.readFileSync(path.join(ROOT, 'release.json'), 'utf8')).version)
  for (const name of ['index.html', 'de/index.html']) {
    assert.ok(files[name].includes(version), name)
    for (const url of Object.values(downloads)) assert.ok(files[name].includes(url), `${name}: ${url}`)
    for (const item of news) assert.ok(item.title.en && item.title.de)
  }
})

test('every extension is on the page', () => {
  const dir = path.join(ROOT, 'void/features')
  const titles = AREAS(en => en).flatMap(area => area.items).filter(item => item.own).map(item => item.t)
  for (const id of fs.readdirSync(dir)) {
    const { name, unreleased } = JSON.parse(fs.readFileSync(path.join(dir, id, 'feature.json'), 'utf8'))
    if (!unreleased) assert.ok(titles.includes(name), `${name}: a line in site/features.mjs`)
  }
})

test('the page says plainly what Void Code is and is not', () => {
  assert.match(words(files['index.html']), /not affiliated with, endorsed by,? or maintained by T3 Tools/)
  assert.match(words(files['de/index.html']), /inoffizielle App/)
  for (const name of pages) assert.doesNotMatch(words(files[name]), /\bfork\b|—/i, `${name}: no fork, no long dashes`)
})
