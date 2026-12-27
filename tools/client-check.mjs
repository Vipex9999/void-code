// Connects the unmodified official client to a running Void Code (see host-windows.mjs), as a phone would: same
// pairing, same protocol, same client runtime. Needs the official standalone CLI and Microsoft Edge.
//   node tools/client-check.mjs <official t3.exe> <Void Code.exe> <Void Code's data folder> <void port> <out dir>
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { ask } from './lib/ask.mjs'

const [t3exe, voidExe, voidHome, voidPort, out] = process.argv.slice(2)
fs.mkdirSync(out, { recursive: true })
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-client-'))
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(T3CODE_|T3_|ELECTRON_|CLAUDE|ANTHROPIC|NODE_OPTIONS|VOID_|VOIDCODE_|CODEX_|GEMINI_)/i.test(k)))
const home = path.join(root, 'home')
fs.mkdirSync(path.join(root, 't3', 'userdata'), { recursive: true })
fs.mkdirSync(home, { recursive: true })
// Both programs run in a throwaway home. The official one is T3 Code and gets its folder as T3CODE_HOME; Void Code's
// command only the folder of the running copy, never the user's own.
const sandbox = { ...clean, USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'r'), LOCALAPPDATA: path.join(home, 'l'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'), T3CODE_TELEMETRY_ENABLED: 'false' }
const env = { ...sandbox, T3CODE_HOME: path.join(root, 't3') }
const port = 3791, dbg = 9377
const kids = []
const run = (exe, args, e = env) => { const c = spawn(exe, args, { env: e, stdio: ['ignore', 'pipe', 'pipe'] }); c.log = ''; for (const s of [c.stdout, c.stderr]) s.on('data', b => { c.log += b }); kids.push(c); return c }
const wait = ms => new Promise(r => setTimeout(r, ms))
const until = async (what, fn, ms = 60_000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(500)) { const v = await Promise.resolve().then(fn).catch(() => null); if (v) return v } throw new Error(`timeout: ${what}`) }
const pairing = (exe, pre, base, e) => JSON.parse(execFileSync(exe, [...pre, 'auth', 'pairing', 'create', '--base-dir', base, '--ttl', '30m', '--json'], { env: e, encoding: 'utf8' }).match(/\{[\s\S]*\}/)[0])
let cdp
try {
  const server = run(t3exe, ['serve', '--base-dir', path.join(root, 't3'), '--port', String(port), '--host', '127.0.0.1'])
  await until('official server', async () => (await ask(`http://127.0.0.1:${port}/.well-known/t3/environment`, {}, 10_000)).ok).catch(e => { throw new Error(`${e.message}\n${server.log.slice(-800)}`) })
  const own = pairing(t3exe, [], path.join(root, 't3'), env)
  const voidCode = pairing(voidExe, [path.join(path.dirname(voidExe), 'resources/server.asar/apps/server/dist/bin.mjs')], voidHome, { ...sandbox, VOIDCODE_HOME: path.resolve(voidHome), ELECTRON_RUN_AS_NODE: '1' })
  const ownToken = own.credential ?? own.token, voidToken = voidCode.credential ?? voidCode.token
  const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p))
  run(edge, ['--headless=new', `--remote-debugging-port=${dbg}`, `--user-data-dir=${path.join(root, 'edge')}`, '--window-size=1300,900', '--no-first-run', `http://127.0.0.1:${port}/pair#token=${ownToken}`], clean)
  const page = await until('browser', async () => (await ask(`http://127.0.0.1:${dbg}/json`, {}, 10_000)).body.find(t => t.type === 'page' && t.url.includes(String(port))))
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let id = 0; const waiting = new Map()
  ws.onmessage = m => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result) }
  cdp = (method, params = {}) => new Promise(r => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) })
  const js = async e => (await cdp('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }))?.result?.value
  const shot = async n => { const r = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(out, n), Buffer.from(r.data, 'base64')) }
  globalThis.shot = shot
  await wait(6000); await shot('1-own.png')
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/settings/connections` })
  await wait(4000)
  await wait(3000); await shot('2-settings.png')
  const click = re => js(`(() => { const e = [...document.querySelectorAll('button,[role=button],[role=menuitem],[role=tab]')].find(e => ${re}.test((e.getAttribute('aria-label') ?? '') + ' ' + e.textContent.trim())); e?.click(); return !!e })()`)
  console.log('add dialog:', await click('/Add environment/i'))
  await wait(2000); await shot('3-dialog.png')
  console.log('remote link tab:', await click('/^\\s*(Remote link|Pairing|Remote)/i'))
  await wait(1200)
  console.log('fields:', await js(`JSON.stringify([...document.querySelectorAll('input')].map(i => [i.placeholder, i.id, i.getAttribute('aria-label')]))`))
  const url = `http://127.0.0.1:${voidPort}/pair#token=${voidToken}`
  await js(`(() => { const i = document.querySelector('input[placeholder="backend.example.com"]'); i?.focus(); i?.select(); return !!i })()`)
  await cdp('Input.insertText', { text: url })
  await wait(1200); await shot('4-filled.png')
  console.log('submit:', await js(`(() => { const i = document.querySelector('input[placeholder="PAIRCODE"]'); const d = i?.closest('[role=dialog]') ?? i?.closest('form') ?? document; const b = [...d.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add environment'); b?.click(); return !!b })()`))
  await wait(5000); await shot('5-submitted.png')
  const ok = await until('thread of Void Code in the official client', () => js(`document.body.innerText.includes('Release launch check') || document.body.innerText.includes('Connected')`), 25_000).catch(() => false)
  await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await wait(1500); await shot('5-result.png')
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/` })
  const seen = await until('thread list', () => js(`document.body.innerText.includes('Release launch check')`), 30_000).catch(() => false)
  await js(`[...document.querySelectorAll('li[data-thread-item]')].find(e => e.textContent.includes('Release launch check'))?.querySelector('a,button,[role=button]')?.click()`)
  const message = await until('message', () => js(`document.body.innerText.includes('The release opens and shows this thread.')`), 20_000).catch(() => false)
  await shot('6-thread.png')
  console.log(JSON.stringify({ paired: !!ok, threadListed: !!seen, messageShown: !!message, updateNag: await js(`/update available|Version mismatch/i.test(document.body.innerText)`) }))
} catch (e) {
  console.log('FAILED', e.message)
  await globalThis.shot?.('failure.png').catch(() => {})
} finally {
  for (const k of kids) { try { execFileSync('taskkill', ['/PID', String(k.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {} }
  await wait(2000)
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 800 }) } catch {}
  process.exit()
}
