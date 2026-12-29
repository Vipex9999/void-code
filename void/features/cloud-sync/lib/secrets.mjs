// Cloud Sync: the data key and the way into the cloud (app password, address) at rest on this PC.
//
// A store turns bytes into bytes only this account of this PC can read again, { name, protect(plain), unprotect(sealed) },
// both with promises. Windows has DPAPI, through Windows PowerShell 5.1 as in features/telegram/lib/secrets.mjs: Node
// has no way to it, and pwsh lacks ProtectedData. The bytes go over stdin and stdout, never on the command line. It takes
// 0.3 to 1 s, so callers keep the value in memory.
//
// Linux has the user's keyring (extensions/secrets/keyring.mjs), only in the app itself: a server without its window, such
// as one in a WSL, has none. There everything lies in the keyring, and the file only says so. Without a store Cloud Sync
// cannot be set up, and nothing is ever written unprotected.
//
// File: <data>/secrets.json = { "v": 1, "store": "dpapi", "blob": "<base64>" } or { "v": 1, "store": "keyring" }, whole or
// not at all. What is stored is the caller's: { vault: { id, dataKey, revision }, access }. No error of this module holds any of it, or what PowerShell said.
import { spawn as nodeSpawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ownLinux } from '../../../extensions/platform.mjs'
import { createKeyring } from '../../../extensions/secrets/keyring.mjs'

export const SECRETS_FILE = 'secrets.json'
/** Fixed and public: another program's blob, or that of another part of Void Code, does not open by accident. */
export const ENTROPY = 'void-code/cloud-sync/v1'
/** Our entry in the keyring of Linux. */
export const ACCOUNT = 'cloud-sync'
/** The user has just asked for it and sees the question for the password of the keyring. */
const UNLOCK_MS = 60_000
const TIMEOUT_MS = 15_000
const MAX_OUTPUT = 1024 * 1024

/**
 * code:
 *   unsupported_platform  no store for this system, or not in the app
 *   no_keyring            Linux: no keyring there, nothing was stored
 *   locked                Linux: the keyring is closed or still waits for the user; what is stored stays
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
 * @param {ReturnType<typeof createKeyring>|null} [options.keyring]  used where there is no store
 */
export function createSecrets({
  dir, platform = process.platform, electron = process.versions.electron, store = STORES[platform]?.(),
  keyring = !store && ownLinux({ platform, electron }) ? createKeyring({ account: ACCOUNT, loadMs: UNLOCK_MS }) : null,
}) {
  const file = path.join(dir, SECRETS_FILE)
  const none = () => new SecretsError('unsupported_platform', `there is no protected storage for ${platform} here`)
  const needed = () => store ?? (() => { throw none() })()

  async function write(doc) {
    await fs.promises.mkdir(dir, { recursive: true })
    const temporary = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`
    try {
      await fs.promises.writeFile(temporary, `${JSON.stringify(doc)}\n`, { mode: 0o600, flag: 'wx', flush: true })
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
  }

  return {
    file,
    /** "ready", "locked", "no_keyring" or "unsupported_platform". Asks for no password. */
    state: async () => store ? 'ready' : keyring ? keyring.status() : 'unsupported_platform',
    /** Throws when nothing could be stored here, before anything is changed for it. */
    async ready() {
      if (store) return
      if (!keyring) throw none()
      if (await keyring.status() === 'no_keyring') throw new SecretsError('no_keyring', 'no keyring answers on this computer')
    },
    /** Whether something is stored, without opening it. */
    exists: () => fs.existsSync(file),

    async save(value) {
      if (keyring) {
        // First the entry: a file that says there is one must not be alone.
        await keyring.save(value)
        return write({ v: 1, store: 'keyring' })
      }
      const { name, protect } = needed()
      const plain = Buffer.from(JSON.stringify(value), 'utf8')
      const blob = await protect(plain).finally(() => plain.fill(0))
      return write({ v: 1, store: name, blob: blob.toString('base64') })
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
      const { name, unprotect } = keyring ? { name: 'keyring' } : needed()
      let doc
      try {
        doc = JSON.parse(raw)
      } catch {}
      if (keyring && doc?.v === 1 && doc.store === name) {
        const value = await keyring.load({ ask: 'again' }).catch(error => { throw error.code === 'bad_entry' ? new SecretsError('bad_file', 'the stored access is damaged') : error })
        // The folder came from another computer, or the user deleted the entry.
        if (value === null) throw new SecretsError('decrypt_failed', 'the keyring has no entry of ours')
        return value
      }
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

    async remove() {
      // Without any keyring there is nothing to delete from. One that stays locked keeps both, and the user hears of it.
      if (keyring) await keyring.remove().catch(error => { if (error.code !== 'no_keyring') throw error })
      await fs.promises.rm(file, { force: true })
    },
  }
}
