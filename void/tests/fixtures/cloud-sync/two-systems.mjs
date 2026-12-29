// One cloud folder between a Windows PC and a Linux PC, both ways, each in a process of its own that takes turns with the
// other. linux-cloud-sync.test.mjs runs both on one system. The real pair, each on its own system, runs with a WSL:
//   node void/tests/fixtures/cloud-sync/two-systems.mjs C:\…\shared windows
//   wsl node void/tests/fixtures/cloud-sync/two-systems.mjs /mnt/c/…/shared linux
// The shared folder has to be new and empty. The engine, the names, the files and the sealed cloud are the real ones; T3
// Code behind them is fake-server.mjs, and the keyring of the Linux PC is lib/fake-keyring.mjs.
import '../../lib/isolate.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { describe } from '../../../features/cloud-sync/lib/report.mjs'
import { ACCOUNT } from '../../../features/cloud-sync/lib/secrets.mjs'
import { computer } from '../../lib/fake-keyring.mjs'
import { settleAll, store, what, world } from './world.mjs'

const [shared, role] = process.argv.slice(2)
assert.ok(path.isAbsolute(shared) && ['windows', 'linux'].includes(role), 'two-systems.mjs <folder both see> windows|linux')
const TURN_MS = 60_000
const cloud = path.join(shared, 'cloud')
fs.mkdirSync(cloud, { recursive: true })
const w = world({ access: { kind: 'folder', folder: cloud } })
const keyring = computer()
const pc = await w.pc(role === 'windows' ? 'Büro-PC' : 'Laptop', { connect: false, secrets: role === 'windows' ? { platform: 'test', store } : { platform: 'linux', keyring: keyring.keyring({ account: ACCOUNT }) } })

/** One of two letters for one ("u" and its dots), as macOS and some programs on Linux write names. */
const NFD = 'Größe.txt'.normalize('NFD'), NFC = 'Größe.txt'.normalize('NFC')
/** Whether "A" and "a" are two files here. */
const twoCases = (() => {
  fs.writeFileSync(path.join(pc.dir, '..', 'case'), '')
  return !fs.existsSync(path.join(pc.dir, '..', 'CASE'))
})()
const own = () => pc.threads.get('thread:free').worktree
const read = (...name) => fs.readFileSync(path.join(own(), ...name), 'utf8')
const write = (text, ...name) => {
  fs.mkdirSync(path.dirname(path.join(own(), ...name)), { recursive: true })
  fs.writeFileSync(path.join(own(), ...name), text)
}
const list = () => fs.readdirSync(own(), { recursive: true }).map(name => name.replaceAll('\\', '/')).sort()
const mode = name => fs.statSync(path.join(own(), name)).mode & 0o777
const session = () => fs.readFileSync(pc.sessionFile('thread:free'), 'utf8')
const tell = (name, value) => fs.writeFileSync(path.join(shared, name), JSON.stringify(value))
const heard = name => JSON.parse(fs.readFileSync(path.join(shared, name), 'utf8'))

