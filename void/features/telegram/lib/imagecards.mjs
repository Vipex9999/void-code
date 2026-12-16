// Draws image cards (lib/cardimage.mjs) to PNG with resvg (WebAssembly, vendor/resvg, MPL-2.0) in a worker thread,
// so a picture never blocks the server. The worker starts on the first picture and ends after a minute without one;
// it holds about 30 MB while it lives. Every failure (no fonts, a broken file, a slow picture) gives null, and the
// card then goes out as text.
//
// The app ships this folder inside server.asar, where a worker cannot be started from a file path. So this side reads
// resvg's code, its .wasm and the fonts (fs reads asar), and the worker gets them as data.

import { Worker } from 'node:worker_threads'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cardSvg, fontMetrics, fontSet, IMAGE_SCALE } from './cardimage.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const RESVG_DIR = join(HERE, '..', 'vendor', 'resvg')

/** The faces looked for, by weight; the first family with a regular face wins. */
export function fontCandidates(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const dir = join(env.WINDIR || env.SystemRoot || 'C:\\Windows', 'Fonts')
    return [{ family: 'Segoe UI', files: { 400: join(dir, 'segoeui.ttf'), 600: join(dir, 'seguisb.ttf'), 700: join(dir, 'segoeuib.ttf') } }]
  }
  return [
    { family: 'DejaVu Sans', files: { 400: '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 700: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' } },
    { family: 'Noto Sans', files: { 400: '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf', 600: '/usr/share/fonts/truetype/noto/NotoSans-SemiBold.ttf', 700: '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf' } },
  ]
}

// The worker's code must run as CommonJS and as a module alike: a worker inherits the process's flags, and with
// --input-type=module (or a host that starts Node that way) eval code is a module without require.
const WORKER = `
const { parentPort, workerData } = globalThis.process?.getBuiltinModule?.('node:worker_threads') ?? require('node:worker_threads')
let ready = null
async function boot() {
  const glue = await import('data:text/javascript;base64,' + workerData.glue)
  await glue.initWasm(workerData.wasm)
  return glue
}
parentPort.on('message', async ({ id, svg, width }) => {
  let r = null
  let img = null
  try {
    ready ??= boot()
    const { Resvg } = await ready
    r = new Resvg(svg, {
      fitTo: { mode: 'width', value: width },
      font: { fontBuffers: workerData.fonts, defaultFontFamily: workerData.family, loadSystemFonts: false },
    })
    img = r.render()
    const png = img.asPng()
    parentPort.postMessage({ id, png }, [png.buffer])
  } catch (err) {
    parentPort.postMessage({ id, error: String(err && err.message || err) })
  } finally {
    try { img && img.free() } catch {}
    try { r && r.free() } catch {}
  }
})
`

/**
 * @param {object} [o]
 * @param {Function|object} [o.log]
 * @param {number} [o.idleMs]      the worker ends after this long without a picture
 * @param {number} [o.timeoutMs]   a picture that takes longer is given up (and the worker ended)
 * @param {ReturnType<typeof fontCandidates>} [o.fonts]
 * @param {string} [o.resvgDir]
 * @returns {{ render(spec: object): Promise<Uint8Array|null>, svg(spec: object): { svg: string, width: number, height: number }|null,
 *   available(): boolean, stop(): Promise<void> }}
 */
export function createImageRenderer(o = {}) {
  const idleMs = o.idleMs ?? 60_000
  const timeoutMs = o.timeoutMs ?? 10_000
  const resvgDir = o.resvgDir ?? RESVG_DIR
  const warn = msg => {
    try {
      if (typeof o.log === 'function') o.log('warn', msg)
      else o.log?.warn?.(msg)
    } catch {}
  }
  /** @type {{ family: string, files: Record<number, string>, set: ReturnType<typeof fontSet> }|null|undefined} */
  let font
  let worker = null
  let idle = null
  let seq = 0
  const pending = new Map()

  function loadFont() {
    if (font !== undefined) return font
    font = null
    for (const c of o.fonts ?? fontCandidates()) {
      const files = Object.fromEntries(Object.entries(c.files).filter(([, p]) => p && existsSync(p)))
      if (!files[400]) continue
      const faces = {}
      for (const [w, p] of Object.entries(files)) {
        try {
          faces[w] = fontMetrics(readFileSync(p))
        } catch {}
      }
      if (!faces[400]) continue
      font = { family: c.family, files, set: fontSet(c.family, faces) }
      break
    }
    if (!font) warn('image cards: no usable font found, cards stay text')
    return font
  }

  function available() {
    return !!loadFont() && existsSync(join(resvgDir, 'index.mjs')) && existsSync(join(resvgDir, 'index_bg.wasm'))
  }

  function settle(id, value) {
    const p = pending.get(id)
    if (!p) return
    pending.delete(id)
    clearTimeout(p.timer)
    p.resolve(value)
  }

  function end(reason) {
    const w = worker
    worker = null
    clearTimeout(idle)
    idle = null
    for (const id of [...pending.keys()]) settle(id, null)
    if (w) {
      if (reason) warn(`image cards: ${reason}`)
      return w.terminate().then(() => {}, () => {})
    }
    return Promise.resolve()
  }

  function spawn() {
    const f = loadFont()
    const glue = readFileSync(join(resvgDir, 'index.mjs'))
    const wasm = readFileSync(join(resvgDir, 'index_bg.wasm'))
    const fonts = Object.values(f.files).map(p => new Uint8Array(readFileSync(p)))
    const w = new Worker(WORKER, {
      eval: true,
      workerData: { glue: glue.toString('base64'), wasm: new Uint8Array(wasm), fonts, family: f.family },
      resourceLimits: { maxOldGenerationSizeMb: 64 },
      stdout: true,
      stderr: true,
    })
    w.unref()
    w.on('message', m => {
      if (m?.error) warn(`image card failed (${m.error})`)
      settle(m?.id, m?.png ? (m.png instanceof Uint8Array ? m.png : new Uint8Array(m.png)) : null)
    })
    w.on('error', err => {
      if (worker === w) end(`worker failed (${err?.message ?? err})`)
    })
    w.on('exit', () => {
      if (worker === w) {
        worker = null
        for (const id of [...pending.keys()]) settle(id, null)
      }
    })
    return w
  }

  function svg(spec) {
    const f = loadFont()
    return f ? cardSvg(spec, f.set) : null
  }

  async function render(spec) {
    if (!available()) return null
    const doc = svg(spec)
    if (!doc) return null
    clearTimeout(idle)
    idle = null
    try {
      worker ??= spawn()
    } catch (err) {
      warn(`image cards: worker could not start (${err?.message ?? err})`)
      return null
    }
    const id = ++seq
    const result = new Promise(resolve => {
      const timer = setTimeout(() => {
        settle(id, null)
        end('a picture took too long')
      }, timeoutMs)
      timer.unref?.()
      pending.set(id, { resolve, timer })
    })
    worker.postMessage({ id, svg: doc.svg, width: doc.width * IMAGE_SCALE })
    const png = await result
    if (worker && !pending.size) {
      idle = setTimeout(() => end(), idleMs)
      idle.unref?.()
    }
    return png
  }

  return { render, svg, available, stop: () => end() }
}
