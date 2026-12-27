// Computer use on Windows: where the engine's program is, how it is built and how it starts. Built on this PC from the
// source next to this file with the C# compiler that ships with Windows; nothing is downloaded.
// `root` is the folder of the built engines; each version of the source has its own folder in it.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const EXE = 'VoidComputer.exe'
export const SOURCES = ['VoidComputer.cs', 'Settle.cs', 'Pictures.cs', 'Elements.cs', 'UiaElements.cs']
const LIBRARIES = ['System.Web.Extensions.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll', 'Microsoft.CSharp.dll', 'System.Core.dll', 'Accessibility.dll']
// UI Automation (the list of buttons and fields): part of the .NET Framework too, in a folder of its own next to the compiler.
const UI_AUTOMATION = ['UIAutomationClient.dll', 'UIAutomationTypes.dll', 'UIAutomationProvider.dll', 'WindowsBase.dll']

/** What the engine's files need to compile. */
export const references = csc => [...LIBRARIES, ...UI_AUTOMATION.map(name => path.join(path.dirname(csc), 'WPF', name))]

const userError = (en, de) => Object.assign(new Error(en), { userMessage: { en, de } })

const sources = () => SOURCES.map(name => [name, fs.readFileSync(path.join(HERE, name), 'utf8')])

function version() {
  const hash = crypto.createHash('sha256')
  for (const [, text] of sources()) hash.update(text)
  return hash.digest('hex').slice(0, 12)
}

/** The engine this Void Code ships, built or not. */
export const engineExe = root => path.join(root, version(), EXE)

export function compiler() {
  const windir = process.env.WINDIR ?? process.env.SystemRoot ?? 'C:\\Windows'
  for (const fw of ['Framework64', 'Framework']) {
    const file = path.join(windir, 'Microsoft.NET', fw, 'v4.0.30319', 'csc.exe')
    if (fs.existsSync(file)) return file
  }
  return null
}

/** An engine from an earlier Void Code is there, but not the one this version ships: the user already set it up. */
export function outdated(root) {
  if (fs.existsSync(engineExe(root))) return false
  try {
    return fs.readdirSync(root).some(name => fs.existsSync(path.join(root, name, EXE)))
  } catch {
    return false
  }
}

/** Compiles the engine. `run` starts a program (extensions/runtime.mjs); `built` runs before older engines are deleted. */
export async function build(root, { run, log = () => {}, built = () => {} }) {
  const csc = compiler()
  if (!csc) throw userError('The C# compiler of Windows (.NET Framework 4.x) was not found.', 'Der C#-Compiler von Windows (.NET Framework 4.x) wurde nicht gefunden.')
  const exe = engineExe(root)
  const dir = path.dirname(exe)
  fs.mkdirSync(dir, { recursive: true })
  const files = sources().map(([name, text]) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, text)
    return file
  })
  const args = ['/nologo', '/target:exe', '/platform:anycpu', '/optimize+', ...references(csc).map(r => `/r:${r}`), `/out:${exe}`, ...files]
  const r = await run(csc, args, { cwd: dir, timeoutMs: 120_000, onLine: log })
  if (r.code !== 0 || !fs.existsSync(exe)) throw userError(`The engine could not be built (csc exit ${r.code}).`, `Der Motor ließ sich nicht bauen (csc Code ${r.code}).`)
  built()
  for (const old of fs.readdirSync(root)) {
    // Not rmSync: in Node 24.13 it silently leaves files whose path has an umlaut.
    if (old !== path.basename(dir)) await fs.promises.rm(path.join(root, old), { recursive: true, force: true, maxRetries: 2 })
  }
  log(`built ${exe}`)
}

export const launch = exe => spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
