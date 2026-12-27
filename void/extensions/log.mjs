// What the extension host was doing: a short file, <data folder>/void/host.log, for the case that something hangs or
// fails to start. Only what the host itself does: extensions started, checks that take long, programs that do not
// answer (their names, without the paths they were given), the port. It stays on this computer. Until startExtensionHost
// opens it, nothing is written, so tests and tools leave no file behind.
import fs from 'node:fs'
import path from 'node:path'

const MAX_BYTES = 128 * 1024
let file = null

/** From now on note() also writes to this file. The older half goes when it has grown too long. */
export function openLog(target) {
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const before = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (before.length > MAX_BYTES) fs.writeFileSync(target, before.slice(before.indexOf('\n', before.length - MAX_BYTES / 2) + 1))
    file = target
  } catch {
    file = null
  }
}

/** One line. The process id tells two servers apart that run at the same time. Never throws. */
export function note(line) {
  if (!file) return
  try {
    fs.appendFileSync(file, `${new Date().toISOString()} [${process.pid}] ${String(line).replace(/\s*\r?\n\s*/g, ' ')}\n`)
  } catch {}
}
