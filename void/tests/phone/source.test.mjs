// The phone app: what its source becomes. The finished app is checked by tools/check-phone-apk.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PHONE_APPS, REPLACED, applyPhone, versionCode } from '../../phone-source.mjs'
import { leftoverPhone, moveCatalogs, renamePhoneSource, renamePhoneText } from '../../rename-phone-texts.mjs'

const VOID = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const NAME = 'Void Code'

test('the two apps never share a package, and neither has T3 Code\'s', () => {
  assert.equal(PHONE_APPS.release.id, 'dev.vpex.voidcode.mobile')
  assert.equal(PHONE_APPS.test.id, 'dev.vpex.voidcode.mobile.test')
  assert.notEqual(PHONE_APPS.release.name, PHONE_APPS.test.name)
})

test('Android\'s version number grows with every release', () => {
  const order = ['0.1.16-void.9', '0.1.16-void.10', '0.1.17-void.1', '0.2.0-void.1', '1.0.0-void.1']
  const codes = order.map(versionCode)
  assert.deepEqual(codes, [...codes].sort((a, b) => a - b))
  assert.equal(new Set(codes).size, codes.length)
  assert.equal(versionCode('0.1.16-void.10'), 1161000)
  // Android takes nothing above 2100000000.
  assert.ok(versionCode('20.99.99-void.99') < 2_100_000_000)
  assert.throws(() => versionCode('0.1.16'), /Not a Void Code version/)
  assert.throws(() => versionCode('0.1.16-void.100'), /no longer fits/)
})

test('a missing T3 Code file is reported and stops the build', () => {
  const missing = []
  const edits = []
  applyPhone({ edit() {}, editAll() {}, edits, missing, touched: new Set(), root: path.join(VOID, 'no-such-checkout'), probe: true })
  for (const file of REPLACED) assert.ok(missing.some(m => m.file === file), file)
  assert.ok(missing.some(m => m.file.endsWith('android-icon-foreground.png')))
  // Files of our own are new there, so they are written.
  assert.ok(edits.some(([file]) => file.endsWith('phoneBuild.ts')))
})

test('texts of the phone app get our name, T3\'s services keep theirs', () => {
  assert.equal(renamePhoneText('Update T3 Code to continue.', NAME), 'Update Void Code to continue.')
  assert.equal(renamePhoneText('Sign in to T3 Connect', NAME), 'Sign in to T3 Connect')
  // Who reads a report stays true.
  assert.equal(renamePhoneText('Helps the T3 Code team fix problems.', NAME), 'Helps the T3 Code team (upstream) fix problems.')
  assert.equal(renamePhoneText('Hilft dem T3 Code-Team.', NAME), 'Hilft dem T3-Code-Team (upstream).')
})

test('hints name the page that exists: the phone\'s own stay, the PC\'s follow Void Code', () => {
  assert.equal(renamePhoneText('Change it in Settings → Environments.', NAME), 'Change it in Settings → Environments.')
  assert.equal(renamePhoneText('remove it in Settings → Access in T3 Code on that computer.', NAME), 'remove it in Settings → Connections → Sharing & access in Void Code on that computer.')
  assert.equal(renamePhoneText('unter Einstellungen → Zugriff.', NAME), 'unter Einstellungen → Verbindungen → Freigabe & Zugriff.')
})

test('source files: shown texts change, comments and commands of the original stay right', () => {
  const source = ['// T3 Code draws this.', 'title="T3 Code"', 'gt`Run ${{ command: "t3 pair" }}.`', 'const KEY = "t3code.preferences";'].join('\n')
  assert.equal(renamePhoneSource(source, NAME), ['// T3 Code draws this.', 'title="Void Code"', 'gt`Run ${{ command: "void pair / t3 pair" }}.`', 'const KEY = "t3code.preferences";'].join('\n'))
})

test('translations move with their text; ours get German; nothing is lost silently', () => {
  const old = { a: 'Update T3 Code', b: 'Hello', c: 'New words of ours', d: 'Add one in Settings → Labs.' }
  const now = { a2: 'Update Void Code', b: 'Hello', c: 'New words of ours', d2: 'Add one in Settings → System → Experiments.' }
  const catalogs = {
    'en.json': old,
    'de.json': { a: 'T3 Code aktualisieren', b: 'Hallo', d: 'Füge eins unter Einstellungen → Labs hinzu.' },
    'fr.json': { a: 'Mettre à jour T3 Code', b: 'Bonjour' },
  }
  const done = moveCatalogs({ old, now, catalogs, german: { 'New words of ours': 'Neue Worte von uns' }, name: NAME })
  assert.deepEqual(done.problems, [])
  assert.deepEqual(done.catalogs['de.json'], {
    a2: 'Void Code aktualisieren', b: 'Hallo', c: 'Neue Worte von uns', d2: 'Füge eins unter Einstellungen → System → Experimente hinzu.',
  })
  assert.deepEqual(done.catalogs['fr.json'], { a2: 'Mettre à jour Void Code', b: 'Bonjour' })
  assert.deepEqual(done.catalogs['en.json'], now)

  const without = moveCatalogs({ old, now, catalogs, german: {}, name: NAME })
  assert.match(without.problems.join('\n'), /no German for "New words of ours"/)
  // A text of a fix taken over: the PC app has its German already.
  const fromPc = moveCatalogs({ old, now, catalogs, german: {}, shared: { 'New words of ours': 'Neue Worte', Unused: 'Egal' }, name: NAME })
  assert.deepEqual(fromPc.problems, [])
  assert.equal(fromPc.catalogs['de.json'].c, 'Neue Worte')
  const leftover = moveCatalogs({ old: { a: 'T3 helps' }, now: { a: 'T3 helps' }, catalogs: { 'de.json': { a: 'T3 hilft' } }, german: {}, name: NAME })
  assert.match(leftover.problems.join('\n'), /still T3/)
  const unused = moveCatalogs({ old: {}, now: {}, catalogs: { 'de.json': {} }, german: { Gone: 'Weg' }, name: NAME })
  assert.match(unused.problems.join('\n'), /nobody uses: Gone/)
})

test('the same text in two contexts keeps both translations', () => {
  const old = { x: 'T3 Code', y: 'T3 Code' }
  const now = { x2: 'Void Code', y2: 'Void Code' }
  const { catalogs, problems } = moveCatalogs({ old, now, catalogs: { 'de.json': { x: 'eins T3 Code', y: 'zwei T3 Code' } }, german: {}, name: NAME })
  assert.deepEqual(problems, [])
  assert.deepEqual(catalogs['de.json'], { x2: 'eins Void Code', y2: 'zwei Void Code' })
})

test('what may still say T3', () => {
  for (const ok of ['T3 Connect', 'T3-Connect-Konto', 'T3 Account', 'the T3 Code team (upstream)', 'void pair / t3 pair']) assert.equal(leftoverPhone(ok), false, ok)
  for (const bad of ['Open T3', 'T3 Code', 'T3-Thread', 'run `t3 serve`']) assert.equal(leftoverPhone(bad), true, bad)
})

test('our German texts: every one has its placeholders, says du and has no dash as a filler', () => {
  const german = JSON.parse(fs.readFileSync(path.join(VOID, 'i18n/de-phone.json'), 'utf8'))
  const names = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
  for (const [en, de] of Object.entries(german)) {
    assert.deepEqual(names(de), names(en), en)
    assert.doesNotMatch(en + de, / [–—] /)
    assert.doesNotMatch(de, /\b(?:Ihnen|Ihre[mnrs]?)\b|[a-zäöü,] Sie\b/, de)
  }
})
