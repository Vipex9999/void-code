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

const jobs = Object.fromEntries(release.slice(release.indexOf('\njobs:\n')).split(/\n  (?=[\w-]+:\n)/).slice(1).map(job => [job.slice(0, job.indexOf(':')), job]))
const condition = name => (/^ {4}if: (.*)$/m.exec(jobs[name])?.[1] ?? '').replace(/^"(.*)"$/, '$1')
const needs = name => /^ {4}needs: \[?(.*?)\]?$/m.exec(jobs[name])[1].split(', ')
test('release.yml: only the main branch publishes, and nothing else writes to the repository of a trial run', () => {
  assert.match(condition('publish'), /&& github\.ref == 'refs\/heads\/void' && \(github\.event_name == 'schedule' \|\| inputs\.publish\)$/)
  const writes = Object.keys(jobs).filter(name => /^ {6}(contents|issues|packages|pages|id-token|deployments|releases): write$/m.test(jobs[name]))
  assert.deepEqual(writes.sort(), ['evaluate', 'keepalive', 'publish', 'remind', 'report'])
  // A run started by hand with force=true, publish=false: evaluate has nothing to do, the rest is for automatic runs.
  assert.equal(condition('evaluate'), "needs.check.outputs.evaluate == 'true'")
  for (const name of ['keepalive', 'remind', 'report']) assert.match(condition(name), /github\.event_name == 'schedule' \|\| github\.(triggering_)?actor == 'github-actions\[bot\]'/, name)
  assert.match(release, /^permissions:\n  contents: read\n\n/m)
})

/** What a condition of a job comes to: GitHub's own rules, with the results of the jobs before it. */
const decide = (name, { results, linux = 'true', build = 'true', ref = 'refs/heads/void', event = 'workflow_dispatch', publish = true, cancelled = false }) => {
  const context = {
    needs: Object.fromEntries(needs(name).map(job => [job, { result: results[job] ?? 'success', outputs: { build, linux } }])),
    github: { ref, event_name: event }, inputs: { publish },
    cancelled: () => cancelled, failure: () => needs(name).some(job => results[job] === 'failure'),
  }
  const code = condition(name).replace(/needs\.([\w-]+)/g, "needs['$1']").replaceAll('==', '===')
  return Boolean(new Function(...Object.keys(context), `return ${code}`)(...Object.values(context)))
}

test('release.yml: a release needs every job green, and does without Linux only when it is switched off', () => {
  assert.equal(decide('publish', { results: {} }), true)
  for (const job of needs('publish')) for (const result of ['failure', 'skipped', 'cancelled']) {
    // "check" is where the run begins: when it did not succeed, it says nothing about building.
    if (job === 'check') assert.equal(decide('publish', { results: { check: result }, build: '' }), false)
    else assert.equal(decide('publish', { results: { [job]: result } }), false, `${job} ${result}`)
  }
  const without = { 'linux-build': 'skipped', 'linux-tests': 'skipped' }
  assert.equal(decide('publish', { results: without, linux: 'false' }), true)
  assert.equal(decide('publish', { results: without, linux: '' }), false)
  assert.equal(decide('publish', { results: { ...without, smoke: 'failure' }, linux: 'false' }), false)
  // Trial runs: another branch, or without "publish".
  assert.equal(decide('publish', { results: {}, ref: 'refs/heads/versuch/linux' }), false)
  assert.equal(decide('publish', { results: {}, publish: false }), false)
  assert.equal(decide('publish', { results: {}, cancelled: true }), false)
  assert.equal(decide('release-files', { results: {} }), true)
  assert.equal(decide('release-files', { results: { 'linux-build': 'skipped' }, linux: 'false' }), true)
  assert.equal(decide('release-files', { results: { 'linux-build': 'failure' } }), false)
})

test('release.yml: Linux runs beside the build for Windows, and the app for phones is not in a release', () => {
  assert.deepEqual(needs('linux-build'), ['check'])
  assert.equal(needs('build').some(job => job.startsWith('linux')), false)
  assert.match(release, /^ {6}linux: \$\{\{ github\.event_name != 'workflow_dispatch' \|\| inputs\.linux \}\}$/m)
  for (const job of ['linux-build', 'linux-tests', 'release-files']) assert.ok(needs('report').includes(job), job)
  assert.doesNotMatch(release, /\.apk|\.aab|assembleRelease|expo |handy/i)
  // Only the step that publishes touches releases for writing.
  for (const [name, job] of Object.entries(jobs)) if (!['publish', 'remind', 'evaluate'].includes(name)) assert.doesNotMatch(job, /gh release (create|upload|edit|delete)/, name)
})

