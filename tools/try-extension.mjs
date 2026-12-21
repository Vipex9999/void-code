// Runs an extension's whole setup for real, against throwaway Claude and Void Code folders.
//   node tools/try-extension.mjs <id> <work folder> [--like-me]
// --like-me copies this machine's installed original Token Optimizer (registry, marketplace, cache, a slice of
// its data) into the throwaway Claude folder first, to try the switch from the original.
// Nothing outside <work folder> changes, except programs the setup itself installs (Python via winget): the home
// folder (~/.codex, ~/.gemini, ~/.claude), Claude's and Void Code's folders are throwaway ones, the extension's
// services get their own ports (tools/lib/isolated-app.mjs), and the tripwire checks the real Void Code afterwards.
// AppData stays the real one, so Python and the Claude CLI are found where they are installed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { freePortBlock, realAppState, realAppChanges } from './lib/isolated-app.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const [id = 'token-optimizer', work = path.join(os.tmpdir(), 'void-try')] = process.argv.slice(2)
const likeMe = process.argv.includes('--like-me')
fs.rmSync(work, { recursive: true, force: true })
const claude = path.join(work, 'claude')
const voidHome = path.join(work, 'void')
fs.mkdirSync(claude, { recursive: true })
fs.mkdirSync(voidHome, { recursive: true })

if (likeMe) {
  const real = path.join(os.homedir(), '.claude')
  const key = 'token-optimizer@alexgreensh-token-optimizer'
  const registry = JSON.parse(fs.readFileSync(path.join(real, 'plugins', 'installed_plugins.json'), 'utf8'))
  const entry = registry.plugins[key][0]
  const cache = path.join(claude, 'plugins', 'cache', 'alexgreensh-token-optimizer', 'token-optimizer', entry.version)
  fs.cpSync(entry.installPath, cache, { recursive: true })
  fs.cpSync(path.join(real, 'plugins', 'marketplaces', 'alexgreensh-token-optimizer'), path.join(claude, 'plugins', 'marketplaces', 'alexgreensh-token-optimizer'), { recursive: true })
  fs.writeFileSync(path.join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { [key]: [{ ...entry, installPath: cache }] } }, null, 2))
  const known = JSON.parse(fs.readFileSync(path.join(real, 'plugins', 'known_marketplaces.json'), 'utf8'))
  fs.writeFileSync(path.join(claude, 'plugins', 'known_marketplaces.json'), JSON.stringify({ 'alexgreensh-token-optimizer': { ...known['alexgreensh-token-optimizer'], installLocation: path.join(claude, 'plugins', 'marketplaces', 'alexgreensh-token-optimizer') } }, null, 2))
  fs.writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { [key]: true } }, null, 2))
  const data = path.join(claude, 'plugins', 'data', 'token-optimizer-alexgreensh-token-optimizer')
  fs.mkdirSync(data, { recursive: true })
  fs.writeFileSync(path.join(data, 'marker-from-original.json'), '{"kept":true}')
}

const realBefore = realAppState()
const home = path.join(work, 'home')
fs.mkdirSync(home, { recursive: true })
for (const name of Object.keys(process.env)) if (/^(T3CODE_|VOID_|VOIDCODE_|GEMINI_)/i.test(name)) delete process.env[name]
process.env.USERPROFILE = home
process.env.HOME = home
process.env.CLAUDE_CONFIG_DIR = claude
process.env.VOIDCODE_HOME = voidHome
process.env.CODEX_HOME = path.join(home, '.codex')
process.env.GEMINI_CLI_HOME = home
process.env.VOID_PORT_BASE = String(await freePortBlock())
const { createHost } = await import('../void/extensions/host.mjs')
const featuresDir = path.join(ROOT, 'void', 'features')
const meta = { id, ...JSON.parse(fs.readFileSync(path.join(featuresDir, id, 'feature.json'), 'utf8')) }
// The extension host reads its folders as it loads; should it ever name another one, nothing runs.
const { paths } = await import('../void/extensions/runtime.mjs')
const outside = [paths.home, paths.void, paths.claude].filter(folder => !path.resolve(folder).startsWith(path.resolve(work) + path.sep))
if (outside.length) throw new Error(`not isolated: ${outside.join(', ')}`)
const host = createHost({ featuresDir, features: [meta] })
await host.load()

const show = (label, ext) => {
  console.log(`\n== ${label}: enabled=${ext.enabled} ready=${ext.ready}`)
  for (const c of ext.checks) console.log(`   [${c.state}] ${c.title.en}: ${c.detail?.en ?? ''}${c.action ? `  -> ${c.action}` : ''}${c.notes?.length ? `\n        ${c.notes.join('\n        ')}` : ''}`)
  console.log(`   actions: ${ext.actions.map(a => a.id).join(', ')}`)
  if (ext.operation) console.log(`   operation ${ext.operation.action}: ${ext.operation.phase} ${ext.operation.message?.en ?? ''}`)
}
const get = async () => (await host.handle('GET', `/v1/extensions/${id}`))[1].extension
const settle = async () => {
  for (;;) {
    const ext = await get()
    if (ext.operation?.phase !== 'running') return ext
    await new Promise(r => setTimeout(r, 200))
  }
}

show('before', await get())
console.log('\nswitch on before setup ->', (await host.handle('POST', `/v1/extensions/${id}/enabled`, { enabled: true }))[0])
await host.handle('POST', `/v1/extensions/${id}/actions/setup`)
const afterSetup = await settle()
console.log(`\n-- setup log --\n${afterSetup.operation.log.join('\n')}`)
show('after setup', afterSetup)
console.log('\nswitch on ->', (await host.handle('POST', `/v1/extensions/${id}/enabled`, { enabled: true }))[0])
show('on', await get())
console.log('\nswitch off ->', (await host.handle('POST', `/v1/extensions/${id}/enabled`, { enabled: false }))[0])
await host.handle('POST', `/v1/extensions/${id}/check`)
show('off', await get())
console.log('\nswitch on again ->', (await host.handle('POST', `/v1/extensions/${id}/enabled`, { enabled: true }))[0])
await host.handle('POST', `/v1/extensions/${id}/check`)
show('on again', await get())
if (likeMe) {
  const kept = path.join(claude, 'plugins', 'data', 'token-optimizer-void-code', 'marker-from-original.json')
  console.log(`\nhistory carried over: ${fs.existsSync(kept)}`)
}
const changed = realAppChanges(realBefore)
console.log(changed.length ? `\nTHE REAL VOID CODE CHANGED: ${changed.join(' | ')}` : '\nthe real Void Code is untouched')
process.exit(changed.length ? 1 : 0)
