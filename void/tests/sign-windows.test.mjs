// tools/sign-windows.mjs: no settings, no signing; a signed installer gets its own sha512, size and blockmap.
//   node --test void/tests/sign-windows.test.mjs
// With T3_CHECKOUT=<T3 Code checkout with node_modules> the blockmap also comes from electron-builder itself.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SETTINGS, chooseMode, finish, hasAuthenticodeSignature, isSignedFile, loadBlockMap, rewriteLatestYml } from '../../tools/sign-windows.mjs'

const all = way => Object.fromEntries(SETTINGS[way].map(name => [name, `x-${name}`]))

test('without settings nothing is signed and nothing warns', () => {
  assert.deepEqual(chooseMode({}), { mode: 'off', notes: ['The installer is not signed.'], warnings: [] })
  assert.equal(chooseMode({ VOID_SIGNING: '', SIGNPATH_API_TOKEN: '  ' }).mode, 'off')
  assert.deepEqual(chooseMode({ SIGNPATH_API_TOKEN: '  ' }).warnings, [])
})

test('the way whose settings are all there signs; Azure first, since it also signs the files inside', () => {
  assert.equal(chooseMode(all('signpath')).mode, 'signpath')
  assert.equal(chooseMode(all('azure')).mode, 'azure')
  const both = chooseMode({ ...all('signpath'), ...all('azure') })
  assert.equal(both.mode, 'azure')
  assert.match(both.notes.join(' '), /Both ways/)
})

test('half a setup warns and stays unsigned instead of turning the run red', () => {
  const { SIGNPATH_API_TOKEN, ...rest } = all('signpath')
  const result = chooseMode(rest)
  assert.equal(result.mode, 'off')
  assert.equal(result.error, undefined)
  assert.match(result.warnings.join(), /signpath is half set up, missing: SIGNPATH_API_TOKEN/)
})

test('VOID_SIGNING names the way; a named way without its settings stops the run', () => {
  assert.equal(chooseMode({ ...all('signpath'), ...all('azure'), VOID_SIGNING: 'signpath' }).mode, 'signpath')
  assert.equal(chooseMode({ ...all('azure'), VOID_SIGNING: 'OFF' }).mode, 'off')
  assert.match(chooseMode({ ...all('signpath'), VOID_SIGNING: 'azure' }).error, /VOID_SIGNING=azure, but these are not set: AZURE_TENANT_ID/)
  assert.match(chooseMode({ VOID_SIGNING: 'yes' }).error, /use signpath, azure or off/)
})

test('SignPath (manual approval) only for runs that publish; Azure signs every run', () => {
  assert.equal(chooseMode({ ...all('signpath'), WILL_PUBLISH: 'false' }).mode, 'off')
  assert.equal(chooseMode({ ...all('signpath'), WILL_PUBLISH: 'true' }).mode, 'signpath')
  assert.equal(chooseMode({ ...all('azure'), WILL_PUBLISH: 'false' }).mode, 'azure')
})

test('SignPath only for the void branch, as docs/CODE_SIGNING.md promises; other branches warn and stay unsigned', () => {
  assert.equal(chooseMode({ ...all('signpath'), GITHUB_REF: 'refs/heads/void' }).mode, 'signpath')
  const other = chooseMode({ ...all('signpath'), VOID_SIGNING: 'signpath', GITHUB_REF: 'refs/heads/feat/x' })
  assert.equal(other.mode, 'off')
  assert.equal(other.error, undefined)
  assert.match(other.warnings.join(), /refs\/heads\/feat\/x, not refs\/heads\/void/)
  assert.equal(chooseMode({ ...all('azure'), GITHUB_REF: 'refs/heads/feat/x' }).mode, 'azure')
})

/** A minimal PE file, with a WIN_CERTIFICATE at the end when signed. */
function pe({ signed = true, plus = false, size = 2048, certType = 2 } = {}) {
  const buf = Buffer.alloc(size, 0x5a)
  buf.fill(0, 0, 0x200)
  buf.write('MZ', 0, 'latin1')
  buf.writeUInt32LE(0x80, 0x3c)
  buf.write('PE\0\0', 0x80, 'latin1')
  const opt = 0x80 + 24
  buf.writeUInt16LE(plus ? 0x20b : 0x10b, opt)
  buf.writeUInt32LE(16, opt + (plus ? 108 : 92))
  if (signed) {
    const dirs = opt + (plus ? 112 : 96)
    const at = size - 64
    buf.writeUInt32LE(at, dirs + 32)
    buf.writeUInt32LE(64, dirs + 36)
    buf.writeUInt32LE(64, at)
    buf.writeUInt16LE(0x0200, at + 4)
    buf.writeUInt16LE(certType, at + 6)
  }
  return buf
}
const signedIn = buf => hasAuthenticodeSignature(buf.subarray(0, 4096), buf.length, (at, n) => buf.subarray(at, at + n))

