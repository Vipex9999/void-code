// The desktop side of the tests on a real Windows (windows-desk.ps1): windows, notification area, native menus,
// clipboard, and the programs that start meanwhile. Reading windows and programs changes nothing; clicking, closing and
// the clipboard belong to a throwaway machine only, so those refuse to run anywhere but on GitHub Actions.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { isThrowaway } from './throwaway.mjs'

const SCRIPT = path.join(import.meta.dirname, 'windows-desk.ps1')
const ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT]
// Windows' own, by its full path: "powershell.exe" could be anybody's on PATH.
const POWERSHELL = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const environment = args => ({ ...process.env, VOID_DESK: JSON.stringify(args) })

function run(command, args = {}, ms = 60_000) {
  const r = spawnSync(POWERSHELL, [...ARGS, command], { encoding: 'utf8', env: environment(args), timeout: ms, windowsHide: true })
  if (r.status !== 0) throw new Error(`${command}: ${(r.stderr || String(r.error ?? `ended with ${r.status}`)).trim().slice(0, 400)}`)
  return JSON.parse(r.stdout.trim().split(/\r?\n/).pop())
}
/** For what the user of this computer would notice. */
function act(command, args, ms) {
  if (!isThrowaway()) throw new Error(`${command}: only on a throwaway machine of GitHub Actions`)
  return run(command, args, ms)
}

export const windowsOf = pid => [run('windows', { pid })].flat()
export const closeWindow = handle => act('close', { handle })
export const bringToFront = (pid, handle) => act('front', { pid, handle })
/** The right button of the real mouse, at a place in the window: pixels from the corner of what it shows. */
export const rightClick = (handle, x, y) => act('right-click', { handle, x: Math.round(x), y: Math.round(y) })
/** The program's icon in the notification area: { host, id }, id -1 when Explorer knows none, host null without any. */
export const trayIcon = pid => run('tray', { pid })
/** Where that icon stands on the screen, { left, top, right, bottom }, or null. */
export const trayPlace = (pid, icon) => run('tray-place', { pid, ...icon })
export const placeWindow = (handle, x, y, width, height) => act('place', { handle, x, y, width, height })
/** The real mouse, at a place on the screen. */
export const hover = (x, y) => act('hover', { x: Math.round(x), y: Math.round(y) })
export const click = (x, y) => act('click', { x: Math.round(x), y: Math.round(y) })
export const clickTray = (pid, icon, button) => act('tray-click', { pid, ...icon, button })
/** Clicks an entry of the menu the program just opened: { open, items, clicked }. */
export const pickFromMenu = (pid, known, pick, last = false) => act('menu', { pid, known, pick, last })
export const clipboardFiles = () => [act('files')].flat()
export const setClipboardText = text => act('set-text', { text })
export const setClipboardFiles = files => act('set-files', { files })

/**
 * Notes every program that starts from now on, however short it lives. `stop` ends it and returns the list:
 * { pid, parent, name, born, gone }, born 0 for those there before, gone 0 for those still running.
 */
export async function watchPrograms(seconds = 600) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'void-watch-'))
  const ready = path.join(folder, 'ready'), end = path.join(folder, 'stop')
  const child = spawn(POWERSHELL, [...ARGS, 'watch'], { env: environment({ ready, stop: end, seconds }), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let out = '', failed = ''
  child.stdout.setEncoding('utf8').on('data', text => { out += text })
  child.stderr.setEncoding('utf8').on('data', text => { failed += text })
  const over = new Promise(resolve => { child.on('close', resolve); child.on('error', error => { failed += error.message; resolve() }) })
  const clean = () => fs.rmSync(folder, { recursive: true, force: true })
  for (const until = Date.now() + 60_000; !fs.existsSync(ready); await new Promise(r => setTimeout(r, 100))) {
    if (child.exitCode !== null || Date.now() > until) {
      child.kill()
      clean()
      throw new Error(`the watch over the programs did not start: ${failed.trim().slice(0, 300)}`)
    }
  }
  return {
    async stop() {
      fs.writeFileSync(end, '')
      await over
      clean()
      return [JSON.parse(out.trim().split(/\r?\n/).pop())].flat()
    },
  }
}
