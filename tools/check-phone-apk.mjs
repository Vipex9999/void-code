// Is this finished APK ours, and only ours? Reads the file itself, not the source it was built from.
//   node tools/check-phone-apk.mjs <apk> --build test|release --version 0.1.16-void.10 [--cert <sha256>] [--sdk <build-tools>] [--list]
//
// It stops the build when the app is called like T3 Code's, carries its package, its links or its web address, could load
// code from its update server, or would send crash reports to it. --list prints every string that names T3 at all.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { PHONE_APPS, versionCode } from '../void/phone-source.mjs'

/** The entries of a zip file (an APK is one). Reads the list at its end, as Android does. */
export function readZip(buf) {
  let end = buf.length - 22
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) throw new Error('Not a zip file')
  const entries = []
  for (let i = 0, at = buf.readUInt32LE(end + 16); i < buf.readUInt16LE(end + 10); i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('Broken zip file')
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), full = buf.readUInt32LE(at + 24)
    const name = buf.toString('utf8', at + 46, at + 46 + buf.readUInt16LE(at + 28))
    const local = buf.readUInt32LE(at + 42)
    entries.push({
      name,
      read() {
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
        const raw = buf.subarray(start, start + size)
        const data = method === 0 ? raw : zlib.inflateRawSync(raw)
        if (data.length !== full) throw new Error(`${name}: ${data.length} bytes instead of ${full}`)
        return data
      },
    })
    at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32)
  }
  return entries
}

/**
 * Every string of a Hermes bundle, whole. A search through the bytes is not enough: Hermes stores overlapping strings in
 * one place ("T3 Code" inside a longer text) and texts with an umlaut in two bytes per letter.
 */
export function hermesStrings(buf) {
  if (buf.length < 128 || buf.readBigUInt64LE(0) !== 0x1f1903c103bc1fc6n) throw new Error('Not a Hermes bundle')
  const functions = buf.readUInt32LE(40), kinds = buf.readUInt32LE(44), identifiers = buf.readUInt32LE(48)
  const count = buf.readUInt32LE(52), overflow = buf.readUInt32LE(56), storage = buf.readUInt32LE(60)
  // The header of a function is 16 bytes long, 12 in newer versions. Only the right one gives readable names.
  for (const header of [16, 12]) {
    const small = 128 + functions * header + kinds * 4 + identifiers * 4
    const big = small + count * 4
    const text = big + overflow * 8
    if (text + storage > buf.length) continue
    const strings = []
    for (let i = 0; i < count; i++) {
      const entry = buf.readUInt32LE(small + i * 4)
      const wide = (entry & 1) === 1
      let offset = (entry >>> 1) & 0x7fffff, length = entry >>> 24
      if (length === 0xff) {
        if (offset >= overflow) { strings.length = 0; break }
        length = buf.readUInt32LE(big + offset * 8 + 4)
        offset = buf.readUInt32LE(big + offset * 8)
      }
      const bytes = wide ? length * 2 : length
      if (offset + bytes > storage) { strings.length = 0; break }
      strings.push(buf.toString(wide ? 'utf16le' : 'latin1', text + offset, text + offset + bytes))
    }
    const known = new Set(strings)
    if (['prototype', 'length', 'undefined'].every(s => known.has(s))) return strings
  }
  throw new Error('Unknown Hermes version: its strings cannot be read')
}

