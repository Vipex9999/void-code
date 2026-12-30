// The six pictures in the README's part "From a thought to a merged pull request": the windows of the web page (site/),
// photographed with a transparent ground. The titles and words below them come from the page too.
//
//   node tools/readme-scenes.mjs            takes the pictures again (needs Edge or Chrome; after a change in site/)
//   node tools/readme-scenes.mjs --text     only writes the words and the list of features into README.md
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { build } from '../site/build.mjs'
import { AREAS } from '../site/features.mjs'
import { chapters } from '../site/page.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DIR = 'assets/readme'
const en = text => text
const plain = text => text.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&')

const NIGHT = { id: 'night', title: 'Go to bed. It goes on.', text: 'Close the window and your agents keep working. Questions reach your phone on Telegram, tasks start on their own at night, and in the morning one message says what happened.', alt: 'The hours of a night beside a phone: at 22:19 a thread asks on Telegram whether it may run a command' }
const ALT = {
  start: 'A new thread in Void Code: one task goes to Opus, GPT and Gemini at once, each with its own worktree',
  plan: 'An agent proposes a plan in four steps, and the answer changes one of them',
  diff: 'The diff of a turn, with a comment on one of its lines',
  run: 'The running shop in the browser inside Void Code, one element of it picked, and the tests in the terminal',
  ship: 'A pull request in Void Code: every check is green after the agent fixed one, and it can be merged',
}
export const scenes = () => [...chapters(en).map(c => ({ id: c.id, title: plain(c.title), text: plain(c.text[0]), alt: ALT[c.id] })), NIGHT]

const swap = (readme, name, inside) => {
  const pattern = new RegExp(`(<!-- ${name}:start[^>]*-->\\n)[\\s\\S]*?(<!-- ${name}:end -->)`)
  if (!pattern.test(readme)) throw new Error(`README.md: the markers "${name}" are missing`)
  return readme.replace(pattern, (_, start, end) => `${start}${inside}\n${end}`)
}
const cell = s => `<td width="50%" valign="top">
<img src="${DIR}/scene-${s.id}.webp" alt="${s.alt}" width="100%" />
<h3>${s.title}</h3>
<p>${s.text}</p>
</td>`
/** The README with the words of the page: the six scenes, and everything the app can do. */
export function withPage(readme) {
  const all = scenes(), rows = []
  for (let i = 0; i < all.length; i += 2) rows.push(`<tr>\n${all.slice(i, i + 2).map(cell).join('\n')}\n</tr>`)
  // Inside a sentence a title starts small, a name (Cloud Sync, Android) does not.
  const small = title => /^\S+ [A-Z]|^(Android|Webhooks|Workflows)/.test(title) ? title : title[0].toLowerCase() + title.slice(1)
  const list = AREAS(en).map(area => `<details>
<summary><strong>${area.name}</strong>: ${area.items.filter(f => !f.t.includes(',')).slice(0, 4).map(f => small(f.t)).join(', ')} and ${area.items.length - 4} more</summary>

${area.items.map(f => `- **${f.t}${f.beta ? ' (beta)' : ''}.** ${f.d}`).join('\n')}

</details>`).join('\n')
  return swap(swap(readme, 'scenes', `<table>\n${rows.join('\n')}\n</table>`), 'everything', `\n${list}\n`)
}

