// Code signing for the Windows installer, used by the build job of .github/workflows/release.yml.
//   node tools/sign-windows.mjs mode                                  which way, from the settings in the environment
//   node tools/sign-windows.mjs check <exe>                           fails unless <exe> carries an Authenticode signature
//   node tools/sign-windows.mjs finish <release dir> <signed exe> <T3 Code checkout>
//                                                                     puts a signed installer in place: new sha512 and size
//                                                                     in latest.yml, new blockmap
// Without any settings nothing is signed and the release runs as before. Two ways (docs/CODE_SIGNING.md):
//   signpath  SignPath Foundation, free for open source. Signs the finished installer after the build; every release
//             waits for a manual approval at SignPath.
//   azure     Azure Artifact Signing (paid). T3 Code's own build signs every file inside the installer and the
//             installer itself through jsign, so latest.yml is already right.
// The repository variable VOID_SIGNING (signpath, azure, off) picks one by name; a named way that lacks a setting stops
// the run. Unset, the way whose settings are all there is taken, Azure first.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

export const SETTINGS = {
  signpath: ['SIGNPATH_API_TOKEN', 'SIGNPATH_ORGANIZATION_ID', 'SIGNPATH_PROJECT_SLUG', 'SIGNPATH_SIGNING_POLICY_SLUG'],
  azure: [
    'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET',
    'AZURE_TRUSTED_SIGNING_ENDPOINT', 'AZURE_TRUSTED_SIGNING_ACCOUNT_NAME',
    'AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME', 'AZURE_TRUSTED_SIGNING_PUBLISHER_NAME',
  ],
}

export const RELEASE_REF = 'refs/heads/void'

/** { mode: 'signpath' | 'azure' | 'off', notes: string[], warnings: string[], error?: string } */
export function chooseMode(env) {
  const missing = way => SETTINGS[way].filter(name => !String(env[name] ?? '').trim())
  const notes = []
  const warnings = []
  const wanted = String(env.VOID_SIGNING ?? '').trim().toLowerCase()
  let mode
  if (wanted === 'off') {
    notes.push('Code signing is switched off (VOID_SIGNING=off).')
    return { mode: 'off', notes, warnings }
  } else if (wanted === 'signpath' || wanted === 'azure') {
    const gaps = missing(wanted)
    if (gaps.length) return { mode: 'off', notes, warnings, error: `VOID_SIGNING=${wanted}, but these are not set: ${gaps.join(', ')}` }
    mode = wanted
  } else if (wanted) {
    return { mode: 'off', notes, warnings, error: `VOID_SIGNING=${wanted}: use signpath, azure or off` }
  } else {
    for (const way of ['azure', 'signpath']) {
      const gaps = missing(way)
      if (!gaps.length) { mode ??= way; continue }
      if (gaps.length < SETTINGS[way].length) warnings.push(`Code signing through ${way} is half set up, missing: ${gaps.join(', ')}`)
    }
    if (mode === 'azure' && !missing('signpath').length) notes.push('Both ways are set up; Azure signs, because it also signs the files inside the installer.')
    mode ??= 'off'
  }
  // A SignPath Foundation signature needs a manual approval: only for a release that is going to be published.
  if (mode === 'signpath' && String(env.WILL_PUBLISH ?? '').trim() === 'false') {
    notes.push('This run does not publish, so the installer is not sent to SignPath.')
    mode = 'off'
  }
  // docs/CODE_SIGNING.md promises SignPath's certificate only for builds of the void branch.
  const ref = String(env.GITHUB_REF ?? '').trim()
  if (mode === 'signpath' && ref && ref !== RELEASE_REF) {
    warnings.push(`This run builds ${ref}, not ${RELEASE_REF}: the installer is not sent to SignPath and stays unsigned.`)
    mode = 'off'
  }
  notes.push(mode === 'off' ? 'The installer is not signed.' : `The installer is signed through ${mode}.`)
  return { mode, notes, warnings }
}

/** True when the PE file in <head> (its first few KB) points to an Authenticode signature that fits in <fileSize>;
 *  <readAt>(offset, length) reads the certificate header. */
export function hasAuthenticodeSignature(head, fileSize, readAt) {
  if (head.length < 64 || head.toString('latin1', 0, 2) !== 'MZ') return false
  const pe = head.readUInt32LE(0x3c)
  if (pe + 24 + 2 > head.length || head.toString('latin1', pe, pe + 4) !== 'PE\0\0') return false
  const opt = pe + 24
  const magic = head.readUInt16LE(opt)
  const plus = magic === 0x20b
  if (!plus && magic !== 0x10b) return false
  const countAt = opt + (plus ? 108 : 92)
  const dirs = opt + (plus ? 112 : 96)
  if (dirs + 5 * 8 > head.length || head.readUInt32LE(countAt) <= 4) return false
  // Data directory 4 (security): a file offset, not an RVA.
  const at = head.readUInt32LE(dirs + 4 * 8)
  const size = head.readUInt32LE(dirs + 4 * 8 + 4)
  if (!at || size < 8 || at + size > fileSize) return false
  const cert = readAt(at, 8)
  // WIN_CERTIFICATE: dwLength, wRevision 0x0200, wCertificateType 0x0002 (PKCS#7 SignedData).
  return cert.length === 8 && cert.readUInt32LE(0) >= 8 && cert.readUInt16LE(4) === 0x0200 && cert.readUInt16LE(6) === 0x0002
}

