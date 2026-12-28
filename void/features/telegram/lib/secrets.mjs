// The bot token at rest: Windows DPAPI (CurrentUser scope), through a Windows PowerShell 5.1 child process.
//
// Why PowerShell: Node has no DPAPI binding and Void Code adds no native modules. T3 already decrypts Chromium keys
// this way (ChromiumKeys.ts). It must be Windows PowerShell 5.1, not pwsh: System.Security.Cryptography.
// ProtectedData ships with .NET Framework. Data goes over stdin/stdout as base64, never on the command line, so it
// never shows in a process list. Each call costs 0.3–1 s, so callers do it in the background, never inside the
// extension's start(), and keep the decrypted value in memory.
//
// File: <data>/secret.dpapi = { "v": 1, "blob": "<base64>" }, written to a temp file, flushed, then renamed over
// the old one, so a crash never leaves half a secret. The plaintext is the caller's JSON ({ botToken, installSecret,
// pinHash? }); this module never looks inside it and never logs or reports it.
//
// Void Code's own app on Linux keeps the same value in the user's keyring instead (extensions/secrets/keyring.mjs), and
// no file. createSecrets picks the right one; load, save, remove and status are the same on both.
import nodeFs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn as nodeSpawn } from 'node:child_process'
import { ownLinux } from '../../../extensions/platform.mjs'
import { createKeyring } from '../../../extensions/secrets/keyring.mjs'

export const SECRET_FILE = 'secret.dpapi'
/** Fixed and public: it binds blobs to this purpose (another program's DPAPI call cannot unwrap them by accident). */
export const ENTROPY = 'void-code/telegram/v1'
export const DEFAULT_TIMEOUT_MS = 15_000
const MAX_OUTPUT = 1024 * 1024

/**
 * code:
 *   unsupported_platform  not Windows
 *   no_powershell         powershell.exe could not be started
 *   blocked               PowerShell runs but may not load System.Security (Constrained Language Mode, AppLocker)
 *   decrypt_failed        blob from another Windows user or PC, or damaged
 *   timeout               no answer within the time limit
 *   bad_file              secret.dpapi is not ours / not readable as JSON
 *   failed                anything else
 */
export class SecretsError extends Error {
  /** @param {string} code @param {string} message @param {{ cause?: unknown }} [opts] */
  constructor(code, message, opts) {
    super(message, opts)
    this.name = 'SecretsError'
    this.code = code
  }
}

/** The name of the entry in the keyring (Linux). */
export const KEYRING_ACCOUNT = 'telegram-remote'

/** The token's store for this system. `keyring`: more for createKeyring, for the tests. */
export function createSecrets({ keyring, electron = process.versions.electron, ...deps } = {}) {
  return ownLinux({ platform: deps.platform ?? process.platform, electron }) ? createKeyring({ account: KEYRING_ACCOUNT, ...keyring }) : createDpapiSecrets(deps)
}

/** The script, built from constants only: nothing user-controlled is ever spliced into the command line. */
export function powershellScript(op) {
  if (op !== 'Protect' && op !== 'Unprotect') throw new Error('powershellScript: op must be Protect or Unprotect')
  return "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    '$d=[Convert]::FromBase64String([Console]::In.ReadToEnd());' +
    `$e=[Text.Encoding]::UTF8.GetBytes('${ENTROPY}');` +
    `$o=[Security.Cryptography.ProtectedData]::${op}($d,$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);` +
    '[Console]::Out.Write([Convert]::ToBase64String($o))'
}

/** Windows PowerShell 5.1 by full path (a pwsh or a planted powershell.exe earlier on PATH must not answer). */
export function powershellPath(env = process.env, exists = existsSync) {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? env.WINDIR ?? 'C:\\Windows'
  const full = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return exists(full) ? full : 'powershell.exe'
}

/**
 * What PowerShell's error output says, as one of our codes. The message we keep is short and has every long
 * base64-looking run removed; stdout is never part of an error.
 */
export function classifyFailure(stderr) {
  const s = String(stderr ?? '')
  let code = 'failed'
  if (/CryptographicException|Key not valid|The data is invalid|Schl[üu]ssel.*ung[üu]ltig|Die Daten sind ung[üu]ltig/i.test(s)) code = 'decrypt_failed'
  else if (/language mode|ConstrainedLanguage|Add-Type|Cannot invoke method|AppLocker|blocked by group policy|PSSecurityException/i.test(s)) code = 'blocked'
  const excerpt = s.replace(/[A-Za-z0-9+/=_-]{24,}/g, '…').replace(/\s+/g, ' ').trim().slice(0, 300)
  return { code, excerpt }
}

/**
 * @param {object} [deps]
 * @param {string} [deps.dir]            folder holding secret.dpapi (ctx.paths.data)
 * @param {string} [deps.platform]       process.platform
 * @param {typeof nodeSpawn} [deps.spawn]
 * @param {string} [deps.powershell]     path to powershell.exe (default: powershellPath())
 * @param {number} [deps.timeoutMs]
 * @param {Pick<typeof nodeFs, 'open'|'readFile'|'rename'|'rm'|'mkdir'>} [deps.fs]
 * @param {(ms: number) => Promise<void>} [deps.sleep]   for rename retries
 */
