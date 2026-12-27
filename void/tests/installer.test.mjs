// Void Code's part of the Windows installer (void/installer-source.mjs) and what its tests on GitHub rely on.
//   node --test void/tests/installer.test.mjs
// Nothing here runs an installer. With T3_CHECKOUT=<checkout with Void Code applied> its installer.nsh is checked too.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { INSTALLER, applyInstaller, installerText } from '../installer-source.mjs'
import { OLD_GUID, OWN_GUID, APP_ID } from '../../tools/lib/windows-app.mjs'
import { isThrowaway } from '../../tools/lib/throwaway.mjs'
import { toRetire } from '../../tools/retire-releases.mjs'

const text = installerText()
/** The lines of one macro, comments left out. */
const macro = name => {
  const body = new RegExp(`^!macro ${name}\\n([\\s\\S]*?)^!macroend$`, 'm').exec(text)?.[1]
  assert.ok(body, `!macro ${name}`)
  return body.split('\n').filter(line => !/^\s*#/.test(line)).join('\n')
}

test('the setup gets our macros, and leaves the old identity before it starts the app', () => {
  const T3 = '# T3 Code\n!macro customInstall\n  links\n  # The template relaunches after a silent install only with --force-run, which WinGet does not pass.\n  launch\n!macroend\n'
  let result = ''
  applyInstaller((file, ...pairs) => {
    assert.equal(file, INSTALLER)
    result = pairs.reduce((source, [from, to]) => {
      assert.equal(source.split(from).length, 2, `once: ${from}`)
      return source.replace(from, () => to)
    }, T3)
  })
  const at = part => { const i = result.indexOf(part); assert.ok(i >= 0, part); return i }
  assert.ok(at('!macro voidLeaveOldIdentity') < at('!macro customInstall'), 'defined before it is used')
  assert.ok(at('  links\n') < at('!insertmacro voidLeaveOldIdentity') && at('!insertmacro voidLeaveOldIdentity') < at('  launch\n'))
  for (const name of ['customInit', 'customUnInstall', 'customInstall']) assert.equal(result.split(`!macro ${name}\n`).length, 2, `one ${name}`)
})

test('installer.nsh of the applied checkout', { skip: !process.env.T3_CHECKOUT && 'needs T3_CHECKOUT' }, () => {
  const applied = fs.readFileSync(path.join(process.env.T3_CHECKOUT, INSTALLER), 'utf8')
  assert.ok(applied.includes(text.trimEnd()))
  assert.equal(applied.split('!insertmacro voidLeaveOldIdentity').length, 2)
})

test('both ids are the ones electron-builder makes from the app ids', () => {
  const v5 = name => {
    const hash = crypto.createHash('sha1').update(Buffer.from('50e065bc313411e69bab38c9862bdaf3', 'hex')).update(name).digest().subarray(0, 16)
    hash[6] = (hash[6] & 0x0f) | 0x50
    hash[8] = (hash[8] & 0x3f) | 0x80
    return hash.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
  }
  assert.equal(v5('com.t3tools.t3code'), OLD_GUID)
  assert.equal(v5(APP_ID), OWN_GUID)
  assert.match(text, new RegExp(`!define VOID_OLD_GUID "${OLD_GUID}"`))
})

test('a real T3 Code under the same entry is never taken for an old Void Code', () => {
  const init = macro('customInit')
  assert.match(init, /\$\{AndIf\} \$1 == "Void Code"/)
  assert.match(init, /\$\{AndIfNot\} \$\{FileExists\} "\$0\\T3 Code\*\.exe"/)
  assert.match(init, /\$\{AndIf\} \$0 != \$INSTDIR/)
})

test('an open old version is asked about, or started again after a silent setup that is not the updater\'s', () => {
  const lines = macro('customInit').split('\n').map(line => line.trim()).filter(Boolean)
  const asks = lines.indexOf('${IfNot} ${Silent}'), silent = lines.indexOf('${ElseIfNot} ${isUpdated}')
  assert.ok(asks > 0 && silent > asks)
  assert.ok(lines.slice(asks, silent).some(line => line.startsWith('MessageBox')))
  const after = lines.slice(silent + 1, silent + 6)
  assert.deepEqual(after, ['nsProcess::_FindProcess /NOUNLOAD "${VOID_EXE}"', 'Pop $0', '${If} $0 == 0', 'StrCpy $t3AppWasRunning 1', '${EndIf}'])
})

test('T3 Code\'s installer still starts the app again by that variable', { skip: !process.env.T3_CHECKOUT && 'needs T3_CHECKOUT' }, () => {
  const applied = fs.readFileSync(path.join(process.env.T3_CHECKOUT, INSTALLER), 'utf8').replace(text.trimEnd(), '')
  assert.match(applied, /^\s*Var t3AppWasRunning$/m)
  assert.match(applied, /\$t3AppWasRunning == 1/)
})

test('the old copy goes only once the new one is whole, and quietly, without its links or data', () => {
  const leave = macro('voidLeaveOldIdentity')
  const at = part => { const i = leave.indexOf(part); assert.ok(i >= 0, part); return i }
  assert.ok(at('APP_64_UNPACKED_SIZE') < at('ReplacedInstall') && at('ReplacedInstall') < at('ExecWait'))
  const run = /ExecWait '(.*)' \$0/.exec(leave)[1]
  for (const part of ['/S', '/KEEP_APP_DATA', '/currentuser', '--keep-shortcuts', '--updated']) assert.ok(run.split(' ').includes(part), part)
  assert.match(run, / _\?=\$voidOldDir$/, 'NSIS takes _?= only as the last argument and without quotes')
  // Folders are deleted only when they carry the name the setup gives them.
  assert.match(leave, /"\\t3code"\n\s*RMDir \/r "\$voidOldDir"/)
  assert.match(leave, /"\\void-code"\n\s*SetOutPath \$PLUGINSDIR\n\s*RMDir \/r "\$INSTDIR"/)
})

test('what Windows still holds goes only with a real uninstall; the data always stays', () => {
  const uninstall = macro('customUnInstall').trim()
  assert.ok(uninstall.startsWith('${IfNot} ${isUpdated}') && uninstall.endsWith('${EndIf}'), 'all of it waits for a real uninstall')
  const code = text.split('\n').filter(line => !/^\s*#/.test(line)).join('\n')
  const removed = [...code.matchAll(/^\s*(?:RMDir|Delete)\b.*$/gm)].map(m => m[0].trim())
  assert.deepEqual([...new Set(removed)].sort(), ['Delete "$LOCALAPPDATA\\${APP_INSTALLER_STORE_FILE}"', 'Delete "$newDesktopLink"', 'RMDir /r "$INSTDIR"', 'RMDir /r "$voidOldDir"'])
  assert.ok(!/\$APPDATA|\$PROFILE|Remove-Item/.test(code))
})

// The one line of PowerShell, run for real, but against a made-up registry key.
const script = /-C "(.*?)"`/.exec(macro('customUnInstall'))?.[1].replaceAll('$$', '$')
test('the uninstaller\'s PowerShell stands in one pair of quotes', () => {
  assert.ok(script)
  assert.ok(!/["`]/.test(script) && !/[^$]\$[A-Za-z{]/.test(/-C "(.*?)"`/.exec(macro('customUnInstall'))[1]), 'no quote inside, every $ doubled for NSIS')
})
test('the "void" folder leaves PATH, everything else stays as it was', { skip: process.platform !== 'win32' && 'Windows only' }, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'void-installer-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const OPEN = "[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)"
  assert.ok(script.includes(OPEN))
  const safe = script.replace(OPEN, '$fake')
  assert.ok(!/Registry|HKCU|SetEnvironmentVariable/i.test(safe), 'nothing left that could reach the real registry')
  const fake = `$fake = New-Object PSObject; $fake | Add-Member ScriptMethod GetValue { $env:FAKE_PATH }; $fake | Add-Member ScriptMethod GetValueKind { 'ExpandString' }; $fake | Add-Member ScriptMethod SetValue { [Console]::Out.Write(($args -join '|')) }; `
  const run = before => {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', fake + safe], { encoding: 'utf8', env: { ...process.env, VOIDCODE_HOME: home, FAKE_PATH: before } })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  const bin = path.join(home, 'bin')
  const others = '%USERPROFILE%\\go\\bin;C:\\Tools;;C:\\Users\\x\\.t3\\bin'
  assert.equal(run(`${others};${bin}`), '', 'an entry the app did not make stays')
  fs.mkdirSync(path.join(home, 'userdata'))
  fs.writeFileSync(path.join(home, 'userdata', 'cli-command-path-entry'), bin)
  assert.equal(run(`${others};${bin}`), `Path|${others}|ExpandString`)
  assert.equal(run(`${bin.toUpperCase()}\\;${others}`), `Path|${others}|ExpandString`)
  assert.equal(run(others), '', 'nothing to do, nothing written')
})

const release = fs.readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8')
test('release.yml: every test here runs, on Linux and on Windows', () => {
  const step = name => release.slice(release.indexOf(`- name: ${name}`)).split(/\n {6}- |\n\n/)[0]
  const run = (part, name) => [...part.matchAll(/void\/tests\/([\w*.-]+\.test\.mjs)/g)].some(m => new RegExp(`^${m[1].replaceAll('.', '\\.').replaceAll('*', '.*')}$`).test(name))
  const linux = step("T3 Code's own tests for the parts Void Code touches"), windows = step("Void Code's own tests")
  const all = fs.readdirSync(import.meta.dirname).filter(name => name.endsWith('.test.mjs'))
  assert.deepEqual(all.filter(name => !run(linux, name)), [], 'on Linux')
  assert.deepEqual(all.filter(name => !run(windows, name)), [], 'on Windows')
})

test('release.yml: only the main branch publishes, and nothing else writes to the repository of a trial run', () => {
  const jobs = Object.fromEntries(release.slice(release.indexOf('\njobs:\n')).split(/\n  (?=[\w-]+:\n)/).slice(1).map(job => [job.slice(0, job.indexOf(':')), job]))
  const condition = name => /^ {4}if: (.*)$/m.exec(jobs[name])?.[1] ?? ''
  assert.match(condition('publish'), /&& github\.ref == 'refs\/heads\/void' && \(github\.event_name == 'schedule' \|\| inputs\.publish\)$/)
  const writes = Object.keys(jobs).filter(name => /^ {6}(contents|issues|packages|pages|id-token|deployments|releases): write$/m.test(jobs[name]))
  assert.deepEqual(writes.sort(), ['evaluate', 'keepalive', 'publish', 'remind', 'report'])
  // A run started by hand with force=true, publish=false: evaluate has nothing to do, the rest is for automatic runs.
  assert.equal(condition('evaluate'), "needs.check.outputs.evaluate == 'true'")
  for (const name of ['keepalive', 'remind', 'report']) assert.match(condition(name), /github\.event_name == 'schedule' \|\| github\.(triggering_)?actor == 'github-actions\[bot\]'/, name)
  assert.match(release, /^permissions:\n  contents: read\n\n/m)
})

test('release.yml: the fault test says itself that it ran out of time, before GitHub cuts it off', () => {
  const tool = fs.readFileSync(new URL('../../tools/move-faults-windows.mjs', import.meta.url), 'utf8')
  const own = Number(/process\.uptime\(\) > (\d+) \* 60/.exec(tool)[1])
  const job = Number(/\n  update:\n[\s\S]*?timeout-minutes: (\d+)/.exec(release)[1])
  // One round more, the downloads before it and the evidence after it.
  assert.ok(job >= own + 12, `${job} minutes for a test that begins rounds until ${own}`)
})

test('release.yml: the versions the update tests install are never taken down', () => {
  const pinned = [...new Set([...release.matchAll(/void: (v[\d.]+-void\.\d+)/g)].map(m => m[1]))]
  assert.deepEqual(pinned.sort(), ['v0.1.15-void.7', 'v0.1.16-void.8'])
  const [, last, min] = /retire-releases\.mjs (v\S+) (\d+) \\/.exec(release)
  assert.deepEqual(toRetire([...pinned, 'v0.1.16-void.9', 'v0.1.17-void.1'], last, Number(min)), [])
})

test('only a machine lent by GitHub counts as one, not a computer where somebody set its words', () => {
  const env = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }
  assert.ok(isThrowaway({ env, platform: 'win32', account: 'runneradmin' }))
  assert.ok(isThrowaway({ env, platform: 'linux', account: 'runner' }))
  assert.ok(!isThrowaway({ env, platform: 'win32', account: 'Somebody' }), 'a step of a release tried at home')
  assert.ok(!isThrowaway({ env: { GITHUB_ACTIONS: 'true' }, platform: 'win32', account: 'runneradmin' }))
  assert.ok(!isThrowaway({ env: { ...env, RUNNER_ENVIRONMENT: 'self-hosted' }, platform: 'win32', account: 'runneradmin' }))
  assert.ok(!isThrowaway({ env: {}, platform: 'win32', account: 'runneradmin' }))
  // Nothing else decides it: a tool with a check of its own would be the hole.
  for (const file of fs.globSync('tools/**/*.mjs', { cwd: path.join(import.meta.dirname, '..', '..') })) {
    if (path.basename(file) === 'throwaway.mjs') continue
    assert.doesNotMatch(fs.readFileSync(path.join(import.meta.dirname, '..', '..', file), 'utf8'), /env\.GITHUB_ACTIONS/, file)
  }
})

test('the tools that install and remove the real app refuse to run on a computer in use', () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'GITHUB_ACTIONS'))
  for (const tool of ['update-test-windows', 'beside-t3-windows', 'move-faults-windows', 'native-windows']) {
    const out = path.join(os.tmpdir(), `void-refused-${process.pid}`)
    const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', '..', 'tools', `${tool}.mjs`), 'a.exe', 'b.exe', 'c.sqlite', out, '1.0.0'], { encoding: 'utf8', env })
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /Only for GitHub Actions on Windows/, tool)
    assert.ok(!fs.existsSync(out), `${tool} did nothing before it refused`)
  }
})