export function isSignedFile(file) {
  const fd = fs.openSync(file, 'r')
  try {
    const { size } = fs.fstatSync(fd)
    const read = (offset, length) => {
      const buf = Buffer.alloc(Math.max(0, Math.min(length, size - offset)))
      fs.readSync(fd, buf, 0, buf.length, offset)
      return buf
    }
    return hasAuthenticodeSignature(read(0, 4096), size, read)
  } finally {
    fs.closeSync(fd)
  }
}

/** electron-builder's form: base64 of SHA-512. */
export async function sha512File(file) {
  const hash = crypto.createHash('sha512')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('base64')
}

const unquote = value => value.trim().replace(/^(['"])(.*)\1$/, '$2')

/** latest.yml with new sha512 and size for <name>: in its entry under files, and at the top when path names it. */
export function rewriteLatestYml(text, name, { sha512, size }) {
  const lines = text.split('\n')
  const seen = { entry: false, sha512: false, size: false }
  let inEntry = false
  let topPath = null
  lines.forEach((line, i) => {
    const item = /^\s*-\s+url:\s*(.+?)\s*$/.exec(line)
    if (item) { inEntry = unquote(item[1]) === name; seen.entry ||= inEntry; return }
    if (/^\S/.test(line)) inEntry = false
    for (const key of inEntry ? ['sha512', 'size'] : []) {
      if (!new RegExp(`^\\s+${key}:`).test(line)) continue
      lines[i] = line.replace(/:.*$/, `: ${key === 'size' ? size : sha512}`)
      seen[key] = true
    }
    const top = /^path:\s*(.+?)\s*$/.exec(line)
    if (top) topPath = unquote(top[1])
  })
  if (!seen.entry) throw new Error(`latest.yml has no entry for ${name}`)
  if (!seen.sha512 || !seen.size) throw new Error(`latest.yml: the entry for ${name} lacks sha512 or size`)
  // The top-level sha512 (for old updaters) belongs to the file named by path.
  if (topPath === name) lines.forEach((line, i) => { if (/^sha512:/.test(line)) lines[i] = `sha512: ${sha512}` })
  return lines.join('\n')
}

/** electron-builder's own blockmap writer, from the T3 Code checkout the installer was built in. */
export function loadBlockMap(checkout) {
  const fromDesktop = createRequire(path.join(path.resolve(checkout), 'apps/desktop/package.json'))
  const fromBuilder = createRequire(fromDesktop.resolve('electron-builder'))
  let dir = path.dirname(fromBuilder.resolve('app-builder-lib'))
  while (path.basename(dir) !== 'app-builder-lib') {
    const up = path.dirname(dir)
    if (up === dir) throw new Error('app-builder-lib not found next to electron-builder')
    dir = up
  }
  return createRequire(import.meta.url)(path.join(dir, 'out/targets/blockmap/blockmap.js')).buildBlockMap
}

/** Puts <signedExe> in place of the installer of the same name in <releaseDir>; latest.yml and the blockmap follow. */
export async function finish(releaseDir, signedExe, { buildBlockMap, isSigned = isSignedFile } = {}) {
  const name = path.basename(signedExe)
  const target = path.join(releaseDir, name)
  const latest = path.join(releaseDir, 'latest.yml')
  if (!fs.existsSync(target)) throw new Error(`${target} is missing: the signed file must keep the installer's name`)
  if (!isSigned(signedExe)) throw new Error(`${signedExe} carries no Authenticode signature`)
  // A signature only adds bytes: a smaller or equal file is not this installer with a signature.
  if (!isSigned(target) && fs.statSync(signedExe).size <= fs.statSync(target).size) throw new Error(`${signedExe} is not larger than the unsigned installer`)
  const blockmap = `${target}.blockmap`
  if (fs.existsSync(blockmap) && !buildBlockMap) throw new Error('the installer has a blockmap, but no way to write a new one')
  if (path.resolve(signedExe) !== path.resolve(target)) fs.copyFileSync(signedExe, target)
  const sha512 = await sha512File(target)
  const { size } = fs.statSync(target)
  if (buildBlockMap) {
    const info = await buildBlockMap(target, 'gzip', blockmap)
    if (info?.sha512 && info.sha512 !== sha512) throw new Error('the new blockmap was built from another file')
  }
  fs.writeFileSync(latest, rewriteLatestYml(fs.readFileSync(latest, 'utf8'), name, { sha512, size }))
  return { file: target, sha512, size }
}

function appendTo(variable, text) {
  if (process.env[variable]) fs.appendFileSync(process.env[variable], `${text}\n`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [command, ...args] = process.argv.slice(2)
  try {
    if (command === 'mode') {
      const { mode, notes, warnings, error } = chooseMode(process.env)
      for (const warning of warnings) console.log(`::warning::${warning}`)
      if (error) { console.log(`::error::${error}`); process.exit(1) }
      for (const note of notes) console.log(note)
      appendTo('GITHUB_OUTPUT', `mode=${mode}`)
      appendTo('GITHUB_STEP_SUMMARY', `Code signing: ${mode}`)
    } else if (command === 'check' && args.length === 1) {
      if (!isSignedFile(args[0])) throw new Error(`${args[0]} carries no Authenticode signature`)
      console.log(`${args[0]} is signed.`)
    } else if (command === 'finish' && args.length === 3) {
      const { file, sha512, size } = await finish(args[0], args[1], { buildBlockMap: loadBlockMap(args[2]) })
      console.log(`${file} is signed; latest.yml: sha512 ${sha512}, size ${size}; blockmap rebuilt.`)
    } else {
      console.error('usage: sign-windows.mjs mode | check <exe> | finish <release dir> <signed exe> <T3 Code checkout>')
      process.exit(2)
    }
  } catch (error) {
    console.log(`::error::${error.message}`)
    process.exit(1)
  }
}
