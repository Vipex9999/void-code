// Secrets of Void Code's features on Linux: in the user's own keyring (gnome-keyring, KWallet), which speaks to programs
// over D-Bus as org.freedesktop.secrets. One entry per feature: the service is always SERVICE, the account the feature's.
//
// The trap: @napi-rs/keyring, which T3 Code brings along, falls back to the kernel's keyring without a word when no such
// service is there. That looks like success, reads back fine and is gone after the next restart. So nothing is given to
// it and nothing is taken from it on its word alone:
//   - before every access the service must be there, now or started by D-Bus on demand;
//   - whether an entry exists is asked of the service itself (SearchItems, which names entries and never their content),
//     before reading and after writing;
//   - the library decides where an entry lies when it makes it, and stays with that. So what was written is read back
//     through another one, made while the service is there; and what went astray is deleted through the one that wrote it.
// D-Bus is asked through a program every desktop has one of: gdbus, else busctl, else dbus-send. Only the names above ever
// stand on their command lines. Without any of them there is no keyring for us.
//
// A locked keyring asks the user for its password on its own. That is waited for, but not without end: then the answer is
// "locked", nothing is deleted, and whoever asks again later gets the value once it is open. A question the user closed is
// not asked again and again, only when the user does something that needs it (save). What was given up is taken back when
// it comes through after all: whoever asked has long been told that nothing was stored. When the keyring ends right after
// the writing, that happens at the next question to it.
//
// Some keyrings (KeePassXC) do not even name their entries while they are locked. Only a caller who knows that something
// was stored can tell that from an empty one: it says so with `stored`.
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
    en: 'No keyring can be reached. Install gnome-keyring, or turn on “Secret Service” in the keyring you have. Then sign in to your computer again.',
    de: 'Kein Schlüsselbund erreichbar. Installiere gnome-keyring, oder schalte in deinem Schlüsselbund „Secret Service“ ein. Melde dich danach neu an.',
  },
  locked: { en: 'Your keyring is locked. Unlock it to go on.', de: 'Dein Schlüsselbund ist gesperrt. Entsperre ihn, dann geht es weiter.' },
}

/**
 * code:
 *   no_keyring  no keyring there, or it does not answer: nothing was stored and nothing can be read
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

/** Where every keyring keeps what is stored without naming a place, and whether that is locked. */
const PLACE = '/org/freedesktop/secrets/aliases/default'
const LOCKED = ['org.freedesktop.Secret.Collection', 'Locked']

