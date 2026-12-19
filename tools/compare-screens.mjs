// Picture comparison of every build (Z2): the smoke test photographs the main views in three widths; this compares
// each picture with the same one of the comparison base and writes a difference picture and a table. Information only:
// it never fails a build. No packages: PNG is read and written with node:zlib.
//
//   node tools/compare-screens.mjs compare <base dir> <current dir> <diff dir> [--summary <file>] [--title <text>]
//   node tools/compare-screens.mjs baseline --lang de [--exclude <run id>]   prints the run id of the comparison base
//
// The base: the pictures of the last run that published a release; if there is none with pictures (first time, or the
// artifacts expired after 90 days), those of the last successful run with pictures.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// ---- PNG

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** Reads an 8-bit PNG (grey, grey+alpha, RGB, RGBA, palette) into RGBA pixels. */
export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG')
  let pos = 8, width = 0, height = 0, depth = 0, colorType = 0, interlace = 0, palette = null, alpha = null
  const idat = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('latin1', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4)
      depth = data[8]; colorType = data[9]; interlace = data[12]
    } else if (type === 'PLTE') palette = data
    else if (type === 'tRNS') alpha = data
    else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    pos += 12 + len
  }
  if (depth !== 8) throw new Error(`only 8-bit PNGs, this one has ${depth} bits`)
  if (interlace) throw new Error('interlaced PNGs are not supported')
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType]
  if (!channels) throw new Error(`unknown PNG colour type ${colorType}`)
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const out = Buffer.alloc(width * height * 4)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)))
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? line[x - channels] : 0
      const b = prev[x]
      const c = x >= channels ? prev[x - channels] : 0
      let v = line[x]
      if (filter === 1) v += a
      else if (filter === 2) v += b
      else if (filter === 3) v += (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      } else if (filter !== 0) throw new Error(`unknown PNG filter ${filter}`)
      line[x] = v & 0xff
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, i = x * channels
      if (colorType === 0) { out[o] = out[o + 1] = out[o + 2] = line[i]; out[o + 3] = 255 }
      else if (colorType === 4) { out[o] = out[o + 1] = out[o + 2] = line[i]; out[o + 3] = line[i + 1] }
      else if (colorType === 2) { out[o] = line[i]; out[o + 1] = line[i + 1]; out[o + 2] = line[i + 2]; out[o + 3] = 255 }
      else if (colorType === 6) line.copy(out, o, i, i + 4)
      else {
        const p = line[i] * 3
        out[o] = palette[p]; out[o + 1] = palette[p + 1]; out[o + 2] = palette[p + 2]
        out[o + 3] = alpha && line[i] < alpha.length ? alpha[line[i]] : 255
      }
    }
    prev = line
  }
  return { width, height, data: out }
}

function chunk(type, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crc])
}

/** Writes RGBA pixels as a PNG. */
export function encodePng({ width, height, data }) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) data.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))])
}

// ---- Comparison

// Antialiasing and font hinting move single channel values a little; a pixel counts as changed above this.
export const THRESHOLD = 24

/**
 * Compares two pictures. Returns the share of changed pixels in percent and a difference picture: the current one
 * faded, changed pixels in red. Pictures of another size count as 100 % changed.
 */
export function comparePictures(a, b, threshold = THRESHOLD) {
  if (a.width !== b.width || a.height !== b.height) {
    return { percent: 100, changed: b.width * b.height, sizeChanged: true, diff: null }
  }
  const diff = Buffer.alloc(b.data.length)
  let changed = 0
  for (let i = 0; i < b.data.length; i += 4) {
    const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]), Math.abs(a.data[i + 3] - b.data[i + 3]))
    if (d > threshold) {
      changed++
      diff[i] = 230; diff[i + 1] = 40; diff[i + 2] = 40; diff[i + 3] = 255
    } else {
      const grey = Math.round((b.data[i] * 0.3 + b.data[i + 1] * 0.59 + b.data[i + 2] * 0.11) * 0.35 + 255 * 0.65)
      diff[i] = diff[i + 1] = diff[i + 2] = grey; diff[i + 3] = 255
    }
  }
  const total = b.width * b.height
  return { percent: total ? (changed / total) * 100 : 0, changed, sizeChanged: false, diff: { width: b.width, height: b.height, data: diff } }
}

const pngs = dir => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.png')).sort() : [])

export function formatPercent(p) {
  if (p === 0) return '0 %'
  if (p < 0.01) return '< 0,01 %'
  return `${p.toFixed(2).replace('.', ',')} %`
}