/** Runs in the page: leaves one window on it, in the state asked for. */
function stage(id) {
  const show = (part, state) => { for (const el of document.querySelectorAll(`[data-of="${part}"]`)) el.hidden = !el.dataset.when.split(' ').includes(state) }
  document.documentElement.className = ''
  document.documentElement.style.cssText = 'background:none;overflow:hidden'
  const box = document.createElement('div')
  if (id === 'night') {
    box.className = 'app'
    const hours = [...document.querySelectorAll('.hours li')].map(li => [li.querySelector('time').textContent, li.querySelector('h3').textContent])
    box.innerHTML = `<div class="shot-hours">${hours.map(([time, title], i) => `<p${i === 1 ? ' class="on"' : ''}><time>${time}</time>${title}</p>`).join('')}</div>`
    const phone = document.querySelector('.phone')
    for (const card of phone.querySelectorAll('[data-from]')) card.hidden = !['close', 'ask'].includes(card.dataset.from)
    phone.querySelector('[data-clock]').textContent = hours[1][0]
    box.append(phone)
  } else {
    show('scene', id)
    show('checks', 'green')
    const app = document.querySelector('.app-scenes')
    app.style.cssText = 'position:static;height:100%;border:0;border-radius:0'
    box.className = 'app'
    box.append(app)
  }
  box.style.cssText = 'position:fixed;left:8px;top:8px;width:640px;height:576px;margin:0'
  const style = document.createElement('style')
  style.textContent = `*,*::before,*::after{animation:none!important}
    .shot-hours{position:absolute;left:2rem;top:0;bottom:0;width:17rem;display:flex;flex-direction:column;justify-content:center;gap:1.05rem;font:500 1.06rem/1.35 Archivo;color:#8f8f98}
    .shot-hours p{display:grid;grid-template-columns:3.6rem 1fr}.shot-hours time{color:#a3783b}.shot-hours .on{color:#fff}.shot-hours .on time{color:#e0a74e}
    .phone{position:absolute!important;right:1.5rem;top:1.1rem!important;width:19rem;height:36.5rem!important;zoom:.94}
    .scene-start{justify-content:center}`
  document.head.append(style)
  document.body.style.cssText = 'background:none'
  document.body.replaceChildren(box)
}

async function photograph() {
  const programs = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']].filter(Boolean).flatMap(p => [`${p}/Microsoft/Edge/Application/msedge.exe`, `${p}/Google/Chrome/Application/chrome.exe`])
  const browser = [...programs, '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file))
  if (!browser) throw new Error('Edge or Chrome is needed')
  const files = build()
  const server = http.createServer((request, response) => {
    const name = decodeURI(request.url.split('?')[0]).slice(1) || 'index.html'
    const body = files[name] ?? (fs.existsSync(path.join(ROOT, 'site', name)) ? fs.readFileSync(path.join(ROOT, 'site', name)) : null)
    response.writeHead(body ? 200 : 404, { 'content-type': name.endsWith('.html') ? 'text/html; charset=utf-8' : name.endsWith('.css') ? 'text/css' : name.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' })
    response.end(body)
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'void-scenes-'))
  const child = spawn(browser, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const port = await new Promise((done, fail) => {
    child.stderr.on('data', text => { const found = /127\.0\.0\.1:(\d+)/.exec(text); if (found) done(found[1]) })
    child.on('exit', () => fail(new Error('the browser closed')))
  })
  const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page')
  const socket = new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise(done => { socket.onopen = done })
  let count = 0
  const open = new Map()
  socket.onmessage = message => { const { id, result, error } = JSON.parse(message.data); if (id) { open.get(id)(result ?? error); open.delete(id) } }
  const call = (method, params = {}) => new Promise(done => { open.set(++count, done); socket.send(JSON.stringify({ id: count, method, params })) })
  const wait = ms => new Promise(done => setTimeout(done, ms))
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false })
  await call('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
  for (const { id } of scenes()) {
    await call('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` })
    await wait(700)
    const done = await call('Runtime.evaluate', { expression: `document.fonts.ready.then(() => { (${stage})(${JSON.stringify(id)}) })`, awaitPromise: true })
    if (done.exceptionDetails) throw new Error(done.exceptionDetails.exception.description)
    await wait(400)
    const { data } = await call('Page.captureScreenshot', { format: 'png', clip: { x: 7, y: 7, width: 642, height: 578, scale: 1 } })
    const png = path.join(profile, `${id}.png`), webp = path.join(ROOT, DIR, `scene-${id}.webp`)
    fs.writeFileSync(png, Buffer.from(data, 'base64'))
    const made = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', png, '-c:v', 'libwebp', '-quality', '88', webp], { encoding: 'utf8' })
    if (made.status !== 0) throw new Error(made.stderr || 'ffmpeg is needed')
    console.log(path.relative(ROOT, webp), fs.statSync(webp).size)
  }
  await call('Browser.close')
  server.close()
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv.includes('--text')) await photograph()
  const file = path.join(ROOT, 'README.md')
  fs.writeFileSync(file, withPage(fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n')))
  process.exit()
}
