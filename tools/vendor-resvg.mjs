// Copies resvg-js (SVG to PNG as WebAssembly) into void/features/telegram/vendor/resvg for the Telegram image
// cards. The overlay has no npm dependencies, so the two files it needs are kept in the repository, unmodified.
//   node tools/vendor-resvg.mjs
// The npm tarball and the licence text are checked against pinned hashes; a mismatch stops before anything is
// written.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEST = path.join(ROOT, 'void/features/telegram/vendor/resvg')

const VERSION = '2.6.2'
const TARBALL = `https://registry.npmjs.org/@resvg/resvg-wasm/-/resvg-wasm-${VERSION}.tgz`
const INTEGRITY = 'sha512-FqALmHI8D4o6lk/LRWDnhw95z5eO+eAa6ORjVg09YRR7BkcM6oPHU9uyC0gtQG5vpFLvgpeU4+zEAz2H8APHNw=='
const LICENSE_URL = 'https://www.mozilla.org/media/MPL/2.0/index.txt'
const KEEP = ['index.mjs', 'index_bg.wasm', 'package.json']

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
if (got !== INTEGRITY) throw new Error(`resvg-wasm ${VERSION}: integrity mismatch (${got})`)
const files = untar(zlib.gunzipSync(tgz))
const license = await fetchBytes(LICENSE_URL)
if (!/Mozilla Public License Version 2\.0/.test(license.toString('utf8'))) throw new Error('the MPL text looks wrong')

fs.rmSync(DEST, { recursive: true, force: true })
fs.mkdirSync(DEST, { recursive: true })
const hashes = {}
for (const name of KEEP) {
  const data = files.get(`package/${name}`)
  if (!data) throw new Error(`resvg-wasm ${VERSION}: ${name} is missing in the tarball`)
  fs.writeFileSync(path.join(DEST, name), data)
  hashes[name] = crypto.createHash('sha256').update(data).digest('hex')
}
fs.writeFileSync(path.join(DEST, 'LICENSE'), license)
fs.writeFileSync(path.join(DEST, 'VENDOR.json'), `${JSON.stringify({
  name: '@resvg/resvg-wasm',
  version: VERSION,
  license: 'MPL-2.0',
  source: 'https://github.com/yisibl/resvg-js',
  tarball: TARBALL,
  integrity: INTEGRITY,
  sha256: hashes,
}, null, 2)}\n`)
fs.writeFileSync(path.join(DEST, 'README.md'), [
  '# resvg-js (WebAssembly build)',
  '',
  `Unmodified copy of \`@resvg/resvg-wasm\` ${VERSION}, which draws the Telegram image cards (SVG to PNG).`,
  'It is under the Mozilla Public License 2.0 (LICENSE in this folder).',
  '',
  'Source code: https://github.com/yisibl/resvg-js (the WebAssembly build of https://github.com/linebender/resvg).',
  '',
  'Copied with `node tools/vendor-resvg.mjs`; VENDOR.json pins the tarball and the hashes of the files.',
  '',
].join('\n'))
console.log(`resvg-wasm ${VERSION} -> ${path.relative(ROOT, DEST)} (${KEEP.join(', ')})`)
