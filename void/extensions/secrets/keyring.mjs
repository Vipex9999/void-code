// Secrets of Void Code's features on Linux: in the user's own keyring (gnome-keyring, KWallet), which speaks to programs
// over D-Bus as org.freedesktop.secrets. One entry per feature: the service is always SERVICE, the account the feature's.
//
// The trap: @napi-rs/keyring, which T3 Code brings along, falls back to the kernel's keyring without a word when no such
// service is there. That looks like success, reads back fine and is gone after the next restart. So nothing is given to
// it and nothing is taken from it on its word alone:
//   - before every access the service must be there, now or started by D-Bus on demand;
//   - whether an entry exists is asked of the service itself (SearchItems, which names entries and never their content),
//     before reading and after writing.
// D-Bus is asked through a program every desktop has one of: gdbus, else busctl, else dbus-send. Only the names above ever
// stand on their command lines. Without any of them there is no keyring for us.
//
// A locked keyring asks the user for its password on its own. That is waited for, but not without end: then the answer is
// "locked", nothing is deleted, and whoever asks again later gets the value once it is open. A question the user closed is
// not asked again and again, only when the user does something that needs it (save).
//
// A copy of the app that was started for a test (VOID_PORT_BASE) has entries of its own and never sees the user's.
//
// No error of this module holds anything of what is stored.
import { execFile } from 'node:child_process'

export const SERVICE = 'dev.vpex.voidcode'
const ownService = (env = process.env) => (env.VOID_PORT_BASE ? `${SERVICE}.test` : SERVICE)

/** What the window says about it. */
export const KEYRING_TEXTS = {
  no_keyring: {
    en: 'No keyring found. Install gnome-keyring or KWallet and sign in to your computer again.',
    de: 'Kein Schlüsselbund gefunden. Installiere gnome-keyring oder KWallet und melde dich neu an.',
  },
  locked: { en: 'Your keyring is locked. Unlock it to go on.', de: 'Dein Schlüsselbund ist gesperrt. Entsperre ihn, dann geht es weiter.' },
}

/**
 * code:
 *   no_keyring  no keyring there: nothing was stored and nothing can be read
 *   locked      it is there but closed, or still waits for the user: try again later, what is stored stays
 *   bad_entry   what is stored is not ours or damaged
 *   failed      anything else
 */
export class KeyringError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'SecretsError'
    this.code = code
  }
}

