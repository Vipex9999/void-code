// Void Code's data folder: the server's modules (extensions/runtime.mjs) and the desktop's main process
// (desktop/home.cjs) each have the rule, and must agree on it.
//   node --test void/tests/void-home.test.mjs
import { home, voidHome as testHome } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { paths, voidHome } from '../extensions/runtime.mjs'

const require = createRequire(import.meta.url)
const desktop = require('../desktop/home.cjs')

test('server and desktop find the same folder', () => {
  const own = path.join(home, 'own place')
  for (const env of [{}, { VOIDCODE_HOME: '' }, { VOIDCODE_HOME: own }, { VOIDCODE_HOME: 'relative/place' }, { VOIDCODE_HOME: '~/x' }, { T3CODE_HOME: own }, { T3CODE_HOME: own, VOIDCODE_HOME: `${own}2` }]) {
    assert.equal(voidHome(env, home), desktop.voidHome(env, home), JSON.stringify(env))
  }
  assert.equal(voidHome({}, home), path.join(home, '.void'))
  assert.equal(voidHome({ VOIDCODE_HOME: own }, home), own)
  assert.equal(voidHome({ T3CODE_HOME: own }, home), path.join(home, '.void'), "T3 Code's variable is not Void Code's")
  assert.equal(paths.base, testHome)
  assert.equal(paths.void, path.join(testHome, 'void'))
})

test('no module of the overlay reads or sets T3CODE_HOME', () => {
  const root = path.join(import.meta.dirname, '..')
  const hits = []
  for (const top of ['extensions', 'features', 'desktop']) {
    for (const name of fs.readdirSync(path.join(root, top), { recursive: true })) {
      const file = path.join(root, top, String(name))
      if (!/\.(mjs|cjs|js)$/.test(file) || /[\\/](move[^\\/]*|home)\.cjs$/.test(file)) continue
      const code = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
      if (code.includes('T3CODE_HOME')) hits.push(path.relative(root, file))
    }
  }
  assert.deepEqual(hits, [])
})

test('Computer Use and Telegram in the main process find it both in the source and in the built app', () => {
  // The built app has every file in one folder, those of void/desktop as void-<name>.
  const flat = fs.mkdtempSync(path.join(home, 'electron-'))
  const load = file => {
    const code = fs.readFileSync(file, 'utf8')
    const from = code.indexOf('const { voidHome } = (() => {')
    assert.ok(from >= 0, file)
    const part = code.slice(from, code.indexOf('})()', from) + 4)
    return (dir, name) => {
      const probe = path.join(dir, name)
      fs.writeFileSync(probe, `'use strict'\n${part}\nconsole.log(voidHome())\n`)
      return execFileSync(process.execPath, [probe], { encoding: 'utf8' }).trim()
    }
  }
  // As in the source: void/features/<name>/x.cjs with void/desktop/home.cjs two folders up.
  const source = fs.mkdtempSync(path.join(home, 'source-'))
  fs.mkdirSync(path.join(source, 'features', 'probe'), { recursive: true })
  fs.mkdirSync(path.join(source, 'desktop'))
  // With everything beside it, as apply-dist.mjs copies it: home.cjs may need a neighbour.
  const desktopDir = path.join(import.meta.dirname, '..', 'desktop')
  for (const name of fs.readdirSync(desktopDir).filter(n => n.endsWith('.cjs'))) {
    fs.copyFileSync(path.join(desktopDir, name), path.join(flat, `void-${name}`))
    fs.copyFileSync(path.join(desktopDir, name), path.join(source, 'desktop', name))
  }
  for (const file of ['computer-use/overlay.cjs', 'telegram/presence.cjs']) {
    const run = load(path.join(import.meta.dirname, '..', 'features', file))
    assert.equal(run(flat, 'probe.cjs'), testHome, file)
    assert.equal(run(path.join(source, 'features', 'probe'), 'probe.cjs'), testHome, file)
  }
})