/** What must not be in the app, and why. */
const FORBIDDEN = [
  [/com\.t3tools/i, 'T3 Code\'s package name'],
  [/\bt3code(?:-dev|-preview)?:\/\//, 'T3 Code\'s own link'],
  [/T3[ -]Code/, 'T3 Code\'s name'],
  [/u\.expo\.dev/, 'an update server'],
  [/d763fcb8-d37c-41ea-a773-b54a0ab4a454/, 'T3 Code\'s Expo project'],
]
/** What may be there, whole strings or parts of one, and why. */
const ALLOWED = [
  // Who reads a shared trace: stated truthfully, with "upstream" behind it.
  /T3 Code team \(upstream\)|T3-Code-Team \(upstream\)/g,
  // T3's own GitHub app, and the name GitHub shows for it when somebody signs in with it.
  /^T3 Code for GitHub$/g,
  // How a computer's list of codes names one that links two computers. rename-texts.mjs keeps it on purpose.
  /^T3 Code link$/g,
  // Notes inside shared data formats (the t3.json file, the relay's list of calls). No screen shows them.
  /T3 Code Relay API|project configuration for T3 Code \(t3\.json/g,
  /shown in the T3 Code scripts menu|executed in a T3 Code terminal at the project root|team members can import into T3 Code\./g,
  /Checked before T3 Code's built-in icon|setting in T3 Code overrides this|project folder that T3 Code should leave out/g,
  /in place of T3 Code's own worktrees and links|T3 Code removes the checkouts it leaves|opens this repository in T3 Code\./g,
  // Read, never opened: a pairing code from a computer that runs the original, and the address of the PC app's window.
  /^t3code:\/\/(?:pair\?|app\/)$/g,
]
const forbidden = text => {
  const rest = ALLOWED.reduce((s, ok) => s.replace(ok, ''), text)
  return FORBIDDEN.filter(([pattern]) => pattern.test(rest)).map(([, why]) => why)
}

export const checkStrings = strings => [...new Set(strings)].flatMap(s =>
  forbidden(s).map(why => `${why} in the app's code: ${JSON.stringify(s.length > 200 ? `${s.slice(0, 200)}...` : s)}`))

/** Any other file of the app, byte for byte, in both ways Android writes text. */
export function checkBytes(name, data) {
  const found = new Set()
  for (const encoding of ['latin1', 'utf16le']) {
    for (const start of encoding === 'utf16le' ? [0, 1] : [0]) {
      const text = data.toString(encoding, start)
      for (const [pattern, why] of FORBIDDEN) {
        for (const m of text.matchAll(new RegExp(pattern.source, `g${pattern.flags}`))) {
          const around = text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40)
          if (forbidden(around).includes(why)) found.add(`${why} in ${name}: ${JSON.stringify(around.replace(/[^\x20-\x7e]+/g, ' '))}`)
        }
      }
    }
  }
  return [...found]
}

/** aapt2's print of the manifest as a flat list; every element knows the ones around it. */
export function parseManifest(text) {
  const elements = [], open = []
  for (const line of text.split(/\r?\n/)) {
    const depth = line.search(/\S/)
    const tag = /^\s*E: ([\w.-]+)/.exec(line)?.[1]
    if (tag) {
      while (open.length && open.at(-1).depth >= depth) open.pop()
      const element = { tag, attrs: {}, inside: open.map(e => e.tag), depth }
      elements.push(element)
      open.push(element)
      continue
    }
    const attr = /^\s*A: (?:[^=(]*[:/])?([\w-]+)(?:\(0x[0-9a-f]+\))?=(?:"((?:[^"\\]|\\.)*)"|([^\s"]\S*))/.exec(line)
    if (attr && open.length) open.at(-1).attrs[attr[1]] = attr[2] ?? attr[3]
  }
  return elements
}

export function checkManifest(elements, { id, code, version }) {
  const problems = []
  const want = (ok, text) => { if (!ok) problems.push(text) }
  const root = elements.find(e => e.tag === 'manifest')?.attrs ?? {}
  want(root.package === id, `package ${root.package} instead of ${id}`)
  want(root.versionName === version, `version ${root.versionName} instead of ${version}`)
  want(Number(root.versionCode) === code, `version number ${root.versionCode} instead of ${code}`)
  const app = elements.find(e => e.tag === 'application')?.attrs ?? {}
  want(app.debuggable !== 'true', 'the app can be debugged')
  want(app.testOnly !== 'true', 'the app is marked as a test build Android refuses to install')
  const meta = Object.fromEntries(elements.filter(e => e.tag === 'meta-data').map(e => [e.attrs.name, e.attrs.value]))
  want(meta['expo.modules.updates.ENABLED'] === 'false', `updates from the net are not off: ${meta['expo.modules.updates.ENABLED']}`)
  want(!meta['expo.modules.updates.EXPO_UPDATE_URL'], `an update server is set: ${meta['expo.modules.updates.EXPO_UPDATE_URL']}`)
  for (const { attrs } of elements.filter(e => e.tag === 'data' && e.inside.includes('intent-filter') && !e.inside.includes('queries'))) {
    // Ours, and the package's own name, which sign-in windows return to.
    if (attrs.scheme && !['voidcode', id].includes(attrs.scheme) && !/^clerk/.test(attrs.scheme)) problems.push(`answers links it has no claim on: ${attrs.scheme}://`)
    if (/t3\.codes|t3tools/.test(attrs.host ?? '')) problems.push(`answers T3 Code's web address: ${attrs.host}`)
  }
  want(elements.some(e => e.tag === 'data' && e.inside.includes('intent-filter') && e.attrs.scheme === 'voidcode'), 'does not answer voidcode:// links')
  // Two apps with the same one cannot be installed beside each other.
  for (const { tag, attrs } of elements) {
    if (tag === 'provider') for (const a of (attrs.authorities ?? '').split(';')) want(a.startsWith(`${id}.`), `provider ${a} is not named after ${id}`)
    if (tag === 'permission') want(attrs.name?.startsWith(`${id}.`), `permission ${attrs.name} is not named after ${id}`)
  }
  return problems
}

