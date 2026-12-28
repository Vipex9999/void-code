// tools/check-phone-apk.mjs: it must find T3 Code in an app wherever it hides, and let a clean one pass.
import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { checkApk, checkBytes, checkConfig, checkManifest, checkStrings, hermesStrings, parseManifest, readZip } from '../../../tools/check-phone-apk.mjs'

function zip(files) {
  const parts = [], list = []
  let at = 0
  for (const [name, data, packed = true] of files) {
    const body = packed ? zlib.deflateRawSync(data) : data
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(4, 28)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(packed ? 8 : 0, 10)
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(at, 42)
    // Android pads files so they can be mapped: the local header may be longer than the list says.
    const file = Buffer.concat([local, Buffer.from(name), Buffer.alloc(4), body])
    parts.push(file); list.push(central, Buffer.from(name)); at += file.length
  }
  const directory = Buffer.concat(list), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, directory, end])
}

/** A Hermes bundle with nothing but strings, packed the way Hermes does it: one text may lie inside another. */
function hermes(strings, { header = 12, functions = 3 } = {}) {
  const all = ['prototype', 'length', 'undefined', ...strings]
  let storage = Buffer.alloc(0)
  const small = Buffer.alloc(all.length * 4), overflow = []
  all.forEach((s, i) => {
    const wide = /[^\x00-\x7f]/.test(s)
    const bytes = Buffer.from(s, wide ? 'utf16le' : 'latin1')
    let offset = storage.indexOf(bytes)
    if (offset < 0) { offset = storage.length; storage = Buffer.concat([storage, bytes]) }
    let length = s.length
    if (length >= 0xff) { overflow.push([offset, length]); offset = overflow.length - 1; length = 0xff }
    small.writeUInt32LE(((wide ? 1 : 0) | (offset << 1) | (length << 24)) >>> 0, i * 4)
  })
  const head = Buffer.alloc(128)
  head.writeBigUInt64LE(0x1f1903c103bc1fc6n, 0)
  for (const [at, n] of [[40, functions], [44, 1], [48, 2], [52, all.length], [56, overflow.length], [60, storage.length]]) head.writeUInt32LE(n, at)
  const big = Buffer.alloc(overflow.length * 8)
  overflow.forEach(([o, l], i) => { big.writeUInt32LE(o, i * 8); big.writeUInt32LE(l, i * 8 + 4) })
  return Buffer.concat([head, Buffer.alloc(functions * header), Buffer.alloc(4), Buffer.alloc(8), small, big, storage])
}

const CONFIG = {
  name: 'Void Code Test', version: '0.1.16-void.10', updates: { enabled: false },
  extra: { voidBuild: 'test', pushRelay: false, eas: { projectId: 'void-code', observe: { endpointUrl: 'https://observe.invalid' } } },
}
const WANT = { build: 'test', version: '0.1.16-void.10' }
const app = (strings, more = [], config = CONFIG) => zip([
  ['assets/index.android.bundle', hermes(strings), false], ['assets/app.config', Buffer.from(JSON.stringify(config))], ...more])

test('reads a zip, packed and stored, and notices a broken one', () => {
  const files = readZip(zip([['a.txt', Buffer.from('hello')], ['b.txt', Buffer.from('world'), false]]))
  assert.deepEqual(files.map(f => [f.name, f.read().toString()]), [['a.txt', 'hello'], ['b.txt', 'world']])
  assert.throws(() => readZip(Buffer.from('nothing of the kind, really')), /Not a zip/)
})

test('reads every string of a bundle: long ones, umlauts, old and new headers', () => {
  const long = 'x'.repeat(300)
  for (const header of [12, 16]) assert.deepEqual(hermesStrings(hermes(['Grüße', long, 'short'], { header })).slice(3), ['Grüße', long, 'short'])
  assert.throws(() => hermesStrings(Buffer.from('var a = 1;'.repeat(20))), /Not a Hermes/)
  // A version whose layout nobody knows must stop the check, not pass it.
  const strange = hermes(['short'])
  strange.writeUInt32LE(400, 40)
  assert.throws(() => hermesStrings(strange), /Unknown Hermes/)
})

test('a bundle with as many strings as the real one', () => {
  const { problems, strings } = checkApk(app(Array.from({ length: 200_000 }, (_, i) => i % 2 ? 'even' : 'odd')), WANT)
  assert.deepEqual(problems, [])
  assert.equal(strings.length, 200_003)
})

test('a clean app passes', () => {
  const { problems, strings } = checkApk(app(['Void Code', 'voidcode://', 'Sign in to T3 Connect', 'Helps the T3 Code team (upstream) fix it.', 't3code://pair?', 't3code://app/']), WANT)
  assert.deepEqual(problems, [])
  assert.equal(strings.length, 9)
})

test('finds T3 Code\'s name, package, links and update server in the code', () => {
  for (const s of ['T3 Code', 'Öffne T3 Code für mehr', 'com.t3tools.t3code', 't3code://', 't3code://threads/', 'https://u.expo.dev/abc', 'the T3 Code team'])
    assert.equal(checkStrings(['fine', s]).length, 1, s)
  // An allowed note does not cover a second mention beside it.
  assert.equal(checkStrings(['A setting in T3 Code overrides this. Open T3 Code.']).length, 1)
  assert.deepEqual(checkStrings(['A setting in T3 Code overrides this.', 'T3 Code for GitHub']), [])
  // Found although it lies inside an allowed text in the file.
  assert.equal(checkApk(app(['the T3 Code team (upstream)', 'T3 Code']), WANT).problems.length, 1)
})

