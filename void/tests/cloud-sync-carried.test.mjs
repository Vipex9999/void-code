// Cloud Sync the way it goes wrong at home: two or three PCs with a folder that the program of a cloud carries from one
// to the other late, in any order and in part. All set up at the same moment, clocks are years apart, the power goes,
// somebody starts anew or disconnects in between. In the end everything that was said is on every PC.
//   VOID_TEST_CLOUD_SYNC_SEEDS=100-400  plays more of them than the few of every build
import { root } from './lib/isolate.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createEngine, openAccess } from '../features/cloud-sync/lib/engine.mjs'
import { createSecrets } from '../features/cloud-sync/lib/secrets.mjs'
import { createClient } from './fixtures/cloud-sync/fake-client.mjs'
import { createServer } from './fixtures/cloud-sync/fake-server.mjs'

const DAY = 24 * 60 * 60_000
const store = { name: 'test', protect: async plain => Buffer.from(plain).reverse(), unprotect: async sealed => Buffer.from(sealed).reverse() }
class PowerGone extends Error {}
/** The same numbers for the same seed. What runs at the same moment still takes turns as it likes. */
function numbers(seed) {
  let state = seed
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 2 ** 32
    return state / 2 ** 32
  }
}

async function play(seed) {
  const random = numbers(seed * 7919 + 13), below = count => Math.floor(random() * count), one = list => list[below(list.length)]
  const base = path.join(root, `carried-${seed}`), server = new Map(), log = [], said = []
  let time = 1_800_000_000_000, passwords = 1, threads = 0
  const tell = (...words) => log.push(words.join(' '))

  function make(name) {
    const pc = createServer({ root: base, name })
    pc.addScratch()
    pc.addProject('project-1', 'App')
    const dir = path.join(base, name, 'data'), client = createClient({ name, folder: path.join(base, name, 'OneDrive'), server, random })
    const clock = one([0, 0, 400 * DAY, -900 * DAY, DAY / 24])
    let left = 0
    const open = () => createEngine({
      dir, bridge: pc.bridge, host: () => pc.host, secrets: createSecrets({ dir, platform: 'test', store }), language: 'de', now: () => (time += 1000) + clock, patience: { pause: 1 },
      at: step => { if (left > 0 && --left === 0) throw new PowerGone(step) },
      // The program works while Cloud Sync does.
      openRemote: (access, signal) => Object.fromEntries(Object.entries(openAccess(access, signal)).map(([call, work]) => [call, call === 'close' ? work : async (...args) => {
        if (random() < 0.15) client.carry(1 + below(6))
        return work(...args)
      }])),
    })
    const start = async () => {
      await pc.engine?.close()
      pc.engine = open()
    }
    const survive = async (what, work) => {
      try {
        return await work()
      } catch (error) {
        if (!(error instanceof PowerGone)) throw error
        tell(name, what, 'power gone at', error.message)
        await start()
        return null
      }
    }
    return Object.assign(pc, {
      client, start, powerIn: steps => { left = steps },
      /** Somebody who has more than one password by now tries them, the newest first. */
      join: more => survive('connect', async () => {
        for (let number = passwords; number > 0; number--) {
          const result = await pc.engine.connect({ access: { kind: 'folder', folder: client.folder }, password: `Passwort Nummer ${number}`, deviceName: name, ...more }).catch(error => error)
          if (result instanceof PowerGone) throw result
          tell(name, 'connect', JSON.stringify(more ?? {}), result.code ?? JSON.stringify(result))
          if (result.code !== 'wrong_password') return
        }
      }),
      change: password => survive('password', async () => {
        const result = await pc.engine.changePassword({ password }).catch(error => error)
        if (result instanceof PowerGone) throw result
        tell(name, 'password', result?.code ?? 'changed')
        assert.ok([undefined, 'other_vault', 'not_connected', 'vault_missing', 'truncated', 'altered', 'rolled_back', 'password_unsure'].includes(result?.code), String(result))
      }),
      go: kind => survive(kind, async () => {
        const report = await pc.engine[kind]()
        tell(name, kind, report.end, report.error, report.items.map(({ what, reason }) => reason ?? what).join())
        assert.ok(![report.error, ...report.items.map(({ reason }) => reason)].includes('unexpected'))
        if (['other_vault', 'not_connected'].includes(report.error)) await pc.join()
        return report
      }),
      write(id, more) {
        const text = pc.say(id, `Nummer ${said.length} am ${name}`, more)
        said.push({ text, id, name })
        tell(name, 'says', text, 'in', id)
      },
    })
  }

  const pcs = ['Laptop', 'Heim-PC', 'Büro'].slice(0, 2 + seed % 2).map(make)
  for (const pc of pcs) {
    await pc.start()
    for (let count = 1 + below(3); count > 0; count--) pc.write(`thread:${++threads}`, random() < 0.2 ? { project: null } : {})
  }
  try {
    await Promise.all(pcs.map(pc => pc.join()))
    for (let step = 0; step < 60; step++) {
      const pc = one(pcs), { id, runs } = one(pc.live()), chance = random()
      if (chance < 0.27) pc.write(id)
      else if (chance < 0.32) pc.write(`thread:${++threads}`)
      else if (chance < 0.36) {
        const text = `Nummer ${said.length} am ${pc.name}`, fork = `thread:${++threads}`
        pc.fork(id, 1 + below(runs.length), fork, text)
        said.push({ text, id: fork, name: pc.name })
      } else if (chance < 0.39) pc.rename(id, `Titel ${step}`)
      else if (chance < 0.54) pc.client.carry(1 + below(10))
      else if (chance < 0.60) pc.client.carry()
      else if (chance < 0.71) await Promise.all(pcs.map(pc => pc.go('sync')))
      else if (chance < 0.76) {
        pc.powerIn(1 + below(40))
        await pc.go(one(['save', 'fetch', 'sync']))
        pc.powerIn(0)
      } else if (chance < 0.775) {
        passwords++
        await pc.join({ replaceVault: true, unseen: true })
      } else if (chance < 0.785) {
        passwords++
        if (random() < 0.4) pc.powerIn(1 + below(3))
        await pc.change(`Passwort Nummer ${passwords}`)
        pc.powerIn(0)
      } else if (chance < 0.80) {
        await pc.engine.disconnect()
        if (random() < 0.7) await pc.join()
      } else await pc.go(one(['save', 'fetch', 'sync', 'sync']))
    }
    // Everything arrives, and whoever is told to connects anew.
    for (let round = 0, quiet = false; !quiet; round++) {
      assert.ok(round < 12, 'they never come to an end')
      quiet = true
      for (const pc of pcs) {
        for (let i = 0; i < 3; i++) for (const { client } of pcs) client.carry()
        const report = await pc.go('sync')
        quiet &&= report?.end === 'done' && report.items.length === 0
      }
    }
    const shown = pc => Object.fromEntries(pc.live().map(({ id }) => [id, pc.shown(id)]).sort(([a], [b]) => a < b ? -1 : 1))
    for (const pc of pcs) {
      const all = Object.values(shown(pc)).flat()
      assert.deepEqual(said.filter(({ text }) => !all.includes(text)), [], `missing on ${pc.name}`)
      assert.ok(!all.includes('MISSING'), `a fork on ${pc.name} lost its source`)
      assert.deepEqual(shown(pc), shown(pcs[0]))
    }
  } catch (error) {
    throw new Error(`seed ${seed}: ${error.message}\n${log.join('\n')}`, { cause: error })
  } finally {
    for (const pc of pcs) await pc.engine.close()
  }
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 })
}

const [from, to] = (process.env.VOID_TEST_CLOUD_SYNC_SEEDS ?? '1-5').split('-').map(Number)
for (let seed = from; seed <= to; seed++) {
  test(`a cloud that carries late and in part, clocks years apart, power cuts and new starts (${seed}): nothing is lost`, { timeout: 120_000 }, () => play(seed))
}
