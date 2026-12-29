// Plays the update on Linux: starts an installed Void Code with what a user has, offers it a newer version from a server
// of its own and updates from inside the app. The AppImage has to replace itself where it lies, the .deb goes through
// the package manager; the first download is cut off in the middle and must leave the app as it was.
// When the app to start with is the new version itself, the same package is offered once more under a higher number:
// that way every release proves that the next one will reach its users.
//   node tools/update-test-linux.mjs AppImage <file to start with> <dir with the new package and latest-linux.yml> <seed db> <out dir> <version>
//   node tools/update-test-linux.mjs deb "/opt/Void Code/void-code" <dir …> <seed db> <out dir> <version>
// Wants a screen and a session: xvfb-run and dbus-run-session. For the .deb something has to answer the question for the
// password (pkexec), see release.yml. Only on GitHub's machines; the app gets throwaway folders there too.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { isolatedEnv } from './lib/isolated-app.mjs'
import { THREAD, alive, appProcesses, connect, extensionHost, hasThread, mainProcess, onlyOnGitHub, readJson, report, start, stopApp, until, wait } from './lib/linux-app.mjs'

onlyOnGitHub()
const kind = process.argv[2]
const [first, offered, seed, out] = process.argv.slice(3, 7).map(p => path.resolve(p))
const version = process.argv[7]
if (!['AppImage', 'deb'].includes(kind) || !version) throw new Error('usage: update-test-linux.mjs <AppImage|deb> <start with> <new packages> <seed db> <out dir> <version>')
const FEED = 8766
const log = report(`Update of the ${kind}`, out)
const { check, info, step } = log
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

const manifest = fs.readFileSync(path.join(offered, 'latest-linux.yml'), 'utf8')
const files = [...manifest.matchAll(/url: (\S+)/g)].map(m => m[1])
const ours = files.find(name => name.endsWith(`.${kind}`))
if (!ours) throw new Error(`latest-linux.yml names no .${kind}: ${files.join(', ')}`)

/** GitHub's part: the manifest and the files. `cut` ends every download of a package in the middle. */
const server = { requests: [], cut: false, manifest }
const feed = http.createServer((req, res) => {
  const name = path.basename(decodeURIComponent((req.url ?? '/').split('?')[0]))
  server.requests.push(`${req.method} ${name}${req.headers.range ? ` ${req.headers.range.slice(0, 80)}` : ''}${server.cut ? ' (cut)' : ''}`)
  if (name === 'latest-linux.yml') return res.end(server.manifest)
  const file = path.join(offered, name)
  if (!files.includes(name)) return res.writeHead(404).end()
  const size = fs.statSync(file).size
  // One range at a time, like GitHub. Asked for several at once it sends the whole file, and the updater takes that.
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
  const from = range ? Number(range[1]) : 0, to = range?.[2] ? Number(range[2]) : size - 1
  res.writeHead(range ? 206 : 200, { 'Content-Length': to - from + 1, ...(range && { 'Content-Range': `bytes ${from}-${to}/${size}` }) })
  if (!server.cut) return fs.createReadStream(file, { start: from, end: to }).pipe(res)
  fs.createReadStream(file, { start: from, end: from + Math.floor((to - from) / 2) }).on('data', part => res.write(part)).on('end', () => setTimeout(() => res.destroy(), 300))
}).listen(FEED, '127.0.0.1')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-update-'))
const copy = await isolatedEnv(root, {
  VOIDCODE_DISABLE_AUTO_UPDATE: undefined, T3CODE_DISABLE_AUTO_UPDATE: undefined,
  T3CODE_DESKTOP_MOCK_UPDATES: 'true', T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT: String(FEED),
})
const { env, home, voidHome, userdata } = copy
let exe = first
if (kind === 'AppImage') {
  // As people keep it: in a folder of theirs, whose name may hold anything.
  const folder = path.join(home, 'Meine Programme Übung')
  fs.mkdirSync(folder, { recursive: true })
  exe = path.join(folder, 'Void-Code-x86_64.AppImage')
  fs.copyFileSync(first, exe)
  fs.chmodSync(exe, 0o755)
}
/** Tells one installed app from the next, also when both hold the same bytes. */
const installed = () => { const s = fs.statSync(exe); return `${s.ino} ${s.ctimeMs}` }
const settings = () => { const d = readJson(path.join(userdata, 'client-settings.json')); return d?.settings ?? d ?? {} }
const identity = () => fs.readFileSync(path.join(userdata, 'environment-id'), 'utf8')
const command = () => {
  const file = path.join(voidHome, 'bin', 'void')
  if (!fs.existsSync(file)) return `no ${file}`
  const r = spawnSync(file, ['--version'], { env, encoding: 'utf8', timeout: 90_000, cwd: home })
  return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() || `exit ${r.status ?? r.signal}`
}
const open = port => {
  start(exe, [`--remote-debugging-port=${port}`], env, path.join(out, 'app.log'))
  return connect(port, out)
}
const looks = async (app, name) => check(`${name}: the thread is there`, await until('the thread', () => app.js(hasThread(THREAD))).catch(() => false))

