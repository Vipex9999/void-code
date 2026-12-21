// What the move asks Windows: running programs, the registry, the user's PATH, the old program's uninstaller.
//
// PowerShell can be missing or blocked by a company policy, and Get-CimInstance on its own as well. Everything says
// so (null) instead of guessing. The registry is read through `reg export`, which writes UTF-16: `reg query` prints
// in the console's code page and breaks a user name with an umlaut.
//
// In a test (VOID_MOVE_TEST) the registry is a JSON file in the test folder; the real one is never read or written.
const { spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const near = name => require(`./${path.basename(__filename).startsWith('void-') ? 'void-' : ''}${name}.cjs`)
const { isInside, samePath } = near('move-paths')
const { exists, guard, readJson, removeFile, removeTree, writeJson, sleep } = near('move-journal')

const windows = process.platform === 'win32'
const OLD_GUID = 'e9197887-efb3-55e0-985e-d6d3b5dd594a'
const UNINSTALL = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
const EXE = 'Void Code.exe'
const testing = () => Boolean(process.env.VOID_MOVE_TEST)
const systemFile = name => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name)

// ---- PowerShell ----

/** Output of a script as text, null when PowerShell is missing, blocked or too slow. Values go in by environment. */
function powershell(script, env = {}, timeout = 25_000) {
  if (!windows) return null
  const inherited = { ...process.env }
  // A newer PowerShell in the chain of parents leaves its own module folders here; Windows' own then finds nothing.
  for (const key of Object.keys(inherited)) if (/^PSModulePath$/i.test(key)) delete inherited[key]
  const result = spawnSync(
    systemFile('WindowsPowerShell\\v1.0\\powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(`$ErrorActionPreference = 'Stop'\n${script}`, 'utf16le').toString('base64')],
    { env: { ...inherited, ...env }, timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
  )
  return result.status === 0 ? result.stdout : null
}

const OUT = text => `[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string](${text}))))`
const decode = out => (out === null ? null : Buffer.from(out.trim(), 'base64').toString('utf8'))

// ---- running programs ----

const PROCESSES = {
  cim: `$p = @(Get-CimInstance -ClassName Win32_Process -Property ProcessId, ExecutablePath | Where-Object { $_.ExecutablePath } | ForEach-Object { "$($_.ProcessId)|$($_.ExecutablePath)" })\n${OUT('$p -join "`n"')}`,
  plain: `$p = @(Get-Process | ForEach-Object { try { if ($_.Path) { "$($_.Id)|$($_.Path)" } } catch {} })\n${OUT('$p -join "`n"')}`,
}

/** [{ pid, exe }] of every program that can be seen, null when Windows does not tell. */
function processes(how = ['cim', 'plain']) {
  if (windows) {
    for (const name of how) {
      const out = decode(powershell(PROCESSES[name]))
      if (out) return out.split('\n').map(line => ({ pid: Number(line.slice(0, line.indexOf('|'))), exe: line.slice(line.indexOf('|') + 1).trim() }))
    }
    return null
  }
  if (process.platform === 'linux') {
    return fs.readdirSync('/proc').filter(n => /^\d+$/.test(n)).flatMap(pid => {
      try {
        return [{ pid: Number(pid), exe: fs.readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, '') }]
      } catch {
        return []
      }
    })
  }
  const result = spawnSync('ps', ['-axo', 'pid=,comm='], { encoding: 'utf8', timeout: 10_000 })
  if (result.status !== 0) return null
  return result.stdout.split('\n').flatMap(line => (/^\s*(\d+)\s+(\/.*)$/.exec(line) ?? []).length ? [{ pid: Number(/\d+/.exec(line)[0]), exe: line.trim().replace(/^\d+\s+/, '') }] : [])
}

/**
 * The programs that run out of these folders, by the full path of their program file: never by name, a real T3 Code
 * or another Void Code may be open. folders: [{ dir, except: [dirs], only: 'program name' }].
 */
function processesUnder(folders, how) {
  const all = processes(how)
  if (!all) return null
  const own = new Set([process.pid, process.ppid])
  return all.filter(({ pid, exe }) =>
    !own.has(pid) &&
    !samePath(exe, process.execPath) &&
    folders.some(f => isInside(f.dir, exe) && !(f.except ?? []).some(d => isInside(d, exe)) && (!f.only || path.basename(exe).toLowerCase() === f.only.toLowerCase())))
}

function stop(list) {
  for (const { pid, exe } of list) {
    guard(exe)
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
}

/** Whether the old uninstaller can find programs by their path; else it would close every "Void Code.exe". */
const powershellWorks = () => windows && processes(['cim']) !== null

// ---- registry ----

const fakeFile = () => process.env.VOID_MOVE_TEST_REGISTRY || path.join(process.env.VOID_MOVE_TEST_ROOT ?? '', 'registry.json')

/** A .reg file as { 'key path': { value name ('' = the default value): { type, data } } }. */
function parseExport(text) {
  const keys = {}
  let current = null
  for (const line of text.replace(/\\\r?\n\s*/g, '').split(/\r?\n/)) {
    const key = /^\[(?:HKEY_CURRENT_USER)\\(.*)\]$/.exec(line)
    if (key) {
      current = keys[key[1]] = {}
      continue
    }
    const value = current && /^(@|"((?:[^"\\]|\\.)*)")=(.*)$/.exec(line)
    if (!value) continue
    const name = value[1] === '@' ? '' : value[2].replace(/\\(.)/g, '$1')
    const raw = value[3]
    if (raw.startsWith('"')) current[name] = { type: 'REG_SZ', data: raw.slice(1, -1).replace(/\\(.)/g, '$1') }
    else if (raw.startsWith('hex(2):')) {
      const bytes = Buffer.from(raw.slice(7).split(',').filter(Boolean).map(b => parseInt(b, 16)))
      current[name] = { type: 'REG_EXPAND_SZ', data: bytes.toString('utf16le').replace(/\0+$/, '') }
    } else current[name] = { type: raw.split(':')[0], data: raw }
  }
  return keys
}

