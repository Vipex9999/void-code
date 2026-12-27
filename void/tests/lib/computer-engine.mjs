// Computer Use's service with a stand-in engine in this process, for the tests. The real engine is never started.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createService } from '../../features/computer-use/service.mjs'

export const EDITOR = { hwnd: 1, exe: 'editor.exe', description: 'Editor', class: 'EditorWnd', path: 'C:/Apps/editor.exe', title: 'Notes', x: 100, y: 50, w: 400, h: 200 }
export const MUSIC = { hwnd: 3, exe: 'music.exe', description: 'Music', class: 'MusicWnd', path: 'C:/Apps/music.exe', title: 'Song', x: 0, y: 0, w: 300, h: 300 }
export const GRANT = [{ found: true, name: 'Editor', exes: ['editor.exe'], tier: 'full' }]

/**
 * A service with a stand-in engine. `ready` is the engine's first line, `answers` what it says to a command: an object,
 * or a function of the request (it may take its time, and throw for a refusal). `calls` is what it was asked.
 */
export function setup({ ready = {}, answers = {}, options = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-engine-'))
  const exe = path.join(dir, 'engine')
  fs.writeFileSync(exe, '')
  const calls = []
  const pointer = { x: 5, y: 5 }
  const usual = {
    windows: { windows: [EDITOR, MUSIC] },
    foreground: { window: EDITOR },
    at: { window: EDITOR },
    screens: { screens: [{ index: 0, x: 0, y: 0, w: 1000, h: 800 }] },
    capture: r => ({ data: 'cGljdHVyZQ==', x: 0, y: 0, screenWidth: 1000, screenHeight: 800, width: r.width, height: r.height }),
    zoom: r => ({ data: 'em9vbQ==', width: r.width, height: r.height }),
    hide: r => ({ hidden: r.hwnds }),
    cursor: () => ({ ...pointer }),
    // The real one always says whether it knows the spot.
    patch: { known: true, same: true },
    move: {},
    click: {},
    ...answers,
  }
  let say = () => {}
  let quit = () => {}
  const spawnEngine = () => {
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, kill() {} })
    say = message => proc.stdout.write(`${JSON.stringify(message)}\n`)
    // One request after the other, like the real engine.
    let turn = Promise.resolve()
    readline.createInterface({ input: proc.stdin }).on('line', line => {
      const { id, ...r } = JSON.parse(line)
      turn = turn.then(async () => {
        calls.push(r)
        try {
          if (r.cmd === 'move' || r.cmd === 'click') Object.assign(pointer, { x: r.x, y: r.y })
          const answer = usual[r.cmd]
          say({ id, ok: true, ...(typeof answer === 'function' ? await answer(r) : answer) })
        } catch (error) {
          say({ id, ok: false, error: error.message })
        }
      })
    })
    quit = () => {
      proc.exitCode = 0
      proc.emit('exit')
    }
    proc.stdin.on('end', quit)
    say({ ready: true, pid: 1, ...ready })
    return proc
  }
  const svc = createService({ engineExe: () => exe, spawnEngine, enabled: () => true, dataDir: path.join(dir, 'data'), t3Db: null, ...options })
  svc.grant('t', GRANT, { clipboardRead: true, clipboardWrite: true })
  return {
    svc,
    calls,
    /** What the engine says to a command, to be changed in the middle of a test. */
    answers: usual,
    /** Where the pointer is; the user moves it too. */
    pointer,
    say: message => say(message),
    /** The engine's program ends by itself; the next request starts a new one. */
    quit: () => quit(),
    metrics: path.join(dir, 'data', 'metrics.jsonl'),
    commands: () => calls.map(c => c.cmd),
    run: (name, args = {}, thread = 't') => svc.runTool(thread, name, args),
    async close() {
      await svc.release('test')
      await svc.metricsWritten()
      svc.stopEngine()
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

export const words = result => result.content.filter(c => c.type === 'text').map(c => c.text).join('\n')

/**
 * What the screen shows and what the engine keeps of it for the model, like engine/Pictures.cs: 100 × 80 fields of 10
 * pixels, each a number. `answers` go to setup(); a picture is the JSON of its fields, so a test can read what the model
 * got. paint(x, y, w, h, value) takes pixels in whole fields.
 */
export function paintedScreen() {
  const [columns, rows, size] = [100, 80, 10]
  const screen = new Uint32Array(columns * rows)
  let seen = null
  let held = null // { number, fields }
  let fresh = null // { number, fields, before }
  const take = number => {
    if (number && held?.number === number) [seen, held] = [held.fields, null]
  }
  const each = ([x, y, w, h], visit) => {
    for (let row = Math.floor(y / size); row < Math.ceil((y + h) / size); row++) for (let column = Math.floor(x / size); column < Math.ceil((x + w) / size); column++) visit(row * columns + column)
  }
  const read = (fields, area) => {
    const values = []
    each(area, i => values.push(fields[i]))
    return Buffer.from(JSON.stringify(values)).toString('base64')
  }
  const all = [0, 0, columns * size, rows * size]
  const frame = r => ({ x: 0, y: 0, screenWidth: all[2], screenHeight: all[3], width: r.width, height: r.height })
  return {
    all,
    size,
    at: (x, y) => screen[Math.floor(y / size) * columns + Math.floor(x / size)],
    paint: (x, y, w, h, value) => each([x, y, w, h], i => void (screen[i] = value)),
    answers: {
      capture(r) {
        if (r.test) return { data: read(screen, all), ...frame(r) }
        take(r.seen)
        const fields = screen.slice()
        const before = r.after ? (held?.number === r.after ? held.fields : null) : seen
        if (r.hold && r.changes && before) {
          let changed = []
          each(all, i => fields[i] !== before[i] && changed.push([(i % columns) * size, Math.floor(i / columns) * size, size, size]))
          // A few areas, as the contract says; they may be larger than what changed.
          if (changed.length > 12) {
            const [x0, y0] = [0, 1].map(n => Math.min(...changed.map(c => c[n])))
            const [x1, y1] = [0, 1].map(n => Math.max(...changed.map(c => c[n])) + size)
            changed = [[x0, y0, x1 - x0, y1 - y0]]
          }
          fresh = changed.length ? { number: r.hold, fields, before } : null
          return { changed, ...frame(r) }
        }
        fresh = null
        if (r.hold) held = { number: r.hold, fields }
        else [seen, held] = [fields, null]
        return { data: read(fields, all), ...frame(r) }
      },
      give(r) {
        if (fresh?.number !== r.hold) throw new Error(`no picture ${r.hold}`)
        const known = r.parts ? fresh.before.slice() : fresh.fields
        for (const part of r.parts ?? []) {
          // What is only partly on it is not known.
          const [x, y, w, h] = part
          const inside = [Math.ceil(x / size) * size, Math.ceil(y / size) * size]
          each([...inside, Math.floor((x + w) / size) * size - inside[0], Math.floor((y + h) / size) * size - inside[1]], i => void (known[i] = fresh.fields[i]))
        }
        const pictures = (r.parts ?? [all]).map(part => read(fresh.fields, part))
        held = { number: r.hold, fields: known }
        fresh = null
        return { pictures }
      },
      patch(r) {
        take(r.seen)
        const i = Math.floor(r.y / size) * columns + Math.floor(r.x / size)
        return seen ? { known: true, same: seen[i] === screen[i] } : { known: false }
      },
    },
  }
}