/** Compares every picture of <current> with the one of the same name in <base>; writes difference pictures. */
export function compareDirs(baseDir, currentDir, diffDir) {
  fs.mkdirSync(diffDir, { recursive: true })
  const base = new Set(pngs(baseDir))
  const rows = []
  for (const name of pngs(currentDir)) {
    if (!base.has(name)) { rows.push({ name, state: 'new' }); continue }
    try {
      const r = comparePictures(decodePng(fs.readFileSync(path.join(baseDir, name))), decodePng(fs.readFileSync(path.join(currentDir, name))))
      if (r.diff && r.changed) fs.writeFileSync(path.join(diffDir, name), encodePng(r.diff))
      rows.push({ name, state: r.sizeChanged ? 'size' : 'compared', percent: r.percent })
    } catch (e) {
      rows.push({ name, state: 'error', error: e.message })
    }
  }
  const current = new Set(pngs(currentDir))
  for (const name of base) if (!current.has(name)) rows.push({ name, state: 'gone' })
  return rows
}

export function summaryTable(rows, { title = 'Bildvergleich', baseNote = '' } = {}) {
  const lines = [`### ${title}`, '']
  if (baseNote) lines.push(baseNote, '')
  if (!rows.length) return [...lines, 'Keine Bilder.', ''].join('\n')
  lines.push('| Bild | Abweichung |', '| --- | --- |')
  for (const r of rows) {
    const value = r.state === 'compared' ? formatPercent(r.percent)
      : r.state === 'size' ? '100 % (andere Größe)'
        : r.state === 'new' ? 'neu, kein Vergleich'
          : r.state === 'gone' ? 'fehlt jetzt'
            : `Fehler: ${r.error}`
    lines.push(`| ${r.name} | ${value} |`)
  }
  return [...lines, ''].join('\n')
}

// ---- The comparison base on GitHub

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8' })
}

/**
 * The run whose pictures are the base: the newest one that published (its "Publish" job succeeded) with a live
 * artifact screens-<lang>; else the newest successful run with one. `api` stands in for `gh api` in the tests.
 */
export function findBaseline({ lang, exclude = '', api = args => JSON.parse(gh(['api', ...args])) }) {
  const repo = process.env.GITHUB_REPOSITORY || 'Vipex9999/void-code'
  const runs = api([`repos/${repo}/actions/workflows/release.yml/runs?status=success&per_page=50`]).workflow_runs ?? []
  const withPictures = []
  for (const run of runs) {
    if (String(run.id) === String(exclude)) continue
    const artifacts = api([`repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`]).artifacts ?? []
    if (!artifacts.some(a => a.name === `screens-${lang}` && !a.expired)) continue
    withPictures.push(run)
    const jobs = api([`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`]).jobs ?? []
    if (jobs.some(j => j.name === 'Publish' && j.conclusion === 'success')) return { id: String(run.id), published: true }
  }
  return withPictures.length ? { id: String(withPictures[0].id), published: false } : null
}

function argsOf(argv) {
  const opts = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { opts[argv[i].slice(2)] = argv[i + 1]; i++ } else opts._.push(argv[i])
  }
  return opts
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const opts = argsOf(process.argv.slice(2))
  const [command, ...rest] = opts._
  // Information only: whatever happens here, the build goes on.
  try {
    if (command === 'compare') {
      const [baseDir, currentDir, diffDir] = rest
      const hasBase = pngs(baseDir).length > 0
      const rows = hasBase ? compareDirs(baseDir, currentDir, diffDir) : pngs(currentDir).map(name => ({ name, state: 'new' }))
      const table = summaryTable(rows, { title: opts.title ?? 'Bildvergleich', baseNote: hasBase ? (opts.base ?? '') : 'Kein Vergleich: Es gibt noch keine Vergleichsbasis (erstes Mal, oder die Bilder sind nach 90 Tagen abgelaufen).' })
      if (opts.summary) fs.appendFileSync(opts.summary, table + '\n')
      console.log(table)
    } else if (command === 'baseline') {
      const found = findBaseline({ lang: opts.lang ?? 'de', exclude: opts.exclude ?? '' })
      console.log(found ? `${found.id} ${found.published ? 'published' : 'successful'}` : '')
    } else {
      console.error('usage: compare-screens.mjs compare <base> <current> <diff> | baseline --lang de')
      process.exitCode = 2
    }
  } catch (e) {
    console.log(`::warning::Bildvergleich übersprungen: ${e.message}`)
  }
}
