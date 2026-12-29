// The .deb on a system people really have, step by step (tools/deb-in-container.sh calls them in this order):
//   node tools/deb-test-linux.mjs libraries                            right after "apt install": is every library there?
//   node tools/deb-test-linux.mjs walk <seed db> <out dir> <version>   as a normal user: start, thread, terminal, command
//   node tools/deb-test-linux.mjs removed <home of that user>          after "apt purge": the app is gone, the data is not
// Only on GitHub's machines. No throwaway folders: the container is one.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { THREAD, connect, extensionHost, hasThread, mainProcess, onlyOnGitHub, report, start, stopApp, until, wait } from './lib/linux-app.mjs'
import * as page from './lib/native-page.mjs'

onlyOnGitHub()
const APP = '/opt/Void Code'
const [what, ...rest] = process.argv.slice(2)
const system = /^PRETTY_NAME="(.*)"$/m.exec(fs.readFileSync('/etc/os-release', 'utf8'))?.[1] ?? 'Linux'

/** Every program and library for this processor in a folder, without those for Alpine's libc. */
function programs(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile() && !e.isSymbolicLink()).map(e => path.join(e.parentPath, e.name)).filter(file => {
    if (/musl|\.asar$/.test(file)) return false
    const head = Buffer.alloc(20), fd = fs.openSync(file, 'r')
    fs.readSync(fd, head, 0, 20, 0)
    fs.closeSync(fd)
    return head.readUInt32BE(0) === 0x7f454c46 && head.readUInt16LE(18) === 62
  })
}

const steps = {
  async libraries({ check, info }) {
    const list = programs(APP)
    const missing = list.flatMap(file => {
      const r = spawnSync('ldd', [file], { encoding: 'utf8' })
      const lines = `${r.stdout}\n${r.stderr}`.split('\n').filter(line => /not found/.test(line)).map(line => line.trim())
      return lines.length ? [`${path.relative(APP, file)}: ${lines.join('; ')}`] : []
    })
    for (const line of missing) info(line)
    // The helper for pictures of windows under KDE brings nothing of KDE's: it is only ever used inside KDE. And turning
    // speech into text uses the graphics card only where Vulkan is there; no other part asks for that file.
    const needed = missing.filter(line => !/^resources\/kde-capture\/|\/libggml-vulkan\.so: libvulkan\.so\.1 => not found$/.test(line))
    check('every library the package needs is there', list.length > 5 && needed.length === 0, `${list.length} programs and libraries${needed.length ? `, ${needed.join(' | ')}` : ''}`)
    check('the command void-code leads to the app', fs.realpathSync('/usr/bin/void-code') === `${APP}/void-code`)
    check('it stands in the start menu', fs.existsSync('/usr/share/applications/void-code.desktop'))
  },

  async walk({ check, step }, [seed, out, version]) {
    const home = os.homedir(), userdata = path.join(home, '.void', 'userdata')
    if (process.getuid() === 0) throw new Error('the walk is for a normal user')
    fs.mkdirSync(userdata, { recursive: true })
    // The project of the thread in the database: a terminal opens only in a folder that is there.
    fs.mkdirSync('/tmp/t3-launch-check-workspace', { recursive: true })
    fs.copyFileSync(seed, path.join(userdata, 'statev2.sqlite'))
    fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: 'de', onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
    step('starting the app')
    try {
      // A container forbids the namespaces Chromium's sandbox is made of; the runner itself tests the app with it.
      start('/usr/bin/void-code', ['--no-sandbox', '--remote-debugging-port=9421'], process.env, path.join(out, 'app.log'))
      const app = await connect(9421, out)
      check('the thread is there', await until('the thread', () => app.js(hasThread(THREAD))).catch(() => false))
      const said = await app.js(`window.desktopBridge.getUpdateState().then(s => s.currentVersion)`)
      check('it is the new version', said === version, said)
      check('the extensions run', await until('the extension host', extensionHost).catch(() => false))
      await until('"New in Void Code"', () => app.js(page.CLOSE_NEWS), 30_000).catch(() => {})
      await app.js(page.openThread(THREAD))
      await wait(1500)
      if (!await app.js(page.shown(page.TERMINAL))) await app.js(page.click(page.TERMINAL_BUTTON))
      await until('the terminal', () => app.js(`Boolean(${page.TERMINAL_INPUT})`), 30_000)
      await wait(3000)
      await until('the terminal taking keys', () => app.js(page.focus(page.TERMINAL_INPUT)), 10_000)
      const file = path.join(home, 'from the terminal.txt')
      await app.cdp('Input.insertText', { text: `echo $((6 * 7)) > '${file}'` })
      for (const type of ['rawKeyDown', 'char', 'keyUp']) await app.cdp('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'char' && { text: '\r' }) })
      const answer = await until('what the command writes', () => fs.readFileSync(file, 'utf8').trim(), 60_000).catch(error => error.message)
      check('a command typed into the terminal runs', answer === '42', answer)
      await app.shot('app.png')
      const command = spawnSync(path.join(home, '.void', 'bin', 'void'), ['--version'], { encoding: 'utf8', timeout: 90_000 })
      check('the command void answers', command.stdout?.includes(version), `${command.stdout ?? ''}${command.stderr ?? ''}${command.error?.message ?? ''}`.trim())
      app.close()
    } finally {
      const logs = path.join(userdata, 'logs')
      if (fs.existsSync(logs)) fs.cpSync(logs, path.join(out, 'logs'), { recursive: true })
      await stopApp()
    }
    check('it ends when it is told to', mainProcess() === null)
  },

  async removed({ check }, [home]) {
    const left = [APP, '/usr/bin/void-code', '/usr/share/applications/void-code.desktop', '/etc/apparmor.d/void-code'].filter(file => fs.existsSync(file))
    check('the app is gone', left.length === 0, left.join(', '))
    check('the data stays', fs.existsSync(path.join(home, '.void', 'userdata', 'statev2.sqlite')))
  },
}

if (!steps[what]) throw new Error(`usage: deb-test-linux.mjs <${Object.keys(steps).join('|')}> …`)
const log = report(`The .deb on ${system}: ${what}`, path.join(process.env.VOID_DEB_OUT ?? os.tmpdir(), what))
await Promise.resolve(steps[what](log, rest)).catch(error => log.check('the test ran to its end', false, String(error?.stack ?? error).split('\n').slice(0, 4).join(' ')))
await log.finish()
process.exit()
