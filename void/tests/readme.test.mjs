// The README's feature list follows void/features/*/feature.json; the tour above it is the real app.
//   node --test void/tests/readme.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, loadFeatures, withSection } from '../../tools/readme-features.mjs'
import { badges, DIR } from '../../tools/badges.mjs'

const features = loadFeatures()

test('every extension describes itself for the README', () => {
  const dir = path.join(ROOT, 'void/features')
  const ids = fs.readdirSync(dir).filter(id => fs.existsSync(path.join(dir, id, 'feature.json')))
  assert.deepEqual(features.map(f => f.id).sort(), ids.sort(), 'an extension without a "readme" block in its feature.json')
  for (const { id, readme } of features) {
    assert.equal(typeof readme.text, 'string', id)
    assert.ok(Array.isArray(readme.points) && readme.points.length > 0, `${id}: readme.points`)
    for (const item of readme.media ?? []) {
      assert.ok(item.src && item.alt && item.caption, `${id}: readme.media needs src, alt and caption`)
      assert.ok(fs.existsSync(path.join(ROOT, item.src)), `${id}: ${item.src} is missing`)
    }
  }
})

test('the README lists exactly these features', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.equal(withSection(readme, features), readme, 'README.md is behind: run node tools/readme-features.mjs')
})

test('the README shows the tour of the app', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.match(readme, /<img src="assets\/tour\.webp"/)
  assert.ok(fs.statSync(path.join(ROOT, 'assets/tour.webp')).size > 100_000, 'assets/tour.webp: record it with the README tour workflow, cut it in tools/video')
})

test('README, banner and preview picture no longer say that Void Code follows T3 Code', () => {
  // It stays on one version; only single fixes are taken over.
  for (const file of ['README.md', 'tools/banner.py', 'tools/social-preview.py']) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, file), 'utf8'), /synced|daily( |%20)sync/i, file)
  }
})

test('the badges are pictures of this repository, and a release brings its own version', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.doesNotMatch(readme, /<img src="https?:/, 'a picture from elsewhere is missing whenever that service is down')
  const made = badges(JSON.parse(fs.readFileSync(path.join(ROOT, 'release.json'), 'utf8')))
  for (const [name, svg] of Object.entries(made)) {
    assert.ok(readme.includes(`src="${DIR}/${name}"`), `README.md does not show ${name}`)
    const file = fs.readFileSync(path.join(ROOT, DIR, name), 'utf8').replaceAll('\r\n', '\n')
    assert.equal(file, svg, `${name} is behind: run node tools/badges.mjs`)
  }
  assert.match(made['release.svg'], /v0\.1\.16-void\.\d+/)
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8')
  assert.match(workflow, /node tools\/badges\.mjs\s+git add release\.json void\/whats-new\.json assets\/badges/)
})