test('an Authenticode signature is found in 32- and 64-bit PE files, and only there', () => {
  assert.equal(signedIn(pe()), true)
  assert.equal(signedIn(pe({ plus: true })), true)
  assert.equal(signedIn(pe({ signed: false })), false)
  assert.equal(signedIn(pe({ certType: 1 })), false)
  assert.equal(signedIn(pe().subarray(0, 2000)), false, 'certificate beyond the end of the file')
  assert.equal(signedIn(Buffer.from('#!/bin/sh\necho not a PE file\n'.padEnd(200))), false)
})

const NAME = 'Void-Code-0.1.14-void.1-x64.exe'
const LATEST = `version: 0.1.14-void.1
files:
  - url: ${NAME}
    sha512: OLDOLD==
    size: 2000
path: ${NAME}
sha512: OLDOLD==
releaseDate: '2026-12-07T05:01:02.003Z'
`

test('latest.yml gets the new sha512 and size in both places and keeps everything else', () => {
  const out = rewriteLatestYml(LATEST, NAME, { sha512: 'NEW+/==', size: 2112 })
  assert.equal(out, LATEST.replaceAll('OLDOLD==', 'NEW+/==').replace('size: 2000', 'size: 2112'))
  assert.throws(() => rewriteLatestYml(LATEST, 'Other.exe', { sha512: 'x', size: 1 }), /no entry for Other\.exe/)
  assert.throws(() => rewriteLatestYml(LATEST.replace('    size: 2000\n', ''), NAME, { sha512: 'x', size: 1 }), /lacks sha512 or size/)
  const quoted = LATEST.replace(`url: ${NAME}`, `url: '${NAME}'`)
  assert.match(rewriteLatestYml(quoted, NAME, { sha512: 'Q==', size: 9 }), /sha512: Q==\n    size: 9\npath/)
})

function release() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-sign-'))
  fs.mkdirSync(path.join(dir, 'release'))
  fs.mkdirSync(path.join(dir, 'signed'))
  fs.writeFileSync(path.join(dir, 'release', NAME), pe({ signed: false, size: 2000 }))
  fs.writeFileSync(path.join(dir, 'release', `${NAME}.blockmap`), 'old blockmap')
  fs.writeFileSync(path.join(dir, 'release', 'latest.yml'), LATEST)
  const signed = pe({ size: 2112 })
  fs.writeFileSync(path.join(dir, 'signed', NAME), signed)
  return { dir, signed }
}