export function checkConfig(config, { build, version }) {
  const problems = []
  const want = (ok, text) => { if (!ok) problems.push(text) }
  want(config.name === PHONE_APPS[build].name, `configured name ${config.name}`)
  want(config.version === version, `configured version ${config.version} instead of ${version}`)
  want(config.extra?.voidBuild === build, `built as ${config.extra?.voidBuild}, not ${build}`)
  want(config.updates?.enabled === false && !config.updates?.url, 'updates from the net are configured')
  // T3 Code's app sends the timing of its connections to T3 with this key. Without it ours cannot.
  want(typeof config.extra?.observability?.tracesToken !== 'string', 'the key for connection reports to T3 is inside')
  // Without any name here the app stays white (void/phone-source.mjs).
  want(!config.owner && config.extra?.eas?.projectId === 'void-code', 'an Expo project other than our own word for none is configured')
  want(config.extra?.pushRelay === false, 'registers at T3 Code\'s push relay')
  want(/\.invalid(?:\/|$)/.test(config.extra?.eas?.observe?.endpointUrl ?? ''), `crash reports go to ${config.extra?.eas?.observe?.endpointUrl}`)
  return problems
}

export function checkApk(buf, { build, version }) {
  const problems = []
  let strings = []
  const entries = readZip(buf)
  const bundle = entries.find(e => e.name === 'assets/index.android.bundle')
  const config = entries.find(e => e.name === 'assets/app.config')
  if (!bundle) problems.push('the app\'s code is missing (assets/index.android.bundle)')
  else {
    strings = hermesStrings(bundle.read())
    problems.push(...checkStrings(strings))
  }
  if (!config) problems.push('assets/app.config is missing')
  else problems.push(...checkConfig(JSON.parse(config.read().toString('utf8')), { build, version }))
  for (const e of entries) if (e !== bundle && !e.name.endsWith('/')) problems.push(...forbidden(e.name).map(why => `${why} as a file name: ${e.name}`), ...checkBytes(e.name, e.read()))
  return { problems, strings, files: entries.length }
}

function buildTools(given) {
  if (given) return given
  const all = path.join(process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? '', 'build-tools')
  const newest = fs.readdirSync(all).filter(v => /^\d+\.\d+\.\d+$/.test(v)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)
  if (!newest) throw new Error(`No Android build tools in ${all}`)
  return path.join(all, newest)
}

function main() {
  const args = process.argv.slice(2)
  const option = name => { const i = args.indexOf(`--${name}`); return i < 0 ? undefined : args[i + 1] }
  const apk = args[0], build = option('build'), version = option('version')
  if (!apk || !PHONE_APPS[build] || !version) throw new Error('check-phone-apk.mjs <apk> --build test|release --version X.Y.Z-void.N [--cert <sha256>] [--sdk <build-tools>] [--list]')
  const { name, id } = PHONE_APPS[build]
  const tools = buildTools(option('sdk'))
  const run = (tool, ...rest) => execFileSync(path.join(tools, tool), rest, { encoding: 'utf8', maxBuffer: 1 << 28 })

  const { problems, strings, files } = checkApk(fs.readFileSync(apk), { build, version })
  const labels = [...new Set([...run('aapt2', 'dump', 'badging', apk).matchAll(/^application(?:-label(?:-[\w-]+)?:|: label=)'([^']*)'/gm)].map(m => m[1]))]
  if (labels.length !== 1 || labels[0] !== name) problems.push(`called ${labels.join(', ')} instead of ${name}`)
  problems.push(...checkManifest(parseManifest(run('aapt2', 'dump', 'xmltree', '--file', 'AndroidManifest.xml', apk)), { id, version, code: versionCode(version) }))
  const certs = [...run('apksigner', 'verify', '--print-certs', apk).matchAll(/certificate SHA-256 digest: ([0-9a-f]{64})/g)].map(m => m[1])
  const cert = option('cert')?.replaceAll(':', '').toLowerCase()
  if (new Set(certs).size !== 1) problems.push(`signed with ${certs.length} keys`)
  else if (cert && certs[0] !== cert) problems.push(`signed with ${certs[0]} instead of ${cert}`)

  if (args.includes('--list')) for (const s of new Set(strings)) if (/\bT3\b|t3code|t3tools|t3\.codes|expo\.dev|exp\.host/.test(s) && s.length < 400) console.log(`  names T3: ${JSON.stringify(s)}`)
  for (const p of problems) console.error(`WRONG: ${p}`)
  if (problems.length) { console.error(`${apk}: ${problems.length} problems`); process.exit(1) }
  console.log(`${path.basename(apk)}: ${name} ${version} (${id}), ${files} files and ${strings.length} strings checked, signed with ${certs[0]}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