const SECRETS = 'org.freedesktop.secrets'
const BUS = ['org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus']
const paths = text => [...text.matchAll(/['"](\/[A-Za-z0-9_/]+)['"]/g)].map(match => match[1])

/** How each program asks, and how its answer reads: found entries as { open: [...], locked: [...] }. */
const PROGRAMS = [
  {
    command: 'gdbus',
    names: method => ['call', '--session', '--dest', BUS[0], '--object-path', BUS[1], '--method', `${BUS[2]}.${method}`],
    search: (service, account) => ['call', '--session', '--dest', SECRETS, '--object-path', '/org/freedesktop/secrets', '--method', 'org.freedesktop.Secret.Service.SearchItems', `{'service': '${service}', 'username': '${account}'}`],
    // ([objectpath '/…/1'], @ao [])
    found(text) {
      const lists = /^\s*\((?:@ao )?\[(.*?)\], (?:@ao )?\[(.*?)\]\)\s*$/s.exec(text)
      return lists && { open: paths(lists[1]), locked: paths(lists[2]) }
    },
  },
  {
    command: 'busctl',
    names: method => ['--user', 'call', ...BUS, method],
    search: (service, account) => ['--user', 'call', SECRETS, '/org/freedesktop/secrets', 'org.freedesktop.Secret.Service', 'SearchItems', 'a{ss}', '2', 'service', service, 'username', account],
    // aoao 1 "/…/1" 0
    found(text) {
      const lists = /^\s*aoao (\d+)((?: "[^"]*")*) (\d+)((?: "[^"]*")*)\s*$/.exec(text)
      return lists && { open: paths(lists[2]), locked: paths(lists[4]) }
    },
  },
  {
    command: 'dbus-send',
    names: method => ['--session', '--print-reply', `--dest=${BUS[0]}`, BUS[1], `${BUS[2]}.${method}`],
    search: (service, account) => ['--session', '--print-reply', `--dest=${SECRETS}`, '/org/freedesktop/secrets', 'org.freedesktop.Secret.Service.SearchItems', `dict:string:string:service,${service},username,${account}`],
    // array [ object path "/…/1" ] array [ ]
    found(text) {
      const lists = /array \[(.*?)\]\s*array \[(.*?)\]\s*$/s.exec(text)
      return lists && { open: paths(lists[1]), locked: paths(lists[2]) }
    },
  },
]

const runProgram = (command, args, timeoutMs) =>
  new Promise((resolve, reject) => execFile(command, args, { timeout: timeoutMs, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => (error ? reject(error) : resolve(stdout))))

const openLibrary = async () => {
  const library = await import('@napi-rs/keyring')
  return library.default ?? library
}

/**
 * @param {object} options
 * @param {string} options.account   the feature's own, such as "telegram-remote"
 * @param {string} [options.service]  a test takes its own
 * @param {(command: string, args: string[], timeoutMs: number) => Promise<string>} [options.run]
 * @param {() => Promise<{ AsyncEntry: any }>} [options.library]
 * @param {number} [options.askMs]    for one question over D-Bus; the service may have to start for it
 * @param {number} [options.loadMs]   how long reading may wait for the user to unlock the keyring
 * @param {number} [options.saveMs]   the same for writing: then the user is there and sees the question
 */
export function createKeyring({ account, service = ownService(), run = runProgram, library = openLibrary, askMs = 10_000, loadMs = 20_000, saveMs = 90_000 }) {
  for (const name of [account, service]) if (!/^[a-z0-9.-]+$/i.test(name)) throw new Error('createKeyring: letters, digits, dots and dashes only')
  /** The program that gave a usable answer the last time. */
  let known = null
  /** What the library still works on: { kind, done }. It cannot be called off, and one question to the user is enough. */
  let working = null
  let closedByUser = false

  async function available() {
    for (const program of known ? [known, ...PROGRAMS.filter(other => other !== known)] : PROGRAMS) {
      for (const method of ['ListNames', 'ListActivatableNames']) {
        try {
          if (!/["']org\.freedesktop\.secrets["']/.test(await run(program.command, program.names(method), askMs))) continue
          known = program
          return true
        } catch {
          break // not installed, or no way to the bus: the next program
        }
      }
    }
    known = null
    return false
  }

  /** Our entry as the service itself names it: "open", "locked" or null. Throws no_keyring when no service answers. */
  async function entryState() {
    if (!(await available())) throw new KeyringError('no_keyring', 'no keyring answers on this computer')
    let found = null
    try {
      found = known.found(await run(known.command, known.search(service, account), askMs))
    } catch {}
    if (!found) throw new KeyringError('no_keyring', 'the keyring of this computer gives no usable answer')
    return found.open.length > 0 ? 'open' : found.locked.length > 0 ? 'locked' : null
  }

  /** One call of the library, waited for at most `ms`. */
  async function withEntry(kind, ms, work) {
    if (working && working.kind !== kind) throw new KeyringError('locked', 'the keyring still waits for the user')
    if (!working) {
      const mine = { kind, done: null }
      mine.done = (async () => work(new (await library()).AsyncEntry(service, account)))().finally(() => {
        if (working === mine) working = null
      })
      mine.done.catch(() => {})
      working = mine
    }
    let timer
    const late = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new KeyringError('locked', 'the keyring did not answer in time; it may wait for its password')), ms)
    })
    try {
      return await Promise.race([working.done, late])
    } catch (error) {
      if (error instanceof KeyringError) throw error
      throw new KeyringError('failed', 'the keyring refused') // the library's own words may name what it was given
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    /** "ready", "locked" or "no_keyring"; asks for no password. */
    async status() {
      try {
        return (await entryState()) === 'locked' ? 'locked' : 'ready'
      } catch (error) {
        return error.code
      }
    },

    /** Stores a JSON-able value in the place of the old one. Throws when it is not certain that it lies in the keyring. */
    async save(value) {
      const before = await entryState()
      if (working) throw new KeyringError('locked', 'the keyring still waits for the user')
      const text = JSON.stringify(value)
      closedByUser = false
      let back
      try {
        back = await withEntry('save', saveMs, async entry => {
          await entry.setPassword(text)
          return entry.getPassword()
        })
      } catch (error) {
        throw before === 'locked' && error.code === 'failed' ? new KeyringError('locked', 'the keyring stayed locked') : error
      }
      if (back === text && (await entryState()) !== null) return
      // It lies somewhere else, such as in the kernel's keyring: nothing of it stays there.
      await withEntry('remove', loadMs, entry => entry.deleteCredential()).catch(() => {})
      throw new KeyringError('no_keyring', 'the keyring did not keep the entry')
    },

    /**
     * The stored value, null when nothing is stored. A locked keyring asks the user: "once" not again after they closed
     * the question, "again" also then (they just asked for it), "never" does not ask at all.
     * @param {{ ask?: 'once'|'again'|'never' }} [options]
     */
    async load({ ask = 'once' } = {}) {
      const state = await entryState()
      if (state === null) return null
      if (state === 'open' || ask === 'again') closedByUser = false
      if (closedByUser || (state === 'locked' && ask === 'never')) throw new KeyringError('locked', 'the keyring is locked')
      let text
      try {
        text = await withEntry('load', loadMs, entry => entry.getPassword())
      } catch (error) {
        if (state !== 'locked' || error.code !== 'failed') throw error
        closedByUser = true
        throw new KeyringError('locked', 'the keyring stayed locked')
      }
      if (typeof text !== 'string') throw new KeyringError('failed', 'the keyring did not hand out the entry')
      try {
        return JSON.parse(text)
      } catch {
        throw new KeyringError('bad_entry', 'the entry in the keyring is damaged')
      }
    },

    /** Deletes the entry. No error when there is none. */
    async remove() {
      const state = await entryState()
      if (state === null) return
      await withEntry('remove', saveMs, entry => entry.deleteCredential()).catch(error => {
        throw state === 'locked' && error.code === 'failed' ? new KeyringError('locked', 'the keyring stayed locked') : error
      })
      if ((await entryState()) !== null) throw new KeyringError('failed', 'the keyring kept the entry')
    },
  }
}
