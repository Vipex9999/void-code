// What the tests of the Linux packages share (update-test-linux, deb-test-linux): starting the app of a package, finding
// its processes and ending it. The window, the checks and the waiting are the ones of the Windows tests
// (windows-app.mjs); nothing in what is taken from there asks for Windows.
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { endCopy } from './isolated-app.mjs'
import { isThrowaway } from './throwaway.mjs'
import { until } from './windows-app.mjs'

export { connect, extensionHost, hasThread, readJson, report, until, wait } from './windows-app.mjs'

export function onlyOnGitHub() {
  if (!isThrowaway() || process.platform !== 'linux') throw new Error('Only for GitHub Actions on Linux: this installs, updates and removes the real app of this machine.')
}

export const THREAD = 'Release launch check'

/** Starts the app as a program of its own, its output in a file. */
export function start(exe, args, env, log) {
  const file = fs.openSync(log, 'a')
  const child = spawn(exe, args, { env, stdio: ['ignore', file, file], detached: true })
  child.on('error', error => console.log(`could not start ${exe}: ${error.message}`))
  child.unref()
  fs.closeSync(file)
  return child
}

const read = (pid, file) => { try { return fs.readFileSync(`/proc/${pid}/${file}`, 'utf8') } catch { return null } }
const program = pid => { try { return fs.readlinkSync(`/proc/${pid}/exe`) } catch { return '' } }

/** Every process of the app's program on this machine; onlyOnGitHub makes sure that there is no other Void Code here. */
export const appProcesses = () => fs.readdirSync('/proc').filter(name => /^\d+$/.test(name)).map(Number).flatMap(pid => {
  // An update swaps the file under a running app, which the system then calls deleted.
  if (!/\/void-code( \(deleted\))?$/.test(program(pid))) return []
  const args = (read(pid, 'cmdline') ?? '').split('\0').filter(Boolean), env = read(pid, 'environ')
  return [{ pid, parent: Number(/^PPid:\s*(\d+)$/m.exec(read(pid, 'status') ?? '')?.[1]), args, env: env === null ? 'not readable' : env.split('\0').filter(line => /^(HOME|ELECTRON_RUN_AS_NODE)=/.test(line)).join(' ') || `${env.length} characters without a home` }]
})
/** The app itself: neither a helper of Chromium nor the server or a service, which run the same program as Node. */
export const mainProcess = () => {
  const all = appProcesses()
  return all.find(p => !p.args.some(arg => arg.startsWith('--type=')) && !p.env.includes('ELECTRON_RUN_AS_NODE=1') && !all.some(q => q.pid === p.parent && !q.args.some(arg => arg.startsWith('--type='))))?.pid ?? null
}
export const alive = pid => fs.existsSync(`/proc/${pid}`)

/** Ends the app as a session does that logs out, so Chromium writes down what it still holds; then whatever is left. */
export async function stopApp(home) {
  const pid = mainProcess()
  if (pid) {
    process.kill(pid, 'SIGTERM')
    await until('the app to end', () => !alive(pid), 30_000).catch(error => console.log(error.message))
  }
  const ended = await endCopy({ unref() {} }, home)
  const left = appProcesses()
  if (!ended || left.length) throw new Error(`something of the app is still running: ${left.map(p => `${p.pid} (of ${p.parent}) ${p.args.join(' ').slice(0, 160)}, ${p.env}`).join(' | ')}`)
}