/** How each program asks, and how its answer reads: found entries as { open: [...], locked: [...] }. */
const PROGRAMS = [
  {
    command: 'gdbus',
    names: method => ['call', '--session', '--dest', BUS[0], '--object-path', BUS[1], '--method', `${BUS[2]}.${method}`],
    search: (service, account) => ['call', '--session', '--dest', SECRETS, '--object-path', '/org/freedesktop/secrets', '--method', 'org.freedesktop.Secret.Service.SearchItems', `{'service': '${service}', 'username': '${account}'}`],
    locked: ['call', '--session', '--dest', SECRETS, '--object-path', PLACE, '--method', 'org.freedesktop.DBus.Properties.Get', ...LOCKED],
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
    locked: ['--user', 'call', SECRETS, PLACE, 'org.freedesktop.DBus.Properties', 'Get', 'ss', ...LOCKED],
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
    locked: ['--session', '--print-reply', `--dest=${SECRETS}`, PLACE, 'org.freedesktop.DBus.Properties.Get', ...LOCKED.map(name => `string:${name}`)],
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
  /** Values that may have stayed although their save failed, as the keyring went away: { texts, old }, old null when there was none. */
  let stray = null
  const isStray = text => stray !== null && stray.texts.includes(text)
  const putBack = (entry, old) => (old === null ? entry.deleteCredential() : entry.setPassword(old))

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

  /** Whether the keyring certainly shows all it has. Right after entryState(). */
  const isOpen = () => run(known.command, known.locked, askMs).then(text => /\bfalse\b/.test(text), () => false)

  /** One call of the library, waited for at most `ms`. `work` gets the entry, a way to another one, and whether it is too late. */
  async function withEntry(kind, ms, work) {
    if (working && working.kind !== kind) throw new KeyringError('locked', 'the keyring still waits for the user')
    if (!working) {
      const mine = { kind, done: null, late: false }
      mine.done = (async () => {
        const { AsyncEntry } = await library(), another = () => new AsyncEntry(service, account)
        return work(another(), { another, isLate: () => mine.late })
      })().finally(() => {
        if (working === mine) working = null
      })
      mine.done.catch(() => {})
      working = mine
    }
    let timer
    const mine = working
    const late = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        mine.late = true
        reject(new KeyringError('locked', 'the keyring did not answer in time; it may wait for its password'))
      }, ms)
    })
    try {
      return await Promise.race([mine.done, late])
    } catch (error) {
      if (error instanceof KeyringError) throw error
      throw new KeyringError('failed', 'the keyring refused') // the library's own words may name what it was given
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    /**
     * "ready", "locked" or "no_keyring"; asks for no password.
     * @param {{ stored?: boolean }} [options]  stored: as in load()
     */
    async status({ stored = false } = {}) {
      try {
        const state = await entryState()
        return state === 'locked' || (state === null && stored && !await isOpen()) ? 'locked' : 'ready'
      } catch (error) {
        return error.code
      }
    },

    /**
     * Stores a JSON-able value in the place of the old one. Throws when it is not certain that it lies in the keyring;
     * then the old one is back, or nothing is there when there was none.
     * @param {{ stored?: boolean }} [options]  stored: there should be an old one
     */
    async save(value, { stored = false } = {}) {
      const before = await entryState()
      // Maybe it has an old one and does not say so. That must not be deleted for nothing.
      const isHidden = before === null && stored && !await isOpen()
      if (working) throw new KeyringError('locked', 'the keyring still waits for the user')
      const text = JSON.stringify(value)
      closedByUser = false
      const isKept = async another => (await entryState()) !== null && (await another().getPassword()) === text && (await entryState()) !== null
      try {
        await withEntry('save', saveMs, async (entry, { another, isLate }) => {
          let old = null, texts = [text]
          if (before !== null) {
            old = await entry.getPassword().catch(error => {
              if (before === 'locked') throw error
              return undefined // damaged, and to be replaced
            })
            // The service has one, so this entry lies somewhere else.
            if (old === null) throw new KeyringError('no_keyring', 'the keyring went away')
            if (isStray(old)) [texts, old] = [[text, ...stray.texts], stray.old]
          }
          if (isLate()) throw new KeyringError('locked', 'the keyring opened too late')
          let failure
          try {
            await entry.setPassword(text)
            if (!await isKept(another)) failure = new KeyringError('no_keyring', 'the keyring did not keep the entry')
            else if (isLate()) failure = new KeyringError('locked', 'the keyring opened too late')
          } catch (error) {
            failure = error
          }
          if (!failure) {
            stray = null
            return
          }
          if (typeof old === 'string' || (old === null && !isHidden)) await putBack(entry, old).then(() => { stray = null }, () => { stray = { texts, old } })
          throw failure
        })
      } catch (error) {
        throw before === 'locked' && error.code === 'failed' ? new KeyringError('locked', 'the keyring stayed locked') : error
      }
    },

    /**
     * The stored value, null when nothing is stored. A locked keyring asks the user: "once" not again after they closed
     * the question, "again" also then (they just asked for it), "never" does not ask at all.
     * @param {{ ask?: 'once'|'again'|'never', stored?: boolean }} [options]  stored: there should be one; a keyring that is
     *   locked and names none then counts as locked, not as empty
     */
    async load({ ask = 'once', stored = false } = {}) {
      const state = await entryState()
      if (state === null) {
        if (stored && !await isOpen()) throw new KeyringError('locked', 'the keyring is locked and does not say what it has')
        return null
      }
      if (state === 'open' || ask === 'again') closedByUser = false
      if (closedByUser || (state === 'locked' && ask === 'never')) throw new KeyringError('locked', 'the keyring is locked')
      let text
      try {
        const answer = await withEntry('load', loadMs, async entry => {
          const there = await entry.getPassword()
          if (!isStray(there)) return { text: there }
          const { old } = stray
          await putBack(entry, old).then(() => { stray = null }, () => {})
          return { text: old, isNone: old === null }
        })
        if (answer.isNone) return null
        text = answer.text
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

    /**
     * Deletes the entry. No error when there is none.
     * @param {{ ask?: boolean, stored?: boolean }} [options]  ask: a locked keyring may ask for its password; stored: as in load()
     */
    async remove({ ask = true, stored = false } = {}) {
      const state = await entryState()
      if (state === null) {
        if (stored && !await isOpen()) throw new KeyringError('locked', 'the keyring is locked and does not say what it has')
        return
      }
      if (state === 'locked' && !ask) throw new KeyringError('locked', 'the keyring is locked')
      await withEntry('remove', saveMs, entry => entry.deleteCredential()).catch(error => {
        throw state === 'locked' && error.code === 'failed' ? new KeyringError('locked', 'the keyring stayed locked') : error
      })
      if ((await entryState()) !== null) throw new KeyringError('failed', 'the keyring kept the entry')
      stray = null
    },
  }
}