const reg = args => spawnSync(systemFile('reg.exe'), args, { windowsHide: true, timeout: 15_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })

/** A key below HKCU with everything in it; {} when it does not exist. */
function readKey(key) {
  if (testing()) {
    const all = readJson(fakeFile()) ?? {}
    return Object.fromEntries(Object.entries(all).filter(([k]) => k.toLowerCase() === key.toLowerCase() || k.toLowerCase().startsWith(`${key.toLowerCase()}\\`)))
  }
  if (!windows) return {}
  const file = path.join(os.tmpdir(), `void-reg-${process.pid}-${crypto.randomBytes(4).toString('hex')}.reg`)
  try {
    if (reg(['export', `HKCU\\${key}`, file, '/y']).status !== 0) return {}
    return parseExport(fs.readFileSync(file, 'utf16le'))
  } finally {
    removeFile(file)
  }
}

function readValue(key, name) {
  const values = Object.entries(readKey(key)).find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1] ?? {}
  return Object.entries(values).find(([n]) => n.toLowerCase() === name.toLowerCase())?.[1] ?? null
}

function deleteKey(key) {
  // One wrong name here would take a whole branch with it: only what belongs to one program.
  if (!/^Software\\(Classes\\t3code$|Microsoft\\Windows\\CurrentVersion\\Uninstall\\[^\\]+$|[0-9a-f-]{36}$)/i.test(key)) throw new Error(`refused to delete ${key}`)
  if (testing()) {
    const file = fakeFile()
    guard(file)
    const all = readJson(file) ?? {}
    writeJson(file, Object.fromEntries(Object.entries(all).filter(([k]) => k.toLowerCase() !== key.toLowerCase() && !k.toLowerCase().startsWith(`${key.toLowerCase()}\\`))))
    return true
  }
  return windows && reg(['delete', `HKCU\\${key}`, '/f']).status === 0
}

