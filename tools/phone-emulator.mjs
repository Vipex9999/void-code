// Installs the finished phone app on an Android emulator and uses it, in English and in German: start picture, pairing
// page, pairing with a real server, the page about the app. Fails when the app crashes, shows a wrong language, or asks
// for a server of T3 Code's that it has no business with. Only for GitHub's machines: it creates an emulator of its own.
//   node tools/phone-emulator.mjs <apk> --id <package> --out <dir> [--cli <void command>] [--only start] [--api 35]
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ask } from './lib/ask.mjs'
import { isThrowaway } from './lib/throwaway.mjs'

const wait = ms => new Promise(r => setTimeout(r, ms))

/** Texts per language: what a person looks for on each screen. */
export const WORDS = {
  en: { locale: 'en-US', night: 'no', welcome: /^Welcome to Void\sCode/, connect: /^Connect to your computer$/, address: /^Address$/, code: /^(?:Code|Pairing code)$/, add: /^Add environment$/, legal: /^Unofficial app$/ },
  de: { locale: 'de-DE', night: 'yes', welcome: /^Willkommen bei Void\sCode/, connect: /^Mit deinem Computer verbinden$/, address: /^Adresse$/, code: /^(?:Code|Kopplungscode)$/, add: /^Umgebung hinzufügen$/, legal: /^Inoffizielle App$/ },
}

const unescape = s => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).replace(/&(lt|gt|quot|apos|amp);/g, (_, n) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n])

/** What is on the screen, from Android's own description of it (the one a screen reader uses). */
export function readScreen(xml) {
  return [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(([, raw]) => {
    const a = Object.fromEntries([...raw.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], unescape(m[2])]))
    const [x1, y1, x2, y2] = (a.bounds?.match(/-?\d+/g) ?? [0, 0, 0, 0]).map(Number)
    return { text: a.text ?? '', label: a['content-desc'] ?? '', hint: a.hint ?? '', type: a.class ?? '', app: a.package ?? '', clickable: a.clickable === 'true', enabled: a.enabled !== 'false', x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2), shown: x2 > x1 && y2 > y1 }
  })
}
export const find = (nodes, pattern, type) => nodes.filter(n => n.shown && (!type || n.type.endsWith(type)) && [n.text, n.label, n.hint].some(s => pattern.test(s))).sort((a, b) => b.clickable - a.clickable)[0]

/** Every name the phone asked a name server for, from a tcpdump file. */
export function hostsInCapture(buf) {
  const hosts = new Set()
  if (buf.length < 24) return hosts
  const little = buf.readUInt32LE(0) === 0xa1b2c3d4 || buf.readUInt32LE(0) === 0xa1b23c4d
  const u32 = at => little ? buf.readUInt32LE(at) : buf.readUInt32BE(at)
  const start = { 1: 14, 113: 16, 276: 20 }[u32(20)] ?? 0
  for (let at = 24; at + 16 <= buf.length;) {
    const size = u32(at + 8), packet = buf.subarray(at + 16 + start, at + 16 + size)
    at += 16 + size
    if (packet.length < 48) continue
    const version = packet[0] >> 4
    const head = version === 4 ? (packet[0] & 15) * 4 : version === 6 ? 40 : 0
    if (!head || packet[version === 4 ? 9 : 6] !== 17 || packet.length < head + 20 || packet.readUInt16BE(head + 2) !== 53) continue
    const labels = []
    for (let i = head + 20; i < packet.length && packet[i]; i += packet[i] + 1) labels.push(packet.toString('latin1', i + 1, i + 1 + packet[i]))
    if (labels.length) hosts.add(labels.join('.').toLowerCase())
  }
  return hosts
}

/** What stopped the app's JavaScript before it could show anything, from Android's log. */
export const brokenStart = log => log.match(/ReactNativeJS: \[runtime not ready\]: (.{0,300})/)?.[1] ?? ''

// T3 Connect is T3's service and part of the app: its sign-in (Clerk) and its relay answer under these names.
const T3_CONNECT = /^clerk\.t3\.codes$|^relay\.t3\.codes$/
/** Servers the app must never ask: T3 Code's updates, its reports, its website, its Expo project. */
export const wrongHosts = hosts => [...hosts].filter(h => /(^|\.)(?:expo\.dev|expo\.io|exp\.host|t3\.codes|t3\.gg|t3\.chat|pingdotgg\.\w+|sentry\.io|axiom\.co)$|t3tools/.test(h) && !T3_CONNECT.test(h))

