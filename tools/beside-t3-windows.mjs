// The official T3 Code with data is there, then somebody installs Void Code: Void Code has to start empty in its own
// folders, and nothing of T3 Code may change by a single byte. Then both run at the same time. NEVER run this on a
// machine in use; it refuses to run outside GitHub Actions.
//   node tools/beside-t3-windows.mjs <official T3 Code installer> <our installer> <seed db> <out dir> [--t3-home]
// --t3-home: T3 Code keeps its data in a folder of its own, named by a user-wide T3CODE_HOME. Void Code gets to see
// that variable too and must not follow it.
import fs from 'node:fs'
import path from 'node:path'
import {
  APP_ID, OLD_GUID, OWN, OWN_GUID, T3, connect, differences, extensionHost, hashTree, hasThread, inNewTerminal, linkCommand, onlyOnGitHub,
  places, processesIn, quietT3, regTree, regWrite, report, saveEvidence, setup, shortcut, start, stop, stopVoid, until, userPath, wait, windowsEntries,
} from './lib/windows-app.mjs'

onlyOnGitHub()
const [official, ours, seed, out] = process.argv.slice(2, 6).map(p => path.resolve(p))
const ownHome = process.argv.includes('--t3-home')
const { check, info, step, finish } = report(ownHome ? 'Void Code next to a T3 Code with its own T3CODE_HOME' : 'Void Code next to the official T3 Code', out)
const THREAD = 'Release launch check'
const t3Home = ownHome ? path.join(places.home, 'T3 data') : T3.home
const t3Env = ownHome ? { ...quietT3, T3CODE_HOME: t3Home } : quietT3
// What a program sees that is started after the user set the variable.
const userEnv = ownHome ? { T3CODE_HOME: t3Home } : {}
const pathEntries = () => userPath().filter(Boolean)
const same = (a, b) => a?.toLowerCase() === b?.toLowerCase()

/** Everything that is T3 Code's: files byte by byte, its registry keys, links and place on PATH. */
const t3Links = path.dirname(places.startLink)
const t3State = () => ({
  data: hashTree(t3Home),
  profile: hashTree(T3.profile),
  program: hashTree(T3.programs),
  registry: {
    'install key': regTree(`HKCU\\Software\\${OLD_GUID}`),
    'Windows entry': regTree(`HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${OLD_GUID}`),
    't3code://': regTree('HKCU\\Software\\Classes\\t3code'),
    'autostart': regTree('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'),
  },
  // A runner may have no Desktop folder at all.
  links: Object.fromEntries([t3Links, path.join(places.home, 'Desktop')].filter(dir => fs.existsSync(dir)).flatMap(dir => fs.readdirSync(dir).filter(n => /^T3 Code.*\.lnk$/.test(n)).map(n => [path.join(dir, n), fs.readFileSync(path.join(dir, n)).toString('base64')]))),
})
function untouched(when, before) {
  const after = t3State()
  for (const [part, name] of [['data', 'its data folder'], ['profile', 'its profile'], ['program', 'its program folder'], ['registry', 'its registry keys'], ['links', 'its links']]) {
    const found = differences(before[part], after[part])
    check(`${when}: ${name} did not change`, found.length === 0, found.slice(0, 12).join(', ') || `${Object.keys(before[part]).length} compared`)
  }
}

