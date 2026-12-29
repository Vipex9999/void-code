// Two and three PCs with a data folder each and one cloud between them, a folder or the WebDAV server beside this file.
// Every PC has a server of its own (fake-server.mjs); the engine, its notes, the sealed files and the way into the cloud
// are the real ones. Nothing here is a real cloud, key or chat.
import { root } from '../../lib/isolate.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createEngine, openAccess } from '../../../features/cloud-sync/lib/engine.mjs'
import { cloudError } from '../../../features/cloud-sync/lib/remote.mjs'
import { createSecrets } from '../../../features/cloud-sync/lib/secrets.mjs'
import { createServer } from './fake-server.mjs'

export const PASSWORD = 'eine lange Passphrase'
export const store = { name: 'test', protect: async plain => Buffer.from(plain).reverse(), unprotect: async sealed => Buffer.from(sealed).reverse() }
export class PowerGone extends Error {}

let worlds = 0
/** A cloud and the PCs around it. `access` for each of them is the same way into it. */
export function world({ access, base = path.join(root, `world-${++worlds}`) } = {}) {
  const cloud = path.join(base, 'cloud')
  fs.mkdirSync(cloud, { recursive: true })
  let time = 1_800_000_000_000
  const way = access ?? { kind: 'folder', folder: cloud }
  const pcs = []
  return {
    base, cloud, way, pcs, tick: ms => { time += ms },
    /** `secrets`: how this PC keeps its access, options of createSecrets(). */
    async pc(name, { project = 'project-1', connect = true, secrets = { platform: 'test', store }, ...more } = {}) {
      const server = createServer({ root: base, name, ...more })
      server.addScratch()
      if (project) server.addProject(project, 'App')
      const dir = path.join(base, name, 'data')
      const open = () => createEngine({
        dir, bridge: server.bridge, host: () => server.host, secrets: createSecrets({ dir, ...secrets }), language: 'de', now: () => (time += 1000), patience: { pause: 1 },
        at: step => { me.steps.push(step); if (me.stopAt?.(step)) { me.stopAt = null; throw new PowerGone(step) } }, onEvent: event => me.onEvent?.(event),
        openRemote: (access, signal) => {
          const remote = openAccess(access, signal)
          return Object.fromEntries(Object.entries(remote).map(([name, call]) => [name, name === 'close' ? call : async (...args) => {
            if (me.refuses?.(name, ...args)) throw cloudError('forbidden', 'not yours')
            const gone = me.offlineAt !== null && me.offlineAt-- <= 0
            // The first one still gets through, and only the answer to it does not.
            const answer = !gone || me.offlineAt === -1 ? await call(...args) : null
            if (!gone) return answer
            throw cloudError('offline', 'the connection is gone')
          }]))
        },
      })
      const me = Object.assign(server, {
        dir, steps: [], stopAt: null, offlineAt: null, engine: open(),
        /** The PC goes off and on again. */
        async restart() {
          await me.engine.close()
          me.on()
        },
        on() { me.engine = open() },
        join: password => me.engine.connect({ access: way, password: password ?? PASSWORD, deviceName: name }),
        /** A run that has to go through. */
        async run(kind, options) {
          const report = await me.engine[kind](options)
          assert.equal(report.end, 'done', `${name} ${kind}: ${report.error}`)
          assert.deepEqual(report.items.filter(({ reason }) => reason === 'unexpected'), [])
          return report
        },
      })
      if (connect) await me.join()
      pcs.push(me)
      return me
    },
    async close() { for (const me of pcs) await me.engine.close() },
  }
}
/** Everybody syncs until nothing moves any more. */
export async function settleAll(...pcs) {
  for (let round = 0; round < 4; round++) for (const pc of pcs) await pc.run('sync')
}
/** Both show the same threads with the same words, and the cloud has nothing new for anyone. */
export async function assertSame(...pcs) {
  await settleAll(...pcs)
  const [first, ...others] = pcs
  for (const other of others) assert.deepEqual(other.titles(), first.titles())
  const before = pcs.map(pc => files(pc))
  for (const pc of pcs) assert.deepEqual((await pc.run('sync')).items, [], pc.name)
  assert.deepEqual(pcs.map(pc => files(pc)), before, 'they must not go on sending each other versions')
}
export const files = pc => pc.engine.status().device && fs.existsSync(path.join(pc.root, 'cloud', 'Void Code', 'devices')) ? fs.readdirSync(path.join(pc.root, 'cloud', 'Void Code', 'devices'), { recursive: true }).length : 0
export const reasons = report => report.items.filter(({ what }) => what === 'skipped').map(({ reason }) => reason)
export const what = report => report.items.map(({ what }) => what).sort()