test('finds them in every other file, in both ways of writing', () => {
  assert.equal(checkBytes('classes.dex', Buffer.from('\0\x07T3 Code\0')).length, 1)
  assert.equal(checkBytes('resources.arsc', Buffer.from('com.t3tools.t3code', 'utf16le')).length, 1)
  assert.equal(checkBytes('odd.bin', Buffer.concat([Buffer.from([1]), Buffer.from('com.t3tools', 'utf16le')])).length, 1)
  assert.deepEqual(checkBytes('classes.dex', Buffer.from('expo.modules.t3agentnotifications')), [])
  assert.equal(checkApk(app([], [['classes.dex', Buffer.from('open t3code://threads')]]), WANT).problems.length, 1)
  assert.equal(checkApk(app([], [['META-INF/com.t3tools.x.version', Buffer.from('1')]]), WANT).problems.length, 1)
})

test('an app without code or settings does not pass', () => {
  assert.equal(checkApk(zip([['a', Buffer.from('b')]]), WANT).problems.length, 2)
})

test('the settings inside must be ours', () => {
  assert.deepEqual(checkConfig(CONFIG, WANT), [])
  assert.equal(checkConfig(CONFIG, { build: 'release', version: WANT.version }).length, 2)
  assert.match(checkConfig({ ...CONFIG, updates: { enabled: false, url: 'https://x' } }, WANT)[0], /updates/)
  assert.match(checkConfig({ ...CONFIG, extra: { ...CONFIG.extra, eas: { projectId: 'void-code', observe: { endpointUrl: 'https://relay.example/v1/mobile/observe' } } } }, WANT)[0], /crash reports/)
  assert.match(checkConfig({ ...CONFIG, extra: { ...CONFIG.extra, observability: { tracesToken: 'x' } } }, WANT)[0], /connection reports/)
  // Without a name there, Expo's module for reports keeps the app from starting.
  assert.match(checkConfig({ ...CONFIG, extra: { ...CONFIG.extra, eas: { observe: CONFIG.extra.eas.observe } } }, WANT)[0], /Expo project/)
  assert.match(checkConfig({ ...CONFIG, owner: 'someone' }, WANT)[0], /Expo project/)
})

const ID = 'dev.vpex.voidcode.mobile.test'
const manifest = ({ id = ID, updates = 'false', scheme = 'voidcode', authority = `${ID}.files`, more = '' } = {}) => `N: android=http://schemas.android.com/apk/res/android (line=2)
  E: manifest (line=2)
    A: http://schemas.android.com/apk/res/android:versionCode(0x0101021b)=1161000
    A: http://schemas.android.com/apk/res/android:versionName(0x0101021c)="0.1.16-void.10" (Raw: "0.1.16-void.10")
    A: package="${id}" (Raw: "${id}")
      E: queries (line=20)
          E: intent (line=21)
              E: data (line=22)
                A: http://schemas.android.com/apk/res/android:scheme(0x01010027)="https" (Raw: "https")
      E: application (line=30)
        A: http://schemas.android.com/apk/res/android:label(0x01010001)=@0x7f120020
          E: meta-data (line=31)
            A: http://schemas.android.com/apk/res/android:name(0x01010003)="expo.modules.updates.ENABLED" (Raw: "expo.modules.updates.ENABLED")
            A: http://schemas.android.com/apk/res/android:value(0x01010024)=${updates}
          E: activity (line=33)
              E: intent-filter (line=34)
                  E: data (line=35)
                    A: http://schemas.android.com/apk/res/android:scheme(0x01010027)="${scheme}" (Raw: "${scheme}")
          E: provider (line=40)
            A: http://schemas.android.com/apk/res/android:authorities(0x01010018)="${authority}" (Raw: "${authority}")
${more}`

test('the manifest: package, version, links, updates, and nothing that keeps two apps apart', () => {
  const want = { id: ID, code: 1161000, version: '0.1.16-void.10' }
  const check = change => checkManifest(parseManifest(manifest(change)), want)
  assert.deepEqual(check(), [])
  assert.match(check({ id: 'com.t3tools.t3code' })[0], /package com\.t3tools/)
  assert.match(check({ updates: 'true' })[0], /updates/)
  assert.match(check({ scheme: 't3code' }).join(), /no claim on: t3code/)
  assert.match(check({ authority: 'com.example.files' })[0], /not named after/)
  assert.match(check({ more: '          E: meta-data (line=50)\n            A: http://schemas.android.com/apk/res/android:name(0x01010003)="expo.modules.updates.EXPO_UPDATE_URL"\n            A: http://schemas.android.com/apk/res/android:value(0x01010024)="https://u.expo.dev/x"' })[0], /update server is set/)
  assert.equal(checkManifest(parseManifest(manifest()), { ...want, code: 5 }).length, 1)
})
