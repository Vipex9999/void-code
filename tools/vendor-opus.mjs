// Copies opusscript (libopus 1.4 as WebAssembly) into void/features/telegram/vendor/opus for Telegram voice messages:
// it decodes the Ogg/Opus voice notes the phone sends and encodes the spoken answers. The overlay has no npm
// dependencies, so the files it needs are kept in the repository, unmodified.
//   node tools/vendor-opus.mjs
// The npm tarball is checked against its pinned integrity; a mismatch stops before anything is written.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEST = path.join(ROOT, 'void/features/telegram/vendor/opus')

const VERSION = '0.1.1'
const TARBALL = `https://registry.npmjs.org/opusscript/-/opusscript-${VERSION}.tgz`
const INTEGRITY = 'sha512-mL0fZZOUnXdZ78woRXp18lApwpp0lF5tozJOD1Wut0dgrA9WuQTgSels/CSmFleaAZrJi/nci5KOVtbuxeWoQA=='
// lib/opus.mjs loads build/opusscript_native_wasm.js (which reads the .wasm next to it) with its own wrapper; index.js
// is left out, because its views of the WebAssembly memory reach past what it allocates. package.json (no "type") keeps
// the .js files CommonJS. The asm.js build (nasm) is left out: the WebAssembly one runs everywhere Void Code does.
const KEEP = ['package.json', 'LICENSE', 'build/opusscript_native_wasm.js', 'build/opusscript_native_wasm.wasm', 'build/COPYING.libopus']

async function fetchBytes(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

/** The files of a (gunzipped) tar archive: name -> bytes. Only plain files; enough for an npm tarball. */
function untar(buf) {
  const files = new Map()
  for (let at = 0; at + 512 <= buf.length;) {
    const header = buf.subarray(at, at + 512)
    if (header.every(b => b === 0)) break
    const field = (from, len) => header.subarray(from, from + len).toString('utf8').replace(/\0.*$/s, '')
    const name = (field(345, 155) ? `${field(345, 155)}/` : '') + field(0, 100)
    const size = parseInt(field(124, 12).trim() || '0', 8)
    const type = field(156, 1)
    if (type === '0' || type === '') files.set(name, buf.subarray(at + 512, at + 512 + size))
    at += 512 + Math.ceil(size / 512) * 512
  }
  return files
}

const tgz = await fetchBytes(TARBALL)
const got = `sha512-${crypto.createHash('sha512').update(tgz).digest('base64')}`
if (got !== INTEGRITY) throw new Error(`opusscript ${VERSION}: integrity mismatch (${got})`)
const files = untar(zlib.gunzipSync(tgz))

fs.rmSync(DEST, { recursive: true, force: true })
fs.mkdirSync(path.join(DEST, 'build'), { recursive: true })
const hashes = {}
for (const name of KEEP) {
  const data = files.get(`package/${name}`)
  if (!data) throw new Error(`opusscript ${VERSION}: ${name} is missing in the tarball`)
  fs.writeFileSync(path.join(DEST, name), data)
  hashes[name] = crypto.createHash('sha256').update(data).digest('hex')
}
fs.writeFileSync(path.join(DEST, 'VENDOR.json'), `${JSON.stringify({
  name: 'opusscript',
  version: VERSION,
  license: 'MIT (opusscript), BSD-3-Clause (libopus)',
  source: 'https://github.com/abalabahaha/opusscript',
  tarball: TARBALL,
  integrity: INTEGRITY,
  sha256: hashes,
}, null, 2)}\n`)
fs.writeFileSync(path.join(DEST, 'README.md'), [
  '# opusscript (libopus as WebAssembly)',
  '',
  `Unmodified copy of \`opusscript\` ${VERSION}, the libopus 1.4 bindings ported with Emscripten. Telegram uses it`,
  'to decode incoming voice messages for speech recognition and to encode spoken answers as voice messages.',
  'opusscript is under the MIT License (LICENSE); libopus is under the BSD 3-Clause License (build/COPYING.libopus).',
  '',
  'Source code: https://github.com/abalabahaha/opusscript and https://opus-codec.org.',
  '',
  'Copied with `node tools/vendor-opus.mjs`; VENDOR.json pins the tarball and the hashes of the files.',
  '',
].join('\n'))
console.log(`opusscript ${VERSION} -> ${path.relative(ROOT, DEST)} (${KEEP.join(', ')})`)
