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
