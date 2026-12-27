// Cloud Sync: the data key and the way into the cloud (app password, address) at rest on this PC.
//
// A store turns bytes into bytes only this account of this PC can read again, { name, protect(plain), unprotect(sealed) },
// both with promises. Windows has DPAPI, through Windows PowerShell 5.1 as in features/telegram/lib/secrets.mjs: Node
// has no way to it, and pwsh lacks ProtectedData. The bytes go over stdin and stdout, never on the command line. It takes
// 0.3 to 1 s, so callers keep the value in memory. Another system gets its own store in STORES; without one Cloud Sync
// cannot be set up there, and nothing is ever written unprotected.
//
// File: <data>/secrets.json = { "v": 1, "store": "dpapi", "blob": "<base64>" }, whole or not at all. What is in it is the
// caller's: { vault: { id, dataKey, revision }, access }. No error of this module holds any of it, or what PowerShell said.
import { spawn as nodeSpawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const SECRETS_FILE = 'secrets.json'
/** Fixed and public: another program's blob, or that of another part of Void Code, does not open by accident. */
export const ENTROPY = 'void-code/cloud-sync/v1'
const TIMEOUT_MS = 15_000
const MAX_OUTPUT = 1024 * 1024

/**
 * code:
 *   unsupported_platform  no store for this system yet
 *   no_powershell         powershell.exe could not be started
 *   blocked               PowerShell runs, but may not use the protection (company rules)
 *   decrypt_failed        from another Windows account or PC, or damaged: connect the cloud once more
 *   timeout               no answer in time
 *   bad_file              the file is not ours or damaged: the same
 *   failed                anything else
 */
export class SecretsError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'SecretsError'
    this.code = code
  }
}

const script = action => "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
  '$d=[Convert]::FromBase64String([Console]::In.ReadToEnd());' +
  `$e=[Text.Encoding]::UTF8.GetBytes('${ENTROPY}');` +
  `$o=[Security.Cryptography.ProtectedData]::${action}($d,$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);` +
  '[Console]::Out.Write([Convert]::ToBase64String($o))'

/** By its full path: a powershell.exe that lies earlier on PATH must not get the key. */
function powershellPath(env) {
  const root = env.SystemRoot ?? env.windir ?? 'C:\\Windows'
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/** Why PowerShell failed. Only a code comes out of it: its text may repeat what it was given. */
const reasonOf = stderr => /CryptographicException|Key not valid|The data is invalid|Schl[üu]ssel.*ung[üu]ltig|Die Daten sind ung[üu]ltig/i.test(stderr) ? 'decrypt_failed'
  : /language mode|ConstrainedLanguage|Add-Type|Cannot invoke method|AppLocker|blocked by group policy|PSSecurityException/i.test(stderr) ? 'blocked' : 'failed'

export function createDpapi({ spawn = nodeSpawn, powershell = powershellPath(process.env), timeoutMs = TIMEOUT_MS } = {}) {
  const run = (action, input) => new Promise((resolve, reject) => {
    let settled = false, stderr = '', size = 0
    const out = []
    const end = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    }
    const child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script(action)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const timer = setTimeout(() => {
      child.kill()
      end(new SecretsError('timeout', 'Windows PowerShell did not answer in time'))
    }, timeoutMs)
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size <= MAX_OUTPUT) out.push(chunk)
    })
    child.stderr.on('data', chunk => { if (stderr.length < 8192) stderr += chunk })
    child.on('error', error => end(new SecretsError(error?.code === 'ENOENT' ? 'no_powershell' : 'failed', 'Windows PowerShell could not be started')))
    child.on('close', code => {
      const text = Buffer.concat(out).toString('latin1').trim()
      if (code !== 0) end(new SecretsError(reasonOf(stderr), `the protection of Windows failed (${action}, exit ${code})`))
      else if (size > MAX_OUTPUT || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) end(new SecretsError('failed', `the protection of Windows gave nothing usable (${action})`))
      else end(null, Buffer.from(text, 'base64'))
    })
    // One that ends before it has read everything: the close above says why.
    child.stdin.on('error', () => {})
    child.stdin.end(input.toString('base64'), 'latin1')
  })
  return { name: 'dpapi', protect: plain => run('Protect', plain), unprotect: sealed => run('Unprotect', sealed) }
}

/** Node's name of the system → its store. */
export const STORES = { win32: createDpapi }

/**
 * @param {object} options
 * @param {string} options.dir  the extension's data folder
 * @param {{ name: string, protect: (plain: Buffer) => Promise<Buffer>, unprotect: (sealed: Buffer) => Promise<Buffer> }} [options.store]
 */
export function createSecrets({ dir, platform = process.platform, store = STORES[platform]?.() }) {
  const file = path.join(dir, SECRETS_FILE)
  const needed = () => store ?? (() => { throw new SecretsError('unsupported_platform', `there is no protected storage for ${platform} yet`) })()
  return {
    file,
    /** Whether something is stored, without opening it. */
    exists: () => fs.existsSync(file),

    async save(value) {
      const { name, protect } = needed()
      const plain = Buffer.from(JSON.stringify(value), 'utf8')
      const blob = await protect(plain).finally(() => plain.fill(0))
      await fs.promises.mkdir(dir, { recursive: true })
      const temporary = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`
      try {
        await fs.promises.writeFile(temporary, `${JSON.stringify({ v: 1, store: name, blob: blob.toString('base64') })}\n`, { mode: 0o600, flag: 'wx', flush: true })
        for (let attempt = 1; ; attempt++) {
          try {
            await fs.promises.rename(temporary, file)
            return
          } catch (error) {
            // A virus scanner holds the old file open for a moment.
            if (attempt === 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
            await delay(50 * attempt)
          }
        }
      } finally {
        await fs.promises.rm(temporary, { force: true }).catch(() => {})
      }
    },

    /** The stored value, or null when nothing is. */
    async load() {
      let raw
      try {
        raw = await fs.promises.readFile(file, 'utf8')
      } catch (error) {
        if (error.code === 'ENOENT') return null
        throw new SecretsError('bad_file', `the stored access cannot be read (${error.code})`)
      }
      const { name, unprotect } = needed()
      let doc
      try {
        doc = JSON.parse(raw)
      } catch {}
      if (doc?.v !== 1 || doc.store !== name || typeof doc.blob !== 'string') throw new SecretsError('bad_file', 'the stored access is damaged')
      const plain = await unprotect(Buffer.from(doc.blob, 'base64'))
      try {
        return JSON.parse(plain.toString('utf8'))
      } catch {
        throw new SecretsError('decrypt_failed', 'the stored access holds something else')
      } finally {
        plain.fill(0)
      }
    },

    remove: () => fs.promises.rm(file, { force: true }),
  }
}