const TURNS = [
  ['windows', async () => {
    await pc.join()
    pc.say('thread:1', 'Hallo aus Windows', { attachment: 'ein Bild' })
    pc.say('thread:free', 'ohne Projekt', { project: null })
    pc.rename('thread:free', 'Über Äpfel')
    write('von Windows', 'README.md')
    write('12', 'Notizen', NFC)
    write('#!/bin/sh\necho 1\n', 'start.sh')
    write('geheim', '.env')
    assert.deepEqual(what(await pc.run('save')), ['saved', 'saved'])
    tell('first.json', { titles: pc.titles(), session: session() })
  }],
  ['linux', async () => {
    assert.deepEqual(await pc.join(), { created: false })
    assert.deepEqual(fs.readFileSync(path.join(pc.dir, 'secrets.json'), 'utf8'), '{"v":1,"store":"keyring"}\n')
    await pc.restart()
    assert.deepEqual(what(await pc.run('fetch')), ['fetched', 'fetched'])
    assert.deepEqual({ titles: pc.titles(), session: session() }, heard('first.json'))
    assert.equal(fs.readdirSync(pc.host.attachments).length, 1)
    assert.equal(path.dirname(own()), pc.host.scratchRoot)
    assert.deepEqual(list(), ['Notizen', `Notizen/${NFC}`, 'README.md', 'start.sh'])
    assert.equal(read('README.md'), 'von Windows')
    // Names a program on Linux may well write, one that Windows does not take, and a script that can be started.
    fs.renameSync(path.join(own(), 'README.md'), path.join(own(), 'ReadMe.md'))
    write('von Linux', 'ReadMe.md')
    fs.rmSync(path.join(own(), 'Notizen', NFC))
    write('13', 'Notizen', NFD)
    if (process.platform === 'linux') write('nur hier', 'um 12:30.txt')
    fs.chmodSync(path.join(own(), 'start.sh'), 0o755)
    pc.say('thread:free', 'weiter unter Linux')
    const report = await pc.run('save')
    assert.deepEqual(what(report), ['saved'])
    if (process.platform === 'linux') assert.match(describe(report, 'de').lines.map(({ text }) => text).join('\n'), /bleibt auf diesem PC: um 12:30\.txt\./)
    tell('second.json', { titles: pc.titles(), session: session() })
  }],
  ['windows', async () => {
    assert.deepEqual(what(await pc.run('fetch')), ['updated'], 'nothing had to be put aside')
    assert.deepEqual({ titles: pc.titles(), session: session() }, heard('second.json'))
    const names = list()
    assert.equal(names.filter(name => /readme/i.test(name)).length, 1, 'one file, however it is spelled')
    assert.equal(read(names.find(name => /readme/i.test(name))), 'von Linux')
    assert.deepEqual(names.filter(name => name.startsWith('Notizen/')), [`Notizen/${NFC}`])
    assert.equal(read('Notizen', NFC), '13')
    assert.equal(read('.env'), 'geheim', 'what never leaves a PC stays there')
    assert.ok(!names.some(name => name.includes('12') || name.includes('backup')), names.join())
    write('von Windows, neu', names.find(name => /readme/i.test(name)))
    write('#!/bin/sh\necho 2\n', 'start.sh')
    pc.say('thread:free', 'wieder unter Windows')
    pc.say('thread:1', 'nur Windows')
    await pc.run('save')
  }],
  ['linux', async () => {
    // Both went on: with the files of one thread, and with the other thread itself.
    write('von Linux, von Hand', 'ReadMe.md')
    pc.say('thread:1', 'nur Linux')
    const before = Object.keys(pc.titles()).length
    await pc.run('sync')
    assert.equal(Object.keys(pc.titles()).length, before + 1)
    assert.equal(read('ReadMe.md'), 'von Windows, neu')
    assert.equal(read('ReadMe.md.void-backup'), 'von Linux, von Hand')
    assert.ok(!twoCases || !fs.existsSync(path.join(own(), 'README.md')))
    assert.equal(read('start.sh'), '#!/bin/sh\necho 2\n')
    if (process.platform === 'linux') {
      assert.equal(read('um 12:30.txt'), 'nur hier')
      assert.equal(mode('start.sh'), 0o755)
    }
  }],
  ['windows', () => settleAll(pc)],
  ['linux', async () => {
    await settleAll(pc)
    tell('last.json', { titles: pc.titles(), session: session() })
  }],
  ['windows', async () => {
    await settleAll(pc)
    assert.deepEqual({ titles: pc.titles(), session: session() }, heard('last.json'))
    const said = Object.values(pc.titles()).flat()
    for (const text of ['nur Windows', 'nur Linux', 'weiter unter Linux', 'wieder unter Windows']) assert.ok(said.includes(text), text)
    assert.deepEqual((await pc.run('sync')).items, [])
  }],
]

const flag = number => path.join(shared, `turn-${number}`)
try {
  for (const [number, [whose, work]] of TURNS.entries()) {
    if (whose === role) {
      await work()
      fs.writeFileSync(flag(number), 'done')
      console.log(`${role}: turn ${number + 1} of ${TURNS.length}`)
      continue
    }
    for (const end = Date.now() + TURN_MS; !fs.existsSync(flag(number)); await wait(50)) {
      assert.ok(!fs.existsSync(path.join(shared, 'failed')), 'the other PC has failed')
      assert.ok(Date.now() < end, 'the other PC does not answer')
    }
  }
} catch (error) {
  fs.writeFileSync(path.join(shared, 'failed'), role)
  throw error
} finally {
  await w.close()
}
