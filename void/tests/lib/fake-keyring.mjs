// A stand-in for a Linux computer's keyring: D-Bus as the three programs answer, the service behind it, and the library,
// which writes into the kernel's keyring without a word when there is no service. For the tests of what stores there.
import assert from 'node:assert/strict'
import { createKeyring } from '../../extensions/secrets/keyring.mjs'

export const LISTS = {
  gdbus: ({ open, locked }) => { const list = found => (found.length ? `[objectpath ${found.map(p => `'${p}'`).join(', ')}]` : '@ao []'); return `(${list(open)}, ${list(locked)})\n` },
  busctl: ({ open, locked }) => { const list = found => [found.length, ...found.map(p => `"${p}"`)].join(' '); return `aoao ${list(open)} ${list(locked)}\n` },
  'dbus-send': ({ open, locked }) => { const list = found => `   array [\n${found.map(p => `      object path "${p}"\n`).join('')}   ]\n`; return `method return time=1.2 sender=:1.5 -> destination=:1.9 serial=5 reply_serial=2\n${list(open)}${list(locked)}` },
}
const NAMES = {
  gdbus: names => `([${names.map(name => `'${name}'`).join(', ')}],)\n`,
  busctl: names => `as ${names.length} ${names.map(name => `"${name}"`).join(' ')}\n`,
  'dbus-send': names => `method return\n   array [\n${names.map(name => `      string "${name}"\n`).join('')}   ]\n`,
}

/** A computer with a keyring service (or none) and the library, which writes into the kernel's keyring without one. */
export function computer({ service = 'running', locked = false, programs = Object.keys(LISTS) } = {}) {
  const pc = { service, locked, programs, kept: new Map(), kernel: new Map(), calls: [], asked: 0, touched: 0, hides: false, onSearch: null, answer: async () => 'opened', writesElsewhere: false }
  pc.run = async (command, args) => {
    pc.calls.push([command, ...args].join(' '))
    if (!pc.programs.includes(command)) throw Object.assign(new Error('not there'), { code: 'ENOENT' })
    const line = args.join(' ')
    if (/ListNames/.test(line)) return NAMES[command](['org.freedesktop.DBus', ':1.0', ...(pc.service === 'running' ? ['org.freedesktop.secrets'] : [])])
    if (/ListActivatableNames/.test(line)) return NAMES[command](['org.freedesktop.DBus', ...(pc.service ? ['org.freedesktop.secrets'] : [])])
    if (/Properties.*Locked/.test(line)) {
      if (pc.locked === 'gone') throw new Error('no such object')
      return { gdbus: `(<${Boolean(pc.locked)}>,)\n`, busctl: `v b ${Boolean(pc.locked)}\n`, 'dbus-send': `method return\n   variant       boolean ${Boolean(pc.locked)}\n` }[command]
    }
    assert.match(line, /SearchItems/)
    pc.onSearch?.()
    if (pc.locked && pc.hides) return LISTS[command]({ open: [], locked: [] })
    const [, service, account] = /service'?[:,\s]+'?([\w.-]+)'?,?\s*'?username'?[:,\s]+'?([\w.-]+)/.exec(line)
    const there = pc.kept.has(`${service}/${account}`) ? ['/org/freedesktop/secrets/collection/login/1'] : []
    return LISTS[command]({ open: pc.locked ? [] : there, locked: pc.locked ? there : [] })
  }
  const unlock = async () => {
    if (!pc.locked) return
    pc.asked++
    if ((await pc.answer()) !== 'opened') throw new Error(`prompt dismissed ${[...pc.kept.values()].join()}`)
    pc.locked = false
  }
  class AsyncEntry {
    constructor(service, account) {
      this.key = `${service}/${account}`
      // Settled here and for good, as the real one does it.
      this.place = pc.service && !pc.writesElsewhere ? pc.kept : pc.kernel
      pc.touched++
    }
    async reach() {
      if (this.place === pc.kernel) return
      if (!pc.service) throw new Error(`the name is gone ${[...pc.kept.values()].join()}`)
      await unlock()
    }
    async setPassword(text) {
      await this.reach()
      this.place.set(this.key, text)
      pc.onWrite?.()
    }
    async getPassword() {
      if (this.place.has(this.key) || !pc.service) await this.reach()
      return this.place.get(this.key) ?? null
    }
    async deleteCredential() {
      if (this.place.has(this.key)) await this.reach()
      return this.place.delete(this.key)
    }
  }
  pc.library = async () => ({ AsyncEntry })
  pc.keyring = (options = {}) => createKeyring({ account: 'demo', run: pc.run, library: pc.library, loadMs: 40, saveMs: 40, ...options })
  return pc
}