test('finish: the signed installer replaces the unsigned one, with a sha512 and size of its own and a new blockmap', async () => {
  const { dir, signed } = release()
  const sha512 = crypto.createHash('sha512').update(signed).digest('base64')
  const built = []
  const buildBlockMap = async (file, format, out) => {
    built.push([path.basename(file), format, path.basename(out)])
    fs.writeFileSync(out, 'new blockmap')
    return { size: fs.statSync(file).size, sha512: crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64') }
  }
  const result = await finish(path.join(dir, 'release'), path.join(dir, 'signed', NAME), { buildBlockMap })
  assert.deepEqual({ sha512: result.sha512, size: result.size }, { sha512, size: 2112 })
  assert.deepEqual(fs.readFileSync(path.join(dir, 'release', NAME)), signed)
  assert.equal(isSignedFile(path.join(dir, 'release', NAME)), true)
  assert.deepEqual(built, [[NAME, 'gzip', `${NAME}.blockmap`]])
  assert.equal(fs.readFileSync(path.join(dir, 'release', `${NAME}.blockmap`), 'utf8'), 'new blockmap')
  const latest = fs.readFileSync(path.join(dir, 'release', 'latest.yml'), 'utf8')
  assert.equal(latest.match(new RegExp(`sha512: ${sha512.replace(/[+/]/g, '\\$&')}`, 'g'))?.length, 2)
  assert.match(latest, /size: 2112/)
  assert.match(latest, /^version: 0\.1\.14-void\.1\n/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('finish refuses a file without a signature, a stale blockmap and a different name, and leaves latest.yml alone', async () => {
  const { dir } = release()
  const rel = path.join(dir, 'release')
  const noop = async () => ({})
  fs.writeFileSync(path.join(dir, 'unsigned.exe'), pe({ signed: false, size: 2112 }))
  fs.copyFileSync(path.join(dir, 'unsigned.exe'), path.join(dir, 'signed', 'x.exe'))
  await assert.rejects(finish(rel, path.join(dir, 'signed', 'x.exe'), { buildBlockMap: noop }), /x\.exe is missing/)
  fs.copyFileSync(path.join(dir, 'unsigned.exe'), path.join(dir, 'signed', NAME))
  await assert.rejects(finish(rel, path.join(dir, 'signed', NAME), { buildBlockMap: noop }), /no Authenticode signature/)
  fs.writeFileSync(path.join(dir, 'signed', NAME), pe())
  await assert.rejects(finish(rel, path.join(dir, 'signed', NAME)), /no way to write a new one/)
  fs.writeFileSync(path.join(dir, 'signed', NAME), pe({ size: 1900 }))
  await assert.rejects(finish(rel, path.join(dir, 'signed', NAME), { buildBlockMap: noop }), /not larger/)
  assert.equal(fs.readFileSync(path.join(rel, 'latest.yml'), 'utf8'), LATEST)
  assert.equal(fs.statSync(path.join(rel, NAME)).size, 2000)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('electron-builder\'s own blockmap writer agrees on the sha512', { skip: !process.env.T3_CHECKOUT && 'set T3_CHECKOUT' }, async () => {
  const buildBlockMap = loadBlockMap(process.env.T3_CHECKOUT)
  const { dir, signed } = release()
  const result = await finish(path.join(dir, 'release'), path.join(dir, 'signed', NAME), { buildBlockMap })
  assert.equal(result.sha512, crypto.createHash('sha512').update(signed).digest('base64'))
  assert.ok(fs.statSync(path.join(dir, 'release', `${NAME}.blockmap`)).size > 20)
  fs.rmSync(dir, { recursive: true, force: true })
})

/** The steps of one job of release.yml, as text blocks, without a YAML library. */
function steps(job) {
  const text = fs.readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8')
  const start = text.indexOf(`\n  ${job}:\n`)
  const rest = text.slice(start + 1)
  const end = rest.slice(1).search(/\n {2}[\w-]+:\n/)
  const body = end < 0 ? rest : rest.slice(0, end + 1)
  const code = body.split('\n').filter(line => !/^\s*#/.test(line)).join('\n')
  return { head: code.slice(0, code.indexOf('\n    steps:\n')), list: code.split('\n      - ').slice(1).map(s => `- ${s}\n`) }
}
const named = (list, part) => list.findIndex(s => s.includes(`name: ${part}`) || s.includes(`name: "${part}`))

test('release.yml: without settings every signing step is skipped, so the run goes on as before', () => {
  const { list } = steps('build')
  const signing = list.filter(s => /Code signing/.test(s.split('\n')[0]) || /signpath|sign-windows\.mjs/i.test(s))
  // which way, Azure setup, Azure check, hand to SignPath, sign at SignPath, put in place
  assert.equal(signing.length, 6)
  const [decide, ...rest] = signing
  assert.match(decide, /id: signing\n/)
  assert.match(decide, /run: node overlay\/tools\/sign-windows\.mjs mode\n/)
  assert.doesNotMatch(decide, /\bif:/, 'the decision itself always runs (and is green without settings)')
  for (const step of rest) assert.match(step, /\n {8}if: steps\.signing\.outputs\.mode == '(azure|signpath)'\n/, step.split('\n')[0])
})

test('release.yml: Azure is set up before T3 Code\'s build, SignPath signs after it and before the installer is passed on', () => {
  const { list, head } = steps('build')
  const pack = named(list, 'Package')
  const upload = list.findIndex(s => /name: installer\n/.test(s))
  assert.ok(named(list, 'Code signing: which way') < pack)
  assert.ok(named(list, 'Code signing: Azure') < pack)
  for (const part of ['Code signing: the installer carries', 'Code signing: hand', 'Code signing: sign at SignPath', 'Code signing: put the signed']) {
    const at = named(list, part)
    assert.ok(at > pack && at < upload, part)
  }
  const submit = list[named(list, 'Code signing: sign at SignPath')]
  // v3 talks to SignPath's Pipeline Connector; v2's GitHub Actions Connector is deprecated.
  assert.match(submit, /uses: signpath\/github-action-submit-signing-request@v3\n/)
  // SignPath downloads the unsigned artifact with the job's token.
  assert.match(head, /\n {4}permissions:\n {6}contents: read\n {6}actions: read\n/)
  assert.match(submit, /github-artifact-id: \$\{\{ steps\.unsigned\.outputs\.artifact-id \}\}/)
  assert.match(submit, /api-token: \$\{\{ secrets\.SIGNPATH_API_TOKEN \}\}/)
  const out = /output-artifact-directory: (\S+)/.exec(submit)[1]
  assert.match(list[named(list, 'Code signing: put the signed')], new RegExp(`sign-windows\\.mjs finish src/release "${out}/Void-Code-\\$VERSION-x64\\.exe" src\\n`))
  assert.match(list[named(list, 'Code signing: hand')], /id: unsigned\n/)
  // The approval may take hours: the job's time limit grows only when SignPath is set up.
  const wait = Number(/wait-for-completion-timeout-in-seconds: (\d+)/.exec(submit)[1])
  const [, long, short] = /timeout-minutes: \$\{\{ vars\.SIGNPATH_PROJECT_SLUG && (\d+) \|\| (\d+) \}\}/.exec(head)
  assert.equal(Number(short), 75)
  assert.ok(Number(long) <= 360 && Number(long) * 60 > wait + 60 * 60, 'room for the build plus the wait, within GitHub\'s 6 hours')
})

test('release.yml: every setting the script knows reaches the decision step', () => {
  const decide = steps('build').list[named(steps('build').list, 'Code signing: which way')]
  for (const name of [...SETTINGS.signpath, ...SETTINGS.azure, 'VOID_SIGNING', 'WILL_PUBLISH']) assert.match(decide, new RegExp(`\\n {10}${name}: \\$\\{\\{`), name)
  assert.doesNotMatch(decide, /AZURE_CLIENT_SECRET: \$\{\{ vars\./, 'secrets stay secrets')
})