function main() {
  if (!isThrowaway()) throw new Error('Only for GitHub Actions: it creates an emulator and starts a server.')
  const args = process.argv.slice(2)
  const option = (name, or) => { const i = args.indexOf(`--${name}`); return i < 0 ? or : args[i + 1] }
  const apk = path.resolve(args[0]), id = option('id'), out = path.resolve(option('out')), cli = option('cli'), only = option('only'), api = option('api', '35')
  fs.mkdirSync(out, { recursive: true })
  const sdk = process.env.ANDROID_HOME, home = path.join(process.env.RUNNER_TEMP, 'phone')
  fs.mkdirSync(home, { recursive: true })
  const env = { ...process.env, ANDROID_AVD_HOME: path.join(home, 'avd'), ANDROID_SDK_ROOT: sdk }
  fs.mkdirSync(env.ANDROID_AVD_HOME, { recursive: true })
  const bin = name => [`cmdline-tools/latest/bin/${name}`, `platform-tools/${name}`, `emulator/${name}`].map(p => path.join(sdk, p)).find(p => fs.existsSync(p)) ?? name
  const adb = (...a) => execFileSync(bin('adb'), a, { env, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 180_000 })
  const shell = line => adb('shell', line)
  const quietly = fn => { try { return fn() } catch { return '' } }
  const until = async (what, fn, ms = 60_000) => {
    let last
    for (const end = Date.now() + ms; Date.now() < end; await wait(1000)) { try { const v = await fn(); if (v) return v } catch (e) { last = e } }
    throw new Error(`waited ${Math.round(ms / 1000)} s for ${what}${last ? `: ${String(last.message).slice(0, 300)}` : ''}`)
  }
  const results = []
  const check = (what, ok, more = '') => { results.push(ok); console.log(`${ok ? 'ok   ' : 'WRONG'} ${what}${more ? `: ${more}` : ''}`) }
  const kids = []
  const local = path.join(home, 'net.pcap')

  const screen = () => {
    shell('uiautomator dump /sdcard/ui.xml')
    return readScreen(adb('exec-out', 'cat', '/sdcard/ui.xml'))
  }
  const see = (pattern, ms, type) => until(String(pattern), () => {
    const nodes = screen()
    // An emulator without a graphics card is slow, and Android says so about its own programs. Not our app's fault.
    const slow = find(nodes, /^(Wait|Warten)$/)
    if (slow && !nodes.some(n => n.app === id)) { shell(`input tap ${slow.x} ${slow.y}`); return null }
    return find(nodes, pattern, type)
  }, ms)
  const tap = async (pattern, type) => { const n = await see(pattern, 45_000, type); shell(`input tap ${n.x} ${n.y}`); return n }
  const shot = async name => {
    await wait(2500)
    fs.writeFileSync(path.join(out, `${name}.png`), execFileSync(bin('adb'), ['exec-out', 'screencap', '-p'], { env, maxBuffer: 1 << 28 }))
  }
  const ready = () => until('Android', () => shell('getprop sys.boot_completed').trim() === '1' && shell('pm path android').includes('package:') && /mCurrentFocus=Window/.test(shell('dumpsys window')), 420_000)
  const alive = () => quietly(() => shell(`pidof ${id}`)).trim()

  async function run() {
    const image = `system-images;android-${api};google_apis;x86_64`
    execFileSync('bash', ['-c', `yes | "${bin('sdkmanager')}" --install "${image}" "platform-tools" "emulator" > "${home}/sdk.log" 2>&1`], { env, timeout: 900_000 })
    execFileSync('bash', ['-c', `echo no | "${bin('avdmanager')}" create avd --force -n phone -k "${image}" -d pixel_7`], { env, stdio: 'inherit' })
    const log = fs.openSync(path.join(home, 'emulator.log'), 'w')
    kids.push(spawn(bin('emulator'), ['-avd', 'phone', '-no-window', '-no-audio', '-no-snapshot', '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-memory', '4096', '-cores', '4', '-camera-back', 'emulated'], { env, stdio: ['ignore', log, log] }))
    adb('wait-for-device')
    await ready()
    // The connection may still drop once right after the start.
    await until('root', () => { adb('root'); return true }); await wait(3000); adb('wait-for-device')
    await until('root', () => shell('id -u').trim() === '0')
    for (const s of ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale']) shell(`settings put global ${s} 0`)
    // Names are asked for in the open, so they can be read along.
    shell('settings put global private_dns_mode off')
    console.log(`Android ${shell('getprop ro.build.version.release').trim()}, runs ${shell('getprop ro.product.cpu.abilist').trim()}`)

    const capture = spawn(bin('adb'), ['shell', 'tcpdump -i any -U -s 0 -w /data/local/tmp/net.pcap udp port 53'], { env, stdio: 'ignore' })
    kids.push(capture)
    adb('install', '-r', apk)
    check('installed', shell(`pm path ${id}`).includes('package:'))
    // Machine code for a phone, translated: React Native's loader looks only for the emulator's own kind inside the file,
    // so the libraries are laid beside it, where older phones have them anyway.
    if (/primaryCpuAbi=arm64-v8a/.test(shell(`dumpsys package ${id}`))) {
      const dir = path.posix.dirname(shell(`pm path ${id}`).trim().split('\n')[0].replace('package:', ''))
      shell(`cd /data/local/tmp && rm -rf libs && mkdir libs && unzip -q '${dir}/base.apk' 'lib/arm64-v8a/*' -d libs && mkdir -p '${dir}/lib/arm64' && cp libs/lib/arm64-v8a/* '${dir}/lib/arm64/' && chmod -R 755 '${dir}/lib' && chown -R system:system '${dir}/lib' && restorecon -R '${dir}/lib' && rm -rf libs`)
    }

    let server
    // The phone's own screens are looked at even when this server does not come up.
    if (cli && only !== 'start') try {
      const base = path.join(home, 'server'), project = path.join(home, 'example-project')
      fs.mkdirSync(project, { recursive: true })
      const clean = { PATH: process.env.PATH, HOME: path.join(home, 'home'), T3CODE_TELEMETRY_ENABLED: 'false' }
      fs.mkdirSync(clean.HOME, { recursive: true })
      const serverLog = fs.openSync(path.join(home, 'server.log'), 'w')
      kids.push(spawn(cli, ['serve', '--base-dir', base, '--port', '3791', '--host', '127.0.0.1', project], { cwd: project, env: clean, stdio: ['ignore', serverLog, serverLog] }))
      await until('the server', async () => (await ask('http://127.0.0.1:3791/.well-known/t3/environment', {}, 5000)).ok, 90_000)
      // Something to see on the phone once it is paired.
      quietly(() => execFileSync(cli, ['project', 'add', project, '--base-dir', base, '--title', 'Example project'], { env: clean, stdio: 'ignore', timeout: 60_000 }))
      server = { address: 'http://10.0.2.2:3791', code() { const made = JSON.parse(execFileSync(cli, ['auth', 'pairing', 'create', '--base-dir', base, '--json'], { env: clean, encoding: 'utf8' }).match(/\{[\s\S]*\}/)[0]); return made.credential ?? made.token } }
      check('a server to pair with', true)
    } catch (e) { check('a server to pair with', false, e.message) }

    for (const [language, words] of Object.entries(WORDS)) {
      if (shell('getprop persist.sys.locale').trim() !== words.locale) {
        shell(`setprop persist.sys.locale ${words.locale}; stop; sleep 3; start`)
        await wait(15_000)
        await ready()
      }
      // One language in each of the phone's two looks.
      shell(`cmd uimode night ${words.night}`)
      quietly(() => shell('logcat -b all -c'))
      shell(`pm clear ${id}`)
      shell('input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard')
      // Android still refuses this for a while when it is not quite up ("Pixel is starting").
      await until('Android to open an app', () => { shell(`monkey -p ${id} -c android.intent.category.LAUNCHER 1 2>&1`); return true }, 180_000)
      const began = Date.now()
      const step = async (name, fn) => {
        try { await fn(); check(`${language}: ${name}`, true) } catch (e) {
          check(`${language}: ${name}`, false, String(e.message).slice(0, 400))
          await shot(`${language}-wrong-${name.replace(/\W+/g, '-')}`).catch(() => {})
          quietly(() => fs.writeFileSync(path.join(out, `${language}-wrong-${name.replace(/\W+/g, '-')}.txt`), screen().filter(n => n.text || n.label || n.hint).map(n => `${n.type} | ${n.text} | ${n.label} | ${n.hint}`).join('\n')))
        }
      }
      await step('start picture', async () => { await see(words.welcome, 180_000); console.log(`      up after ${Math.round((Date.now() - began) / 1000)} s`); await shot(`${language}-1-start`) })
      if (only !== 'start' && results.at(-1)) {
        await step('pairing page', async () => { await tap(words.connect); await see(words.address, 45_000); await shot(`${language}-2-pairing`) })
        if (server) await step('pairing with a server', async () => {
          const type = async (label, text) => {
            // The field, not the word beside it: both carry the same name.
            await tap(label, 'EditText'); await wait(800)
            shell(`input text '${text}'`); await wait(1500)
            if (!find(screen(), new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'EditText')) throw new Error('the field did not take the text')
          }
          await type(words.address, server.address)
          await type(words.code, server.code())
          await tap(words.add)
          await until('the paired computer', () => { const nodes = screen(); return !find(nodes, words.address, 'EditText') && !find(nodes, words.welcome) && nodes.some(n => n.app === id && (n.text || n.label)) }, 60_000)
          await wait(4000)
          await shot(`${language}-3-paired`)
        })
        await step('voidcode:// opens the page about the app', async () => {
          shell(`am start -a android.intent.action.VIEW -d voidcode://settings/legal ${id}`)
          await see(words.legal, 45_000); await shot(`${language}-4-about`)
        })
      }
      check(`${language}: still running`, Boolean(alive()))
      const crash = quietly(() => shell('logcat -b crash -d')).split('\n').filter(l => /\S/.test(l) && !/^-+ beginning/.test(l))
      const app = quietly(() => shell('logcat -d'))
      // An app whose code stops at the start keeps running, as an empty white screen.
      const stopped = brokenStart(app)
      check(`${language}: its code started`, !stopped, stopped)
      fs.writeFileSync(path.join(out, `${language}-log.txt`), app.split('\n').filter(l => /ReactNative|expo|hermes|AndroidRuntime|voidcode/i.test(l)).slice(-1500).join('\n'))
      check(`${language}: no crash`, !crash.some(l => l.includes(id)) && !new RegExp(`ANR in ${id.replaceAll('.', '\\.')}`).test(app) && !/FATAL EXCEPTION[\s\S]{0,200}voidcode/.test(app), crash.filter(l => /Process:|Error|Exception|signal/.test(l)).slice(0, 4).join(' / '))
    }
    if (only !== 'start') {
      shell('input keyevent KEYCODE_HOME'); await wait(1500)
      shell('input swipe 540 1900 540 500 250'); await shot('de-5-app-list')
    }
    shell('pkill -INT tcpdump || true'); await wait(1500)
    adb('pull', '/data/local/tmp/net.pcap', local)
    const hosts = hostsInCapture(fs.readFileSync(local))
    console.log(`Names the phone asked for (all apps on it): ${[...hosts].sort().join(', ') || 'none'}`)
    fs.writeFileSync(path.join(out, 'names-asked.txt'), `${[...hosts].sort().join('\n')}\n`)
    check('the capture saw something', hosts.size > 0)
    check('never asked for a server of T3 Code\'s beyond T3 Connect', wrongHosts(hosts).length === 0, wrongHosts(hosts).join(', '))
  }

  return run().catch(async e => {
    check('the run', false, e.stack)
    await shot('failure').catch(() => {})
  }).finally(() => {
    for (const f of ['server.log', 'emulator.log']) quietly(() => console.log(`--- ${f}\n${fs.readFileSync(path.join(home, f), 'utf8').replace(/token=[\w-]+/g, 'token=...').slice(-2500)}`))
    quietly(() => adb('emu', 'kill'))
    for (const k of kids) k.kill('SIGKILL')
    const wrong = results.filter(ok => !ok).length
    console.log(`${results.length - wrong} of ${results.length} checks right`)
    process.exit(wrong || !results.length ? 1 : 0)
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
