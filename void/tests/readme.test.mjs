// The README's feature list follows void/features/*/feature.json; the tour above it is the real app.
//   node --test void/tests/readme.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, loadFeatures, withSection } from '../../tools/readme-features.mjs'
import { badges, DIR } from '../../tools/badges.mjs'
import { scenes, withPage, DIR as SCENE_DIR } from '../../tools/readme-scenes.mjs'
import { pictures, TILES, withTiles, DIR as TILE_DIR } from '../../tools/readme-tiles.mjs'

const features = loadFeatures()

test('every extension describes itself for the README', () => {
  const dir = path.join(ROOT, 'void/features')
  const meta = id => JSON.parse(fs.readFileSync(path.join(dir, id, 'feature.json'), 'utf8'))
  const ids = fs.readdirSync(dir).filter(id => fs.existsSync(path.join(dir, id, 'feature.json')) && !meta(id).unreleased)
  assert.deepEqual(features.map(f => f.id).sort(), ids.sort(), 'an extension without a "readme" block in its feature.json')
  for (const { id, readme } of features) {
    assert.equal(typeof readme.text, 'string', id)
    assert.ok(Array.isArray(readme.points) && readme.points.length > 0, `${id}: readme.points`)
    for (const item of readme.media ?? []) {
      assert.ok(item.src && item.alt && item.caption, `${id}: readme.media needs src, alt and caption`)
      for (const src of [item.src, item.avif, item.still].filter(Boolean)) assert.ok(fs.existsSync(path.join(ROOT, src)), `${id}: ${src} is missing`)
    }
  }
})

test('a part that is not finished yet shows up nowhere', () => {
  // "unreleased": true: its files are in the repository and its tests run, the app starts it with its switch off, and
  // nothing lists it (extensions/host.mjs): no page ("panel"), no text about it. Its "name" goes into the settings
  // search, so until the release that is only the app's own.
  const dir = path.join(ROOT, 'void/features')
  for (const id of fs.readdirSync(dir)) {
    const { unreleased, ...meta } = JSON.parse(fs.readFileSync(path.join(dir, id, 'feature.json'), 'utf8'))
    if (!unreleased) continue
    assert.deepEqual(Object.keys(meta).filter(key => !['extension', 'port'].includes(key)).sort(), ['license', 'name'], id)
    assert.equal(meta.name, 'Void Code', id)
  }
})

test('the README lists exactly these features', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.equal(withSection(readme, features), readme, 'README.md is behind: run node tools/readme-features.mjs')
})

test('the README says the same about the whole app as the web page', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.equal(withPage(readme), readme, 'README.md is behind: run node tools/readme-scenes.mjs --text (without --text after a change of the windows)')
  for (const { id, alt } of scenes()) assert.ok(alt && fs.existsSync(path.join(ROOT, SCENE_DIR, `scene-${id}.webp`)), id)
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

test('after the first round the tiles take turns: one round for all, no two at the same time', () => {
  const made = pictures()
  const tiles = TILES.filter(t => !t.hidden)
  const turns = tiles.map(({ id }) => {
    const loops = [...made[`tile-${id}.svg`].matchAll(/-again (\d+)s ([\d.]+)s [^,}]*(?:\([^)]*\))? ?infinite/g)].map(m => [Number(m[1]), Number(m[2])])
    assert.ok(loops.length > 0, `${id} does not repeat`)
    assert.equal(new Set(loops.map(String)).size, 1, `${id}: its parts drift apart`)
    return loops[0]
  })
  assert.equal(new Set(turns.map(([round]) => round)).size, 1, 'the tiles drift apart')
  assert.equal(turns[0][0], tiles.length * (turns[1][1] - turns[0][1]))
  assert.deepEqual(turns.map(([, start]) => start - turns[0][1]), tiles.map((_, i) => i * 4))
})

test('the tiles and symbols are up to date, and every extension has its own', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.equal(withTiles(readme), readme, 'the tiles are behind: run node tools/readme-tiles.mjs')
  for (const [name, svg] of Object.entries(pictures())) {
    assert.equal(fs.readFileSync(path.join(ROOT, TILE_DIR, name), 'utf8').replaceAll('\r\n', '\n'), svg, `${name} is behind: run node tools/readme-tiles.mjs`)
    assert.doesNotMatch(svg, /<script|<foreignObject|(?:href|src)=|url\(http/, `${name}: GitHub shows only the picture itself`)
    if (svg.includes('animation:')) assert.match(svg, /prefers-reduced-motion/, name)
  }
  assert.deepEqual(features.map(f => f.id).filter(id => !TILES.some(t => t.id === id && !t.hidden)), [], 'an extension without a tile in tools/readme-tiles.mjs')
})

// GitHub's own rule for the link of a heading: lower case, spaces to hyphens (also one after a picture), other signs dropped.
const anchor = heading => heading.replace(/<[^>]+>/g, '').toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/ /g, '-')

test('every link and picture inside the README leads somewhere', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').replace(/```[\s\S]*?```/g, '')
  const anchors = new Set([...readme.matchAll(/^#{2,4} (.+)$/gm)].map(m => anchor(m[1])))
  for (const [, to] of readme.matchAll(/(?:href="|\]\()#([^")]+)/g)) assert.ok(anchors.has(to), `#${to}: no such heading`)
  for (const [, src] of readme.matchAll(/(?:src|srcset)="([^"]+)"/g)) assert.ok(fs.existsSync(path.join(ROOT, src)), `${src} is missing`)
})

test('the page stays light: what a browser loads for the README is far below the 21 MB it once was', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').replace(/```[\s\S]*?```/g, '')
  const taken = readme
    .replace(/<picture>[\s\S]*?<\/picture>/g, all => /type="image\/avif" srcset="([^"]+)"/.exec(all)?.[1].replace(/.+/, 'src="$&"') ?? all.replace(/<source[^>]*>/g, ''))
  const size = [...new Set([...taken.matchAll(/src="([^"]+)"/g)].map(m => m[1]))].reduce((sum, src) => sum + fs.statSync(path.join(ROOT, src)).size, 0)
  assert.ok(size < 12_000_000, `${(size / 1e6).toFixed(1)} MB`)
})