try {
  // ---- T3 Code, used and closed ----
  step('installing the official T3 Code and using it once')
  if (ownHome) regWrite('HKCU\\Environment', 'T3CODE_HOME', 'REG_SZ', t3Home)
  fs.mkdirSync(path.join(t3Home, 'userdata'), { recursive: true })
  fs.copyFileSync(seed, path.join(t3Home, 'userdata', 'statev2.sqlite'))
  fs.writeFileSync(path.join(t3Home, 'userdata', 'client-settings.json'), JSON.stringify({ settings: { onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
  const installed = setup(official)
  const t3Exe = path.join(T3.programs, fs.readdirSync(T3.programs).find(f => /^T3 Code.*\.exe$/.test(f)) ?? 'T3 Code.exe')
  check('the official T3 Code is installed', fs.existsSync(t3Exe), `${path.basename(t3Exe)}, ${installed.seconds} s`)
  start(t3Exe, 9401, t3Env)
  let t3 = await connect(9401, out)
  await until('T3 Code shows the thread', () => t3.js(hasThread(THREAD)))
  await t3.shot('1-t3.png')
  // Its first start also puts "t3" on PATH and claims t3code://.
  await wait(12_000)
  t3.close()
  await stop(T3.programs, t3Home)
  const before = t3State(), pathBefore = pathEntries()
  check('T3 Code left what this test looks at', Object.keys(before.data).length > 10 && Object.keys(before.profile).length > 10 && before.registry['Windows entry'] && linkCommand('t3code')?.includes(t3Exe), `${Object.keys(before.data).length} files, ${linkCommand('t3code')}`)
  info(`user PATH: ${pathBefore.join(';')}`)

  // ---- Void Code, fresh ----
  step('installing Void Code')
  const result = setup(ours, ['/S'], userEnv)
  check('Void Code installs next to it', fs.existsSync(places.ownExe) && fs.existsSync(t3Exe), `code ${result.code}, ${result.seconds} s`)
  check('two entries in Windows, each with its own id', windowsEntries().length === 2 && windowsEntries().some(e => e.guid === OWN_GUID && e.name.startsWith('Void Code')) && windowsEntries().some(e => e.guid === OLD_GUID && e.name.startsWith('T3 Code')), JSON.stringify(windowsEntries()))
  const link = shortcut(places.startLink)
  check('its Start menu link', same(link?.target, places.ownExe) && link.appId === APP_ID, JSON.stringify(link))
  untouched('after the setup', before)
  check('after the setup: PATH did not change', JSON.stringify(pathEntries()) === JSON.stringify(pathBefore), userPath().join(';'))

  step('starting Void Code for the first time')
  start(places.ownExe, 9402, userEnv)
  let app = await connect(9402, out)
  await until('Void Code\'s own data', () => fs.existsSync(path.join(OWN.home, 'userdata', 'statev2.sqlite')), 120_000)
  await until('Void Code\'s extension host', extensionHost, 120_000)
  await wait(12_000)
  await app.shot('2-void-fresh.png')
  check('it shows none of T3 Code\'s threads', await app.js(`!${hasThread(THREAD)}`) === true)
  check('it moved nothing', !fs.existsSync(places.moved) && !fs.existsSync(places.journal))
  check('its own profile', fs.existsSync(path.join(OWN.profile, 'Local State')))
  app.close()
  await stopVoid()
  untouched('after Void Code ran', before)
  check('after Void Code ran: PATH only gained its own folder', JSON.stringify(pathEntries().filter(e => !same(e, path.join(OWN.home, 'bin')))) === JSON.stringify(pathBefore), userPath().join(';'))
  check('two machine identities', fs.readFileSync(path.join(OWN.home, 'userdata', 'environment-id'), 'utf8') !== fs.readFileSync(path.join(t3Home, 'userdata', 'environment-id'), 'utf8'))
  if (ownHome) {
    check('T3CODE_HOME is still the user\'s', regTree('HKCU\\Environment').includes(t3Home) && !/VOIDCODE_HOME/.test(regTree('HKCU\\Environment')))
    check('nobody made a ~/.t3', !fs.existsSync(T3.home))
  }
  const command = inNewTerminal('void --version')
  check('void works in a new terminal', command.code === 0, `${command.code}: ${command.text}`)

  // ---- both ----
  step('running both at the same time')
  start(t3Exe, 9403, t3Env)
  t3 = await connect(9403, out)
  await until('T3 Code shows its thread again', () => t3.js(hasThread(THREAD)))
  start(places.ownExe, 9404, userEnv)
  app = await connect(9404, out)
  await until('Void Code next to the running T3 Code', extensionHost, 120_000)
  await wait(5000)
  check('both run', processesIn(T3.programs).length > 0 && processesIn(OWN.programs).length > 0)
  check('T3 Code still has its thread, Void Code still has none', await t3.js(hasThread(THREAD)) === true && await app.js(`!${hasThread(THREAD)}`) === true)
  check('each has its own name', await until('both wordmarks', async () => await app.js(`document.title.includes('Void Code') || !!document.querySelector('svg[aria-label="Void"]')`) && await t3.js(`!document.querySelector('svg[aria-label="Void"]')`), 20_000).catch(() => false))
  check('t3code:// stays T3 Code\'s, voidcode:// is Void Code\'s', linkCommand('t3code')?.includes(t3Exe) && linkCommand('voidcode')?.includes(places.ownExe), `${linkCommand('t3code')} | ${linkCommand('voidcode')}`)
  await t3.shot('3-t3-next-to-void.png')
  await app.shot('4-void-next-to-t3.png')
  t3.close()
  app.close()
} catch (error) {
  check('the test ran to its end', false, String(error?.stack ?? error).split('\n').slice(0, 4).join(' '))
} finally {
  saveEvidence(out)
  await stop(OWN.programs, OWN.home, T3.programs, t3Home).catch(error => info(error.message))
  await finish()
}
process.exit()