const bash = process.platform !== 'win32' && spawnSync('bash', ['--version']).status === 0
const tool = name => path.join(import.meta.dirname, '..', '..', 'tools', name)
test('release-files.sh: the files a release holds, no more, no less, and their checksums', { skip: !bash && 'needs bash' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-files-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const linux = (dir, version) => {
    const files = ['Void-Code-x86_64.AppImage', `Void-Code-${version}-amd64.deb`]
    for (const name of files) fs.writeFileSync(path.join(dir, name), `${name} ${version}`)
    const entry = name => { const data = fs.readFileSync(path.join(dir, name)); return `  - url: ${name}\n    sha512: ${crypto.createHash('sha512').update(data).digest('base64')}\n    size: ${data.length}\n` }
    fs.writeFileSync(path.join(dir, 'latest-linux.yml'), `version: ${version}\nfiles:\n${files.map(entry).join('')}path: ${files[0]}\nsha512: x\nreleaseDate: 'x'\n`)
  }
  const windows = dir => { for (const name of ['Void-Code-1.0.0-x64.exe', 'Void-Code-1.0.0-x64.exe.blockmap', 'latest.yml']) fs.writeFileSync(path.join(dir, name), name) }
  const folder = (name, ...fill) => { const dir = path.join(root, name); fs.mkdirSync(dir); for (const f of fill) f(dir); return dir }
  // A gh that only knows one release, with the packages of 0.9.0.
  const last = folder('last', dir => linux(dir, '0.9.0')), bin = folder('bin')
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\ncase "$1 $2" in "release view") [ "$3" = v0.9.0 ] && ls '${last}';; "release download") cp '${last}'/* .;; *) exit 9;; esac\n`, { mode: 0o755 })
  const run = (...args) => spawnSync('bash', [tool('release-files.sh'), ...args], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'a/b' } })
  const holds = dir => fs.readdirSync(dir).filter(name => /AppImage|deb$|linux/.test(name)).sort()

  const full = folder('full', windows, dir => linux(dir, '1.0.0'))
  assert.equal(run(full, '1.0.0', 'true', 'v0.9.0').status, 0)
  const sums = fs.readFileSync(path.join(full, 'SHA256SUMS'), 'utf8').trim().split('\n')
  assert.deepEqual(sums.map(line => line.split('  ')[1]).sort(), ['Void-Code-1.0.0-amd64.deb', 'Void-Code-1.0.0-x64.exe', 'Void-Code-1.0.0-x64.exe.blockmap', 'Void-Code-x86_64.AppImage', 'latest-linux.yml', 'latest.yml'])
  assert.equal(run(full, '1.0.0', 'true', 'v0.9.0').status, 0, 'a second time, over its own SHA256SUMS')

  const carried = folder('carried', windows)
  assert.equal(run(carried, '1.0.0', 'false', 'v0.9.0').status, 0)
  assert.deepEqual(holds(carried), ['Void-Code-0.9.0-amd64.deb', 'Void-Code-x86_64.AppImage', 'latest-linux.yml'])
  const never = folder('never', windows)
  assert.equal(run(never, '1.0.0', 'false', 'v0.8.0').status, 0)
  assert.deepEqual(holds(never), [])

  assert.notEqual(run(folder('missing', windows), '1.0.0', 'true', 'v0.9.0').status, 0, 'Linux was built, but is not there')
  assert.notEqual(run(folder('phone', windows, dir => linux(dir, '1.0.0'), dir => fs.writeFileSync(path.join(dir, 'app.apk'), '')), '1.0.0', 'true').status, 0, 'one file too many')
  assert.notEqual(run(folder('other', windows, dir => linux(dir, '0.9.0')), '1.0.0', 'true').status, 0, 'packages of another version')
  assert.notEqual(run(folder('broken', windows, dir => linux(dir, '1.0.0'), dir => fs.appendFileSync(path.join(dir, 'Void-Code-x86_64.AppImage'), 'x')), '1.0.0', 'true').status, 0, 'a file that changed')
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

test('the tools that start the real Linux packages refuse to run on a computer in use', () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'GITHUB_ACTIONS'))
  for (const [name, ...args] of [['update-test-linux', 'AppImage', 'a', 'b', 'c', 'OUT', '1.0.0'], ['deb-test-linux', 'walk', 'a', 'OUT', '1.0.0']]) {
    const out = path.join(os.tmpdir(), `void-refused-linux-${process.pid}`)
    const r = spawnSync(process.execPath, [tool(`${name}.mjs`), ...args.map(arg => arg === 'OUT' ? out : arg)], { encoding: 'utf8', env })
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /Only for GitHub Actions on Linux/, name)
    assert.ok(!fs.existsSync(out), `${name} did nothing before it refused`)
  }
})
