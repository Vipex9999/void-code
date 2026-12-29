// What the tests of the Linux packages share (update-test-linux, deb-test-linux): starting the app of a package, finding
// its processes and ending it. The window, the checks and the waiting are the ones of the Windows tests
// (windows-app.mjs); nothing in what is taken from there asks for Windows.
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { endCopy, processesIn } from './isolated-app.mjs'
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

const commandLine = pid => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0') } catch { return [] } }
const program = pid => { try { return fs.readlinkSync(`/proc/${pid}/exe`) } catch { return '' } }
const asNode = pid => { try { return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes('ELECTRON_RUN_AS_NODE=1') } catch { return true } }

/** The app itself among the processes with this home folder: neither a helper of Chromium nor the server or a service. */
export const mainProcess = home => processesIn(home).find(pid => /\/void-code$/.test(program(pid)) && !commandLine(pid).some(arg => arg.startsWith('--type=')) && !asNode(pid)) ?? null
export const alive = pid => fs.existsSync(`/proc/${pid}`)

/** Ends the app as a session does that logs out, so Chromium writes down what it still holds; then whatever is left. */
export async function stopApp(home) {
  const pid = mainProcess(home)
  if (pid) {
    process.kill(pid, 'SIGTERM')
    await until('the app to end', () => !alive(pid), 30_000).catch(error => console.log(error.message))
  }
  if (!(await endCopy({ unref() {} }, home))) throw new Error('something of the app is still running')
}