function createDpapiSecrets({
  dir,
  platform = process.platform,
  spawn = nodeSpawn,
  powershell,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fs = nodeFs,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const file = dir ? path.join(dir, SECRET_FILE) : null
  const needFile = () => {
    if (!file) throw new Error('createSecrets: dir is required for file operations')
    return file
  }

  /** @param {'Protect'|'Unprotect'} op @param {Buffer} input */
  function dpapi(op, input) {
    if (platform !== 'win32') {
      return Promise.reject(new SecretsError('unsupported_platform', `Secrets need Windows DPAPI; this is ${platform}`))
    }
    if (!Buffer.isBuffer(input) || input.length === 0) return Promise.reject(new TypeError(`${op.toLowerCase()}: expected a non-empty Buffer`))
    const exe = powershell ?? powershellPath()
    return new Promise((resolve, reject) => {
      let child
      try {
        child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', powershellScript(op)], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      } catch (error) {
        reject(new SecretsError('no_powershell', 'Windows PowerShell could not be started', { cause: error }))
        return
      }
      const out = []
      let outSize = 0
      let stderr = ''
      let settled = false
      let timer = null
      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(value)
      }
      timer = setTimeout(() => {
        try { child.kill() } catch {}
        finish(new SecretsError('timeout', `Windows PowerShell did not answer within ${Math.round(timeoutMs / 1000)} s`))
      }, timeoutMs)
      child.stdout.on('data', chunk => {
        outSize += chunk.length
        if (outSize > MAX_OUTPUT) {
          try { child.kill() } catch {}
          finish(new SecretsError('failed', 'Windows PowerShell answered with too much output'))
          return
        }
        out.push(chunk)
      })
      child.stderr.on('data', chunk => {
        if (stderr.length < 8192) stderr += chunk
      })
      child.on('error', error => {
        finish(error?.code === 'ENOENT'
          ? new SecretsError('no_powershell', 'Windows PowerShell was not found')
          : new SecretsError('failed', 'Windows PowerShell could not be started', { cause: error }))
      })
      child.on('close', code => {
        const raw = Buffer.concat(out)
        const text = raw.toString('ascii').trim()
        raw.fill(0)
        if (code !== 0) {
          const { code: kind, excerpt } = classifyFailure(stderr)
          finish(new SecretsError(kind, `DPAPI ${op} failed (exit ${code})${excerpt ? `: ${excerpt}` : ''}`))
          return
        }
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length === 0) {
          finish(new SecretsError('failed', `DPAPI ${op} returned no usable data`))
          return
        }
        finish(null, Buffer.from(text, 'base64'))
      })
      // A child that dies before reading stdin makes the write fail with EPIPE; the close handler reports it.
      child.stdin.on('error', () => {})
      child.stdin.end(input.toString('base64'), 'ascii')
    })
  }

  async function writeAtomically(target, content) {
    await fs.mkdir(path.dirname(target), { recursive: true })
    const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
    const handle = await fs.open(tmp, 'w', 0o600)
    try {
      await handle.writeFile(content, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    // Windows refuses a rename over a file that a virus scanner or indexer holds open for a moment; retry briefly.
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tmp, target)
        return
      } catch (error) {
        if (attempt >= 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) {
          await fs.rm(tmp, { force: true }).catch(() => {})
          throw error
        }
        await sleep(50 * (attempt + 1))
      }
    }
  }

  return {
    /** @param {Buffer} plain @returns {Promise<Buffer>} */
    protect: plain => dpapi('Protect', plain),
    /** @param {Buffer} blob @returns {Promise<Buffer>} */
    unprotect: blob => dpapi('Unprotect', blob),

    /** Full path of secret.dpapi (for checks and "Daten löschen"). */
    get file() {
      return file
    },

    /**
     * Encrypts a JSON-able value and replaces secret.dpapi. The old file stays intact until the new one is complete.
     * @param {unknown} value
     */
    async save(value) {
      const target = needFile()
      const plain = Buffer.from(JSON.stringify(value), 'utf8')
      let blob
      try {
        blob = await dpapi('Protect', plain)
      } finally {
        plain.fill(0)
      }
      await writeAtomically(target, JSON.stringify({ v: 1, blob: blob.toString('base64') }) + '\n')
    },

    /**
     * The stored value, or null when there is no secret.dpapi yet (not set up: nothing to poll with).
     * @returns {Promise<unknown|null>}
     */
    async load() {
      const target = needFile()
      let raw
      try {
        raw = await fs.readFile(target, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') return null
        throw new SecretsError('bad_file', 'secret.dpapi could not be read', { cause: error })
      }
      let doc
      try {
        doc = JSON.parse(raw.replace(/^\uFEFF/, ''))
      } catch {
        throw new SecretsError('bad_file', 'secret.dpapi is not valid JSON')
      }
      if (doc?.v !== 1 || typeof doc.blob !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(doc.blob)) {
        throw new SecretsError('bad_file', 'secret.dpapi has an unknown format')
      }
      const plain = await dpapi('Unprotect', Buffer.from(doc.blob, 'base64'))
      try {
        return JSON.parse(plain.toString('utf8'))
      } catch {
        // DPAPI checks integrity, so this means someone protected non-JSON with our entropy: treat as damaged.
        throw new SecretsError('decrypt_failed', 'secret.dpapi decrypted to something that is not ours')
      } finally {
        plain.fill(0)
      }
    },

    /** "ready" where the token can be stored. */
    status: async () => (platform === 'win32' ? 'ready' : 'unsupported_platform'),

    /** Deletes secret.dpapi ("Trennen und Daten löschen"). No error when it is already gone. */
    async remove() {
      await fs.rm(needFile(), { force: true })
    },
  }
}