// Sets a user variable and tells the running programs (Explorer hands it to everything started from then on).
// After T3's own script for PATH in DesktopCliCommand.ts.
const SET_VARIABLE = `
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$key.SetValue($env:VOID_SET_NAME, $env:VOID_SET_VALUE, [Microsoft.Win32.RegistryValueKind]$env:VOID_SET_KIND)
Add-Type -Namespace VoidMove -Name Env -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint Msg, System.UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out System.UIntPtr lpdwResult);'
$result = [System.UIntPtr]::Zero
[void][VoidMove.Env]::SendMessageTimeout([System.IntPtr]0xffff, 0x1A, [System.UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
`

/** type: REG_SZ or REG_EXPAND_SZ, as it was. Without PowerShell reg.exe writes it; new windows see it after a sign-in. */
function setUserVariable(name, value, type) {
  if (testing()) {
    const file = fakeFile()
    guard(file)
    const all = readJson(file) ?? {}
    writeJson(file, { ...all, Environment: { ...all.Environment, [name]: { type, data: value } } })
    return true
  }
  if (!windows) return false
  powershell(SET_VARIABLE, { VOID_SET_NAME: name, VOID_SET_VALUE: value, VOID_SET_KIND: type === 'REG_SZ' ? 'String' : 'ExpandString' })
  if (readValue('Environment', name)?.data === value) return true
  reg(['add', 'HKCU\\Environment', '/v', name, '/t', type, '/d', value, '/f'])
  return readValue('Environment', name)?.data === value
}

// ---- the earlier program ----

/** The program folder an installer of ours replaced: the sign that ~/.t3 was Void Code's. */
const replacedInstall = () => readValue('Software\\Void Code', 'ReplacedInstall')?.data || null

/** Real T3 Code's programs in a folder ("T3 Code (Beta).exe"): then the folder is not ours to clear. */
const hasT3 = dir => {
  try {
    return fs.readdirSync(dir).some(name => /^t3 code.*\.exe$/i.test(name))
  } catch {
    return false
  }
}

/** The earlier Void Code's program folder, null when none is known. */
function oldProgram({ localAppData, newExe }) {
  const usual = path.join(localAppData, 'Programs', 't3code')
  const replaced = replacedInstall()
  const candidates = [replaced, readValue(`Software\\${OLD_GUID}`, 'InstallLocation')?.data, usual].filter(d => d && path.isAbsolute(d) && !isInside(d, newExe))
  const dir = candidates.find(d => exists(path.join(d, EXE))) ?? candidates.find(d => samePath(d, replaced)) ?? null
  return dir
}

/** Whether a standalone T3 Code runs a background service for this account (the task name is T3's own). */
function serviceTask() {
  if (testing()) return Boolean(readJson(fakeFile())?.['task:t3code'])
  if (!windows) return false
  const name = `t3code-${process.env.USERDOMAIN ?? ''}-${process.env.USERNAME ?? ''}`
  return spawnSync(systemFile('schtasks.exe'), ['/query', '/tn', name], { windowsHide: true, timeout: 15_000, stdio: 'ignore' }).status === 0
}

/** Whether Windows lists a real T3 Code as installed. */
const t3Installed = () => Object.values(readKey(UNINSTALL)).some(values => /^T3 Code\b/i.test(values.DisplayName?.data ?? ''))

/** The old uninstaller, waited for. It works from a copy: it deletes the folder it lies in. */
function runUninstaller(file, dir) {
  guard(file)
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'void-old-'))
  const copy = path.join(temp, 'uninstall-old.exe')
  try {
    fs.copyFileSync(file, copy)
    // Unquoted and last, that is how NSIS takes _?=; Node would quote a path with a space.
    spawnSync(copy, ['/S', '/KEEP_APP_DATA', '/currentuser', '--keep-shortcuts', '--updated', `_?=${dir}`], {
      argv0: `"${copy}"`, windowsVerbatimArguments: true, windowsHide: true, cwd: os.tmpdir(), timeout: 120_000, stdio: 'ignore',
    })
  } finally {
    sleep(300)
    try {
      removeTree(temp, 1500)
    } catch {}
  }
}

module.exports = {
  EXE, OLD_GUID, UNINSTALL, deleteKey, hasT3, oldProgram, parseExport, powershell, powershellWorks, processes, processesUnder,
  readKey, readValue, replacedInstall, runUninstaller, serviceTask, setUserVariable, stop, t3Installed,
}
