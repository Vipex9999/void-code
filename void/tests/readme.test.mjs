// The README's feature list and assets/features.gif follow void/features/*/feature.json.
//   node --test void/tests/readme.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, TAGLINE_MAX, animHash, animInput, loadFeatures, withSection } from '../../tools/readme-features.mjs'

const features = loadFeatures()

test('every extension describes itself for the README', () => {
  const dir = path.join(ROOT, 'void/features')
  const ids = fs.readdirSync(dir).filter(id => fs.existsSync(path.join(dir, id, 'feature.json')))
  assert.deepEqual(features.map(f => f.id).sort(), ids.sort(), 'an extension without a "readme" block in its feature.json')
  for (const { id, readme } of features) {
    assert.equal(typeof readme.tagline, 'string', id)
    assert.ok(readme.tagline.length <= TAGLINE_MAX, `${id}: tagline longer than ${TAGLINE_MAX} characters, it would not fit the animation`)
    assert.equal(typeof readme.text, 'string', id)
    assert.ok(Array.isArray(readme.points) && readme.points.length > 0, `${id}: readme.points`)
  }
})

test('the README lists exactly these features', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.equal(withSection(readme, features), readme, 'README.md is behind: run node tools/readme-features.mjs')
})

test('the animation was drawn from these features', () => {
  const source = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/features.source.json'), 'utf8'))
  assert.deepEqual(source.features, animInput(features), 'assets/features.gif is behind: run python tools/features-anim.py')
  assert.equal(source.sha256, animHash(features))
  assert.ok(fs.statSync(path.join(ROOT, 'assets/features.gif')).size > 10_000)
})