try {
  step(`starting ${path.basename(exe)}`)
  fs.copyFileSync(seed, path.join(userdata, 'statev2.sqlite'))
  fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: 'de', onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
  let app = await open(9411)
  await looks(app, 'before')
  const state = async () => JSON.parse(await app.js(`window.desktopBridge.getUpdateState().then(s => JSON.stringify(s))`))
  const from = (await state()).currentVersion
  let to = version
  if (from === version) {
    to = version.replace(/\d+$/, n => String(Number(n) + 1))
    server.manifest = manifest.replace(`version: ${version}`, `version: ${to}`)
  }
  check('the server offers a newer version', server.manifest.includes(`version: ${to}\n`) && to !== from, `${from} -> ${to}`)
  await app.js(`(async () => { const s = await window.desktopBridge.getClientSettings(); await window.desktopBridge.setClientSettings({ ...s, wordWrap: false, fontSizeCode: 15, sendShortcut: 'enter' }); return true })()`)
  await app.js(`localStorage.setItem('void-test:kept', 'from before the update')`)
  check('the extensions run', await until('the extension host', extensionHost).catch(() => false))
  const said = await until('the command void', () => { const text = command(); return text.includes(from) ? text : Promise.reject(new Error(text)) }, 60_000, 2000).catch(error => error.message)
  check('the command void of this package answers', said.includes(from), said)
  // Chromium writes localStorage down after a few seconds.
  await wait(12_000)
  const kept = settings(), who = identity(), before = installed(), bytes = hash(exe)
  await app.shot('1-before.png')

  step('a download that is cut off')
  server.cut = true
  await app.js(`window.desktopBridge.checkForUpdate().then(() => true)`)
  const offer = await until('an offered update', async () => { const s = await state(); return (s.availableVersion || s.status === 'error') && s })
  check('the new version is offered', offer.availableVersion === to, JSON.stringify(offer).slice(0, 300))
  await app.js(`window.desktopBridge.downloadUpdate().then(() => true)`)
  const broken = await until('the end of the download', async () => { const s = await state(); return s.status !== 'downloading' && s }, 240_000)
  check('the app says that the download failed', broken.status !== 'downloaded' && Boolean(broken.message), JSON.stringify(broken).slice(0, 400))
  check('the package was asked for and cut', server.requests.some(r => r.includes(ours) && r.endsWith('(cut)')))
  check('the installed app is as it was, and runs', installed() === before && hash(exe) === bytes && Boolean(mainProcess()))

  step('the update')
  server.cut = false
  await app.js(`window.desktopBridge.checkForUpdate().then(() => true)`)
  await until('the offer again', async () => (await state()).availableVersion === to)
  await app.js(`window.desktopBridge.downloadUpdate().then(() => true)`)
  const loaded = await until('the download', async () => { const s = await state(); return (s.status === 'downloaded' || s.status === 'error') && s }, 240_000)
  check('the download is accepted', loaded.status === 'downloaded', JSON.stringify(loaded).slice(0, 400))
  await app.shot('2-downloaded.png')
  for (const p of appProcesses()) info(`${p.pid} (of ${p.parent}) ${p.args.join(' ').slice(0, 120)}, ${p.env}`)
  const old = mainProcess()
  app.js(`window.desktopBridge.installUpdate()`).catch(() => {})
  const replaced = await until('the new app in its place', () => fs.existsSync(exe) && installed() !== before, 180_000).catch(error => { info(error.message); return false })
  check('the new version lies where the old one lay', replaced, exe)
  const next = await until('the app starting again', () => { const pid = mainProcess(); return pid && pid !== old && !alive(old) ? pid : null }, 120_000).catch(error => { info(error.message); return null })
  check('the app started again by itself', Boolean(next), `process ${old} -> ${next}`)
  check('and is all there', await until('the extension host', extensionHost, 180_000).catch(() => false))
  app.close()
  if (kind === 'AppImage') {
    check('it is the offered file, whole and ready to run', hash(exe) === hash(path.join(offered, ours)) && (fs.statSync(exe).mode & 0o111) === 0o111)
    check('and the only one in its folder', fs.readdirSync(path.dirname(exe)).length === 1, fs.readdirSync(path.dirname(exe)).join(', '))
  } else {
    const dpkg = spawnSync('dpkg-query', ['-W', '-f', '${Status} ${Version}', 'void-code'], { encoding: 'utf8' }).stdout
    check('the package manager knows it', dpkg.startsWith('install ok installed') && dpkg.endsWith(` ${version.replace('-', '~')}`), dpkg)
  }

  step('looking at everything')
  await stopApp(home)
  app = await open(9412)
  await looks(app, 'after')
  const now = await state()
  check('after: the version', now.currentVersion === version, now.currentVersion)
  check('after: what the window remembered', await app.js(`localStorage.getItem('void-test:kept')`) === 'from before the update')
  check('after: the same computer for the phone', identity() === who)
  const lost = Object.keys(kept).filter(key => JSON.stringify(settings()[key]) !== JSON.stringify(kept[key]))
  check('after: no setting changed', Object.keys(kept).length > 2 && lost.length === 0, `${Object.keys(kept).length} compared ${lost.join(', ')}`)
  const again = command()
  check('after: the command void answers', again.includes(version), again)
  await app.shot('3-after.png')
  app.close()
  await stopApp(home)
} catch (error) {
  check('the test ran to its end', false, String(error?.stack ?? error).split('\n').slice(0, 4).join(' '))
} finally {
  feed.close()
  feed.closeAllConnections()
  fs.writeFileSync(path.join(out, 'requests.txt'), server.requests.join('\n'))
  for (const [name, place] of [['logs', path.join(userdata, 'logs')], ['host.log', path.join(voidHome, 'void', 'host.log')]]) if (fs.existsSync(place)) fs.cpSync(place, path.join(out, name), { recursive: true })
  await stopApp(home).catch(error => info(error.message))
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
  await log.finish()
}
process.exit()
