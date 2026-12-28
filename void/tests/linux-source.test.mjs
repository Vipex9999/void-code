// Void Code's names in the Linux packages and in what the app writes there (void/linux-source.mjs). What the packages
// hold in the end is tested inside T3 Code: void/web/scripts/voidLinuxPackage.test.ts.
//   node --test void/tests/linux-source.test.mjs        with T3_CHECKOUT=<patched checkout> it also reads the real files
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { applyLinux, COPYRIGHT, DESKTOP_ID, GLIBC, linuxFiles, METAINFO, PROGRAM } from '../linux-source.mjs'
import { checkIdentity } from '../identity-source.mjs'

const once = new Map(), all = new Map()
applyLinux(
  (file, ...pairs) => { assert.ok(!once.has(file), `${file} is edited twice`); once.set(file, pairs) },
  (file, ...pairs) => all.set(file, pairs),
)
const OLD = /com\.t3tools|T3[ -]Code|\bt3code\b/

test('every change takes a name of T3 Code away or adds one of ours, and none is written twice', () => {
  for (const [file, pairs] of once) {
    const seen = new Set()
    for (const [from, to] of pairs) {
      assert.notEqual(from, to, file)
      assert.ok(from.length > 20, `${file}: too short to stand once: ${from}`)
      assert.ok(!seen.has(from), `${file}: ${from}`)
      seen.add(from)
      // The list for GNOME keeps T3 Code's names on purpose; its anchor names none.
      assert.doesNotMatch(to.replace(/https:\/\/\S+/g, ''), OLD, `${file} still names T3 Code`)
    }
  }
})

test('app and packages agree on the names', () => {
  const text = file => once.get(file).map(([, to]) => to).join('')
  assert.match(text('apps/desktop/src/app/DesktopEarlyElectronStartup.ts'), new RegExp(`"${DESKTOP_ID}\\.desktop"`))
  const build = text('scripts/build-desktop-artifact.ts')
  assert.ok(build.includes(`StartupWMClass: "${DESKTOP_ID}"`), 'the window belongs to the entry of the .deb')
  assert.ok(build.includes(`executableName: "${PROGRAM}"`))
  for (const file of linuxFiles().keys()) assert.ok(build.includes(`"${file}"`), `${file} goes into the .deb`)
  // The updater replaces an AppImage where it lies only when its name holds no version.
  const names = [...build.matchAll(/"(Void-Code[^"]*)"/g)].map(m => m[1])
  assert.deepEqual(names, ['Void-Code-Nightly-${arch}.${ext}', 'Void-Code-${arch}.${ext}'])
  assert.ok(text('scripts/linux-glibc.ts').includes(`"${GLIBC}"`))
})

test('the description for software centers is ours, and names T3 Code only as what the app is built on', () => {
  const xml = linuxFiles().get(METAINFO)
  assert.ok(xml.includes(`<id>${DESKTOP_ID}</id>`))
  assert.ok(xml.includes(`<launchable type="desktop-id">${PROGRAM}.desktop</launchable>`))
  assert.ok(xml.includes(`<binary>${PROGRAM}</binary>`))
  for (const paragraph of xml.match(/<(\w+)[^>]*>[^<]*T3[^<]*<\/\1>/g)) assert.match(paragraph, /T3 Tools, Inc\./)
  assert.doesNotMatch(xml, /com\.t3tools|t3code|open.source/i)
  // Every text in both languages.
  assert.equal(xml.match(/<p>/g).length, xml.match(/<p xml:lang="de">/g).length)
})

test('the .deb brings the licences of everything inside it', () => {
  const text = linuxFiles().get(COPYRIGHT)
  for (const part of [/^Void Code License\n/, /\nWhich licence covers what/, /\nMIT License\n\nCopyright \(c\) 2026 T3 Tools Inc\./]) assert.match(text, part)
  assert.ok(!text.includes('\r'))
})

test('the applied checkout: no name of T3 Code in the start menu entry, the packages and the link script', { skip: !process.env.T3_CHECKOUT && 'needs T3_CHECKOUT' }, () => {
  const read = file => fs.readFileSync(path.join(process.env.T3_CHECKOUT, file), 'utf8')
  const left = file => read(file).split('\n').filter(line => OLD.test(line) && !/^\s*(\/\/|\*)/.test(line)).map(line => line.trim())
  assert.deepEqual(left('apps/desktop/src/app/DesktopLinuxUrlHandler.ts'), [])
  assert.deepEqual(left('apps/desktop/src/app/DesktopEarlyElectronStartup.ts'), [])
  assert.deepEqual(left('scripts/linux-after-pack.ts'), [])
  const build = read('scripts/build-desktop-artifact.ts')
  const linux = /\n {2}if \(platform === "linux"\) \{\n {4}\/\/ Pin the static AppImage[\s\S]*?\n {2}\}\n/.exec(build)?.[0]
  assert.ok(linux, 'the Linux part of createBuildConfig')
  assert.doesNotMatch(linux, OLD)
  for (const [file, text] of linuxFiles()) assert.equal(read(file), text)
  assert.deepEqual(checkIdentity(process.env.T3_CHECKOUT, []), [])
  // The window keeps its address: sign-ins, stored settings and the phone app hang on it.
  assert.match(read('apps/desktop/src/electron/ElectronProtocol.ts'), /"t3code"/)
})
