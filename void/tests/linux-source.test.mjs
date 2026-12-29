// Void Code's names in the Linux packages and in what the app writes there (void/linux-source.mjs). What the packages
// hold in the end is tested inside T3 Code: void/web/scripts/voidLinuxPackage.test.ts.
//   node --test void/tests/linux-source.test.mjs        with T3_CHECKOUT=<patched checkout> it also reads the real files
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { applyLinux, COPYRIGHT, DESKTOP_ID, GLIBC, GNOME_EXTENSION, GNOME_SERVICE, linuxFiles, METAINFO, PROGRAM } from '../linux-source.mjs'
import { checkIdentity } from '../identity-source.mjs'

const once = new Map(), all = new Map()
applyLinux(
  (file, ...pairs) => { assert.ok(!once.has(file), `${file} is edited twice`); once.set(file, pairs) },
  (file, ...pairs) => all.set(file, pairs),
)
const OLD = /com\.t3tools|T3[ -]Code|\bt3code\b|T3SnapShot|snap-shot@t3/
const CACHE = 'apps/desktop/src/compileCache.ts'

test('every change takes a name of T3 Code away or adds one of ours, and none is written twice', () => {
  for (const [file, pairs] of once) {
    const seen = new Set()
    for (const [from, to] of pairs) {
      assert.notEqual(from, to, file)
      assert.ok(from.length > 20, `${file}: too short to stand once: ${from}`)
      assert.ok(!seen.has(from), `${file}: ${from}`)
      seen.add(from)
      if (file !== CACHE) assert.doesNotMatch(to.replace(/https:\/\/\S+/g, ''), OLD, `${file} still names T3 Code`)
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

test('the helpers for pictures of a window: app and helper call each other by the same names, none of them T3 Code\'s', () => {
  const text = file => once.get(`apps/desktop/${file}`).map(([, to]) => to).join('')
  for (const file of ['bundle.json', 'metadata.json']) assert.ok(text(`gnome-extension/${file}`).includes(`"uuid": "${GNOME_EXTENSION}"`), file)
  // GNOME takes letters, digits and ._-@ in an id, D-Bus only letters, digits and _ in a part of a name.
  assert.match(GNOME_EXTENSION, /^[\w.-]+@[\w.-]+$/)
  assert.match(GNOME_SERVICE, /^[A-Za-z]\w*$/)
  for (const file of ['src/snapShot/LinuxSnapShot.ts', 'gnome-extension/extension.js']) {
    for (const name of [`"org.gnome.Shell.Extensions.${GNOME_SERVICE}"`, `"/org/gnome/Shell/Extensions/${GNOME_SERVICE}"`]) assert.ok(text(file).includes(name), `${file}: ${name}`)
  }
})

test('the compile cache moves only on Linux, where /tmp is not the place of one user; Windows and macOS keep theirs', () => {
  const [[from, to]] = once.get(CACHE)
  assert.ok(from.includes(': NodeOS.tmpdir();') && from.includes('NodePath.join(cacheRoot, "t3code", "compile-cache")'))
  const folder = (text, platform) => {
    const [root, directory] = text.trim().replace(/;$/, '').split(/;\n +const directory = /)
    return new Function('process', 'NodePath', 'NodeOS', `const cacheRoot = ${platform === 'linux'}\n${root}; return ${directory}`)(
      { env: {} }, path.posix, { homedir: () => '/home/x', tmpdir: () => '/temp' })
  }
  assert.equal(folder(from, 'win32'), '/temp/t3code/compile-cache')
  assert.equal(folder(to, 'win32'), folder(from, 'win32'))
  assert.equal(folder(from, 'linux'), '/home/x/.cache/t3code/compile-cache')
  assert.equal(folder(to, 'linux'), '/home/x/.cache/void-code/compile-cache')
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
  for (const file of ['src/snapShot/HyprlandSnapShot.ts', 'src/snapShot/KdeSnapShot.ts', 'src/snapShot/GnomeCaptureSetup.ts', 'src/snapShot/LinuxSnapShot.ts', 'gnome-extension/bundle.json',
    'gnome-extension/metadata.json', 'gnome-extension/captureService.js', 'gnome-extension/captureFeedback.js', 'gnome-extension/extension.js']) {
    // Sentences of the app are renamed one step later, with their translations (rename-texts.mjs).
    assert.doesNotMatch(read(`apps/desktop/${file}`), /T3SnapShot|snap-shot@t3|com\.t3tools|T3Code-|"t3code", |Only T3 Code|T3 Code SnapShots/, file)
  }
  const build = read('scripts/build-desktop-artifact.ts')
  const linux = /\n {2}if \(platform === "linux"\) \{\n {4}\/\/ Pin the static AppImage[\s\S]*?\n {2}\}\n/.exec(build)?.[0]
  assert.ok(linux, 'the Linux part of createBuildConfig')
  assert.doesNotMatch(linux, OLD)
  for (const [file, text] of linuxFiles()) assert.equal(read(file), text)
  assert.deepEqual(checkIdentity(process.env.T3_CHECKOUT, []), [])
  // The window keeps its address: sign-ins, stored settings and the phone app hang on it.
  assert.match(read('apps/desktop/src/electron/ElectronProtocol.ts'), /"t3code"/)
})
