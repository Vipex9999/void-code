// Cloud Sync's ways into a cloud (void/features/cloud-sync/lib/remote*.mjs) and signing in to a Nextcloud. Every cloud
// below goes through the same tests first; what only one of them can do wrong comes after.
//   node --test void/tests/cloud-sync-remote.test.mjs
import { root } from './lib/isolate.mjs'
import { after, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import dns from 'node:dns'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { inspect } from 'node:util'
import { CloudSyncError, deriveKeys, wholeSize } from '../features/cloud-sync/lib/crypto.mjs'
import { joinPieces, openBlob, parseBlobPath, pieces, prepareBlob } from '../features/cloud-sync/lib/blobs.mjs'
import { VAULT_FILE, verifyVault, wrap } from '../features/cloud-sync/lib/vault.mjs'
import { manifestPath, newestManifest, openManifest, parseManifestPath, sealManifest } from '../features/cloud-sync/lib/manifest.mjs'
import { isWhole, placeVault, ROOT_FOLDER, twice } from '../features/cloud-sync/lib/remote.mjs'
import { createFolderRemote } from '../features/cloud-sync/lib/remote-folder.mjs'
import { createWebdavRemote, nextcloudFiles, readMultistatus } from '../features/cloud-sync/lib/remote-webdav.mjs'
import { checkedAddress } from '../features/cloud-sync/lib/http.mjs'
import { disconnect, startLogin } from '../features/cloud-sync/lib/login-nextcloud.mjs'
import { startFakeWebdav } from './fixtures/cloud-sync/fake-webdav.mjs'

const A = '11'.repeat(16)
const KEYS = deriveKeys('22'.repeat(16), Buffer.alloc(32, 7))
const code = (expected, more = () => true) => error => {
  assert.equal(error.name, 'CloudSyncError', error.stack)
  assert.equal(error.code, expected, error.message)
  assert.equal(error.cause, undefined)
  return more(error)
}
const sorted = files => files.map(({ path: name, size }) => `${name} ${size}`).sort()
const quick = { sleep: async () => {}, pauses: [1] }
const servers = []
after(async () => {
  // All of them, also when one has something to complain about: an open one keeps the test file running for ever.
  const closed = await Promise.allSettled(servers.map(fake => fake.close()))
  assert.deepEqual(closed.filter(({ status }) => status === 'rejected').map(({ reason }) => reason), [])
})
const server = async options => {
  const fake = await startFakeWebdav(options)
  servers.push(fake)
  return fake
}
const connect = (fake, more) => createWebdavRemote({ address: fake.address, name: fake.user, password: fake.password, localHttp: true, ca: fake.ca, ...quick, ...more })

// ---- the same for every cloud ----

/** What the tests do behind the back of the code: raw files, an upload that breaks off, a cloud that is gone. */
const overWebdav = options => async () => {
  const fake = await server(options)
  const place = name => `${ROOT_FOLDER}/${name}`
  return {
    open: more => connect(fake, more),
    get: name => fake.tree.get(place(name)) ?? null,
    set(name, bytes) {
      const parts = place(name).split('/')
      for (let i = 1; i < parts.length; i++) fake.tree.set(parts.slice(0, i).join('/'), null)
      fake.tree.set(parts.join('/'), bytes)
    },
    breakUploads: () => fake.inject('PUT', { cutUpload: 90 }, 2),
    goAway: () => fake.tree.clear(),
    gone: 'no_cloud',
    count: () => fake.calls.length,
  }
}
const inFolder = async () => {
  const folder = fs.mkdtempSync(path.join(root, 'Cloud Ordner ä '))
  const file = name => path.join(folder, ROOT_FOLDER, name)
  let breaking = false
  const patched = { ...fs.promises, async writeFile(target, bytes, options) {
    if (!breaking) return fs.promises.writeFile(target, bytes, options)
    breaking = false
    await fs.promises.writeFile(target, bytes.subarray(0, 90), options)
    throw Object.assign(new Error(`EIO: i/o error, write '${target}'`), { code: 'EIO' })
  } }
  return {
    open: more => createFolderRemote({ folder, fs: patched, sleep: async () => {}, ...more }),
    get: name => fs.existsSync(file(name)) ? fs.readFileSync(file(name)) : null,
    set(name, bytes) {
      fs.mkdirSync(path.dirname(file(name)), { recursive: true })
      fs.writeFileSync(file(name), bytes)
    },
    breakUploads() { breaking = true },
    goAway: () => fs.renameSync(folder, `${folder} gone`),
    gone: 'offline',
    stillGone: () => assert.equal(fs.existsSync(folder), false),
  }
}
const CLOUDS = {
  'a folder': inFolder,
  'Nextcloud': overWebdav({}),
  'Apache over https': overWebdav({ xml: 'apache', tls: true, prefix: '/dav/' }),
  'a server that passes over If-None-Match and Range and keeps half uploads': overWebdav({ xml: 'plain', prefix: '/', ignoreIfNoneMatch: true, ignoreRange: true, keepPartial: true }),
  'a server behind a proxy that changes the path': overWebdav({ xml: 'proxy' }),
}

for (const [name, make] of Object.entries(CLOUDS)) {
  const cloudTest = (what, run) => test(`${name}: ${what}`, async t => {
    const cloud = await make()
    const remote = cloud.open()
    t.after(() => remote.close())
    await run(cloud, remote)
  })

  cloudTest('files go up with their folders, are listed, read, replaced and removed', async (cloud, remote) => {
    assert.deepEqual(await remote.list(), [], 'a new cloud is empty')
    assert.equal(await remote.read('vault.json'), null)
    await remote.write('blobs/ab/one.vcb', Buffer.from('first'))
    await remote.write('blobs/cd/two.vcb', Buffer.alloc(0))
    await remote.write('vault.json', Buffer.from('{}'))
    assert.deepEqual(sorted(await remote.list()), ['blobs/ab/one.vcb 5', 'blobs/cd/two.vcb 0', 'vault.json 2'])
    assert.deepEqual(sorted(await remote.list('blobs/ab')), ['blobs/ab/one.vcb 5'])
    assert.deepEqual(await remote.list('devices'), [])
    assert.equal(String(await remote.read('blobs/ab/one.vcb')), 'first')
    assert.equal(String(await remote.read('blobs/ab/one.vcb', { length: 3 })), 'fir')
    assert.equal(String(await remote.read('blobs/ab/one.vcb', { length: 30 })), 'first')
    assert.deepEqual([await remote.read('blobs/cd/two.vcb'), await remote.read('blobs/cd/two.vcb', { length: 12 })], [Buffer.alloc(0), Buffer.alloc(0)])
    await remote.write('blobs/ab/one.vcb', Buffer.from('second, and longer'))
    assert.equal(String(cloud.get('blobs/ab/one.vcb')), 'second, and longer')
    await remote.remove('blobs/ab/one.vcb')
    await remote.remove('blobs/ab/one.vcb')
    await remote.remove('blobs/ef/never.vcb')
    assert.deepEqual(sorted(await remote.list('blobs')), ['blobs/cd/two.vcb 0'])
  })

  cloudTest('a session of several pieces and its manifest come back as they were, many at once', async (cloud, remote) => {
    const session = crypto.randomBytes(300_000), blobs = [], uploads = []
    for await (const piece of pieces([session], 9000)) {
      const blob = prepareBlob(piece, KEYS)
      blobs.push(blob.name)
      uploads.push(blob.file().then(file => remote.write(blob.path, file)))
    }
    await Promise.all(uploads)
    const part = { role: 'session', size: session.length, blobs }
    const manifest = { device: { id: A, name: 'Laptop' }, number: 1, writtenAt: 1, projects: [], packages: [{ id: 't', clock: { [A]: 1 }, fingerprint: '0f'.repeat(32), schema: 135, needs: [], parts: [part], info: {} }] }
    const { path: place, file } = await sealManifest(manifest, KEYS)
    await remote.write(place, file)

    const other = cloud.open()
    const listed = await other.list()
    assert.deepEqual(new Set(listed.map(entry => parseBlobPath(entry.path)).filter(Boolean)), new Set(blobs))
    const numbers = listed.map(entry => parseManifestPath(entry.path)).filter(Boolean).map(entry => entry.number)
    const newest = await newestManifest({ device: A, numbers, load: wanted => other.read(wanted) }, KEYS)
    assert.deepEqual(newest, { manifest, waiting: false })
    const got = []
    for await (const piece of joinPieces(newest.manifest.packages[0].parts[0], wanted => other.read(wanted), KEYS)) got.push(piece)
    assert.ok(Buffer.concat(got).equals(session))
    other.close()
  })

  cloudTest('create() never writes over what is there, and says whether the file there is this one', async (cloud, remote) => {
    assert.equal(await remote.create('vault.json', Buffer.from('mine')), true)
    assert.equal(await remote.create('vault.json', Buffer.from('mine')), true, 'the same once more, after an answer got lost')
    assert.equal(await remote.create('vault.json', Buffer.from('other')), false)
    cloud.set('blobs/ab/empty.vcb', Buffer.alloc(0))
    assert.equal(await remote.create('blobs/ab/empty.vcb', Buffer.from('x')), false)
    assert.equal(String(cloud.get('vault.json')), 'mine')
  })

  cloudTest('an upload that breaks off is noticed, never taken for a whole file, and made good by the next', async (cloud, remote) => {
    const blob = prepareBlob(crypto.randomBytes(5000), KEYS), file = await blob.file()
    cloud.breakUploads()
    await assert.rejects(remote.write(blob.path, file), code('offline'))
    const find = async () => (await remote.list('blobs')).find(entry => entry.path === blob.path)
    const left = await find()
    if (left) assert.equal(await isWhole(remote, left), false)
    if (left) await assert.rejects(openBlob(await remote.read(blob.path), blob.name, KEYS), error => code('truncated')(error))
    await remote.write(blob.path, file)
    assert.equal(await isWhole(remote, await find()), true)
    assert.deepEqual(sorted(await remote.list()), [`${blob.path} ${file.length}`])
  })

  cloudTest('half files, empty ones and foreign ones do not count as uploaded', async (cloud, remote) => {
    const blob = prepareBlob(Buffer.from('some content'), KEYS), file = await blob.file()
    assert.equal(wholeSize(file), file.length)
    for (const bad of [file.subarray(0, 0), file.subarray(0, 11), file.subarray(0, 40), file.subarray(0, -1), Buffer.concat([file, file]), Buffer.alloc(file.length), Buffer.from('<html>busy</html>')]) {
      cloud.set(blob.path, bad)
      const [entry] = await remote.list()
      assert.deepEqual(entry, { path: blob.path, size: bad.length })
      assert.equal(await isWhole(remote, entry), false, `${bad.length} bytes`)
    }
    cloud.set(blob.path, file)
    assert.equal(await isWhole(remote, (await remote.list())[0]), true)
    assert.equal(await isWhole(remote, { path: 'blobs/ab/gone.vcb', size: 100 }), false)
    // A cloud that does not say how large a file is.
    cloud.set('blobs/ab/odd.vcb', Buffer.from('not one of ours'))
    for (const place of [blob.path, 'blobs/ab/odd.vcb']) assert.equal(await isWhole(remote, { path: place, size: null }), false)
  })

  cloudTest('changed is only what is still changed at a second look', async (cloud, remote) => {
    const blob = prepareBlob(crypto.randomBytes(2000), KEYS), file = await blob.file()
    const looks = []
    const look = (...states) => twice(async () => {
      if (states.length > 0) cloud.set(blob.path, states.shift())
      looks.push(1)
      return openBlob(await remote.read(blob.path), blob.name, KEYS)
    }, { sleep: async () => {} })
    // As a sync client leaves it in the middle of its work: the beginning still missing, or a gap.
    for (const from of [0, 20, 1000]) {
      const gap = Buffer.from(file)
      gap.fill(0, from, from + 50)
      assert.equal((await look(gap, file)).length, 2000, `gap at ${from}`)
    }
    const changed = Buffer.from(file)
    changed[500] ^= 1
    looks.length = 0
    await assert.rejects(look(changed), error => error.code === 'altered')
    assert.equal(looks.length, 2)
    await assert.rejects(look(file.subarray(0, 100)), code('truncated'))
    assert.equal(looks.length, 3, '"not there yet" does not need a second look')
  })

  cloudTest('two PCs set up at the same moment end with the same vault.json', async (cloud, remote) => {
    const other = cloud.open()
    const files = [1, 2].map(n => Buffer.from(`{"vault":${n}}`))
    const pause = { pause: 250 }
    const placed = await Promise.all([placeVault(remote, files[0], pause), placeVault(other, files[1], pause)])
    const there = cloud.get(VAULT_FILE)
    assert.deepEqual(placed.map(({ file }) => String(file)), [String(there), String(there)])
    assert.deepEqual(placed.map(({ ours }) => ours).sort(), [false, true])
    other.close()
  })

  cloudTest('a new password replaces vault.json, a second set-up does not', async (cloud, remote) => {
    const id = '22'.repeat(16), dataKey = Buffer.alloc(32, 7)
    const one = await wrap({ id, revision: 1, dataKey, password: 'das erste Passwort' }), two = await wrap({ id, revision: 2, dataKey, password: 'das zweite Passwort' })
    const now = { pause: 1 }
    assert.deepEqual(await placeVault(remote, one, now), { file: one, ours: true })
    assert.deepEqual(await placeVault(remote, two, now), { file: one, ours: false })
    assert.deepEqual(await placeVault(remote, two, { ...now, replace: true }), { file: two, ours: true })
    assert.equal(verifyVault(await remote.read(VAULT_FILE), { id, dataKey, revision: 1 }).revision, 2)
    // Someone else changes it during the pause.
    assert.deepEqual(await placeVault(remote, one, { replace: true, sleep: async () => cloud.set(VAULT_FILE, two) }), { file: two, ours: false })
    // What was written does not show up.
    const slow = { ...remote, read: async () => null }
    await assert.rejects(placeVault(slow, two, now), code('truncated'))
  })

  cloudTest('files of other programs are listed and left alone, their folders are not entered', async (cloud, remote) => {
    for (const foreign of ['blobs/ab/x (conflicted copy).vcb', 'Küche & Bad <1>.txt', 'desktop.ini', 'My Folder/inside.txt', 'blobs/ab/100% #1?.txt']) if (!(name === 'a folder' && process.platform === 'win32' && /[<?]/.test(foreign))) cloud.set(foreign, Buffer.from('x'))
    await remote.write('vault.json', Buffer.from('{}'))
    const names = (await remote.list()).map(entry => entry.path)
    for (const expected of ['blobs/ab/x (conflicted copy).vcb', 'desktop.ini', 'vault.json']) assert.ok(names.includes(expected), expected)
    if (name !== 'a folder') for (const expected of ['Küche & Bad <1>.txt', 'blobs/ab/100% #1?.txt']) assert.ok(names.includes(expected), expected)
    assert.equal(names.some(entry => entry.includes('inside')), false)
    assert.equal(names.some(entry => parseBlobPath(entry)), false)
  })

  cloudTest('no path leads out of the folder', async (cloud, remote) => {
    const before = cloud.count?.()
    for (const bad of ['', '..', '../x', 'blobs/../../x', '/etc/passwd', 'C:/x', 'c:x', 'blobs\\x', 'blobs//x', 'blobs/x/', './x', '%2e%2e/x', 'x?y', 'x#y', 'X', 'x\n', 'x '.repeat(3), 'a/'.repeat(150) + 'a', undefined, null, 7]) {
      await assert.rejects(async () => remote.read(bad), code('invalid'), String(bad))
      await assert.rejects(async () => remote.write(bad, Buffer.from('x')), code('invalid'), String(bad))
      await assert.rejects(async () => remote.create(bad, Buffer.from('x')), code('invalid'), String(bad))
      await assert.rejects(async () => remote.remove(bad), code('invalid'), String(bad))
      if (bad !== '' && bad !== undefined) await assert.rejects(async () => remote.list(bad), code('invalid'), String(bad))
    }
    assert.equal(cloud.count?.(), before, 'nothing was sent')
  })

  cloudTest('a cloud that is gone is an error, not an empty cloud, and nothing is made in its place', async (cloud, remote) => {
    await remote.write('blobs/ab/one.vcb', Buffer.from('first'))
    cloud.goAway()
    await assert.rejects(remote.list(), code(cloud.gone))
    await assert.rejects(remote.list('blobs'), code(cloud.gone))
    await assert.rejects(remote.write('blobs/ab/two.vcb', Buffer.from('x')), code(cloud.gone))
    await assert.rejects(cloud.open().write('blobs/ab/two.vcb', Buffer.from('x')), code(cloud.gone))
    cloud.stillGone?.()
  })

  cloudTest('stopping ends everything at once with its own reason', async (cloud) => {
    const stop = new AbortController(), reason = new Error('paused')
    const remote = cloud.open({ signal: stop.signal })
    const running = Array.from({ length: 12 }, (_, i) => remote.write(`blobs/ab/${i}.vcb`, crypto.randomBytes(200_000)))
    stop.abort(reason)
    const ended = await Promise.allSettled(running)
    assert.ok(ended.every(({ status, reason: why }) => status === 'rejected' && why === reason), inspect(ended.map(({ reason: why }) => why)))
    await assert.rejects(remote.list(), error => error === reason)
    remote.close()
  })
}

test('whoever chooses the folder "Void Code" itself gets the same cloud', async () => {
  const folder = newFolder(), fake = await server()
  await createFolderRemote({ folder }).write('vault.json', Buffer.from('{}'))
  await connect(fake).write('vault.json', Buffer.from('{}'))
  const again = [createFolderRemote({ folder: path.join(folder, ROOT_FOLDER) }), ...['Void%20Code', 'Void Code/'].map(end => connect(fake, { address: fake.address + end }))]
  for (const remote of again) assert.deepEqual(sorted(await remote.list()), ['vault.json 2'])
})

// ---- only a folder ----

const failing = (name, errors) => ({ ...fs.promises, async [name](...args) {
  const next = errors.shift()
  if (next) throw Object.assign(new Error(`${next}: failed, '${args[0]}'`), { code: next })
  return fs.promises[name](...args)
} })
const newFolder = () => fs.mkdtempSync(path.join(root, 'Müller '))
const folderRemote = more => createFolderRemote({ folder: newFolder(), sleep: async () => {}, ...more })

test('folder: a file that a scanner or the sync client holds for a moment is waited for', async () => {
  const folder = newFolder()
  for (const [method, errors] of [['rename', ['EPERM', 'EBUSY', 'EACCES']], ['readFile', ['EBUSY', 'UNKNOWN', 'EIO']], ['stat', ['EPERM']]]) {
    const waits = []
    const remote = createFolderRemote({ folder, fs: failing(method, method === 'stat' ? [null, ...errors] : [...errors]), sleep: async ms => { waits.push(ms) } })
    await remote.write('vault.json', Buffer.from('there'))
    assert.equal(String(await remote.read('vault.json')), 'there')
    if (method !== 'stat') assert.deepEqual(waits, [100, 200, 400])
  }
  assert.deepEqual(fs.readdirSync(path.join(folder, ROOT_FOLDER)), ['vault.json'], 'no temporary file is left')
})

test('folder: what does not pass is named, without the path that holds the user\'s name', async () => {
  const always = name => Array(20).fill(name)
  for (const [method, error, expected] of [
    ['rename', 'EBUSY', 'busy'], ['rename', 'EPERM', 'forbidden'], ['writeFile', 'ENOSPC', 'full'], ['writeFile', 'EDQUOT', 'full'], ['mkdir', 'EROFS', 'forbidden'],
    ['stat', 'UNKNOWN', 'offline'], ['stat', 'ENOTCONN', 'offline'], ['writeFile', 'EINVAL', 'unexpected'],
  ]) {
    const folder = newFolder()
    const remote = createFolderRemote({ folder, fs: failing(method, always(error)), sleep: async () => {} })
    await assert.rejects(remote.write('vault.json', Buffer.from('x')), code(expected, thrown => {
      assert.equal(inspect(thrown).includes(path.basename(folder)), false)
      assert.match(thrown.message, new RegExp(error))
      return true
    }), `${method} ${error}`)
    const inside = path.join(folder, ROOT_FOLDER)
    assert.deepEqual(fs.existsSync(inside) ? fs.readdirSync(inside) : [], [], `${method} ${error} leaves nothing`)
  }
})

test('folder: an interrupted replacement leaves the old file whole', async () => {
  const folder = newFolder(), old = createFolderRemote({ folder })
  await old.write('vault.json', Buffer.from('the old one'))
  const remote = createFolderRemote({ folder, fs: failing('rename', Array(20).fill('EBUSY')), sleep: async () => {} })
  await assert.rejects(remote.write('vault.json', Buffer.from('new')), code('busy'))
  assert.equal(String(await old.read('vault.json')), 'the old one')
})

test('folder: a drive without links still never writes over a file', async () => {
  const folder = newFolder()
  const remote = createFolderRemote({ folder, fs: failing('link', Array(20).fill('ENOSYS')), sleep: async () => {} })
  assert.equal(await remote.create('vault.json', Buffer.from('one')), true)
  // Written after the first look and before the link.
  const late = { ...failing('link', ['EPERM']), async writeFile(...args) {
    await fs.promises.writeFile(...args)
    fs.writeFileSync(path.join(folder, ROOT_FOLDER, 'late.json'), 'the other PC')
  } }
  assert.equal(await createFolderRemote({ folder, fs: late }).create('late.json', Buffer.from('ours')), false)
  assert.equal(await createFolderRemote({ folder, fs: { ...late, link: fs.promises.link } }).create('late.json', Buffer.from('ours')), false)
  assert.equal(fs.readFileSync(path.join(folder, ROOT_FOLDER, 'late.json'), 'utf8'), 'the other PC')
})

test('folder: files that do not come back never take more than two places, and the rest is told at once', async () => {
  const wake = []
  let open = 0, most = 0, hang = true
  const remote = folderRemote({ timeoutMs: 500, fs: { ...fs.promises, async stat(file) {
    open++
    most = Math.max(most, open)
    try {
      if (hang) await new Promise(resolve => wake.push(resolve))
      return await fs.promises.stat(file)
    } finally {
      open--
    }
  } } })
  const all = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => remote.read(`blobs/ab/${i}.vcb`)))
  for (const { reason } of all) code('offline')(reason)
  assert.equal(most, 2)
  assert.equal(wake.length, 2, 'the others were not even begun')
  const start = performance.now()
  await assert.rejects(remote.read('vault.json'), code('offline'))
  assert.ok(performance.now() - start < 400, 'no waiting behind them')
  hang = false
  for (const resolve of wake) resolve()
  while (open > 0) await new Promise(resolve => setTimeout(resolve, 5))
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(await remote.read('vault.json'), null, 'it goes on once they come back')
})

test('folder: the two places are the same for every remote, also after one was stopped', async () => {
  const wake = [], folder = newFolder(), stop = new AbortController()
  let hang = true
  const patched = { ...fs.promises, async stat(file) {
    if (hang) await new Promise(resolve => wake.push(resolve))
    return fs.promises.stat(file)
  } }
  const again = more => createFolderRemote({ folder, fs: patched, timeoutMs: 200, sleep: async () => {}, ...more })
  // One run is stopped while it waits, the next ones come with a remote of their own.
  const stopped = [1, 2].map(() => assert.rejects(again({ signal: stop.signal }).read('vault.json'), /stopped/))
  stop.abort(new Error('stopped'))
  await Promise.all(stopped)
  for (let run = 0; run < 4; run++) await assert.rejects(again().read('vault.json'), code('offline'))
  assert.equal(wake.length, 2)
  hang = false
  for (const resolve of wake) resolve()
  while (await again().read('vault.json').then(() => false, () => true)) await new Promise(resolve => setTimeout(resolve, 5))
})

test('folder: a long list may take its time as long as it moves', async () => {
  const folder = newFolder(), inside = path.join(folder, ROOT_FOLDER)
  fs.mkdirSync(inside)
  for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(inside, `${i}.txt`), 'x')
  const slow = { ...fs.promises, async stat(file) {
    await new Promise(resolve => setTimeout(resolve, 20))
    return fs.promises.stat(file)
  } }
  assert.equal((await createFolderRemote({ folder, fs: slow, timeoutMs: 400 }).list()).length, 40)
})

test('folder: a write nobody waits for any more does not appear later', async () => {
  const folder = newFolder()
  const written = Promise.withResolvers(), finish = Promise.withResolvers(), cleaned = Promise.withResolvers()
  const remote = createFolderRemote({ folder, timeoutMs: 1000, fs: { ...fs.promises, async writeFile(...args) {
    await fs.promises.writeFile(...args)
    written.resolve()
    await finish.promise
  }, async rm(...args) {
    await fs.promises.rm(...args)
    cleaned.resolve()
  } } })
  const writing = assert.rejects(remote.write('vault.json', Buffer.from('late')), code('offline'))
  await written.promise
  await writing
  finish.resolve()
  await cleaned.promise
  assert.deepEqual(fs.readdirSync(path.join(folder, ROOT_FOLDER)), [])
})

test('folder: temporary files are not listed, and those a crash left behind go after a day', async () => {
  const folder = newFolder(), remote = createFolderRemote({ folder }), inside = path.join(folder, ROOT_FOLDER)
  await remote.write('vault.json', Buffer.from('{}'))
  for (const name of ['~vault.json.0a1b2c3d.tmp', '~old.vcb.0a1b2c3d.tmp', 'someone.tmp']) fs.writeFileSync(path.join(inside, name), 'x')
  const old = new Date(Date.now() - 25 * 60 * 60_000)
  for (const name of ['~old.vcb.0a1b2c3d.tmp', 'someone.tmp']) fs.utimesSync(path.join(inside, name), old, old)
  assert.deepEqual(sorted(await remote.list()), ['someone.tmp 1', 'vault.json 2'])
  assert.deepEqual(fs.readdirSync(inside).sort(), ['someone.tmp', 'vault.json', '~vault.json.0a1b2c3d.tmp'])
})

test('folder: only a full path will do, and a file larger than ours is not read', async () => {
  for (const folder of ['', 'cloud', './cloud', undefined]) assert.throws(() => createFolderRemote({ folder }), code('invalid'))
  const folder = newFolder(), remote = createFolderRemote({ folder }), { path: place } = prepareBlob(Buffer.from('x'), KEYS)
  fs.mkdirSync(path.dirname(path.join(folder, ROOT_FOLDER, place)), { recursive: true })
  fs.writeFileSync(path.join(folder, ROOT_FOLDER, place), Buffer.alloc(8 * 1024 * 1024 + 1))
  await assert.rejects(remote.read(place), code('too_large'))
  assert.equal((await remote.read(place, { length: 12 })).length, 12)
})

// ---- only WebDAV ----

test('WebDAV: each answer has its meaning', async () => {
  const cases = [[403, 'forbidden'], [413, 'too_large'], [429, 'busy'], [423, 'busy'], [425, 'busy'], [503, 'busy'], [507, 'full'], [500, 'unexpected'], [418, 'unexpected'], [200, null]]
  for (const [status, expected] of cases) {
    const fake = await server(), remote = connect(fake)
    await remote.write('vault.json', Buffer.from('x'))
    fake.inject('PUT', { status, body: `<html>secret words of the server ${fake.password}</html>` }, 2)
    const writing = remote.write('vault.json', Buffer.from('y'))
    if (expected) await assert.rejects(writing, code(expected, error => !inspect(error).includes('secret')), String(status))
    else await writing
  }
})

test('WebDAV: what passes is tried again after a pause, a long pause is for the caller', async () => {
  const fake = await server(), waits = []
  const remote = connect(fake, { pauses: [1000, 4000], sleep: async ms => { waits.push(ms) } })
  fake.inject('PUT', { status: 503 })
  fake.inject('PUT', { status: 429, headers: { 'retry-after': '7' } })
  await remote.write('vault.json', Buffer.from('x'))
  assert.deepEqual(waits, [1000, 7000])
  for (const header of ['120', new Date(Date.now() + 120_000).toUTCString()]) {
    waits.length = fake.calls.length = 0
    fake.inject('PUT', { status: 503, headers: { 'retry-after': header } })
    await assert.rejects(remote.write('vault.json', Buffer.from('y')), code('busy', error => Math.abs(error.retryAfter - 120_000) < 3000))
    assert.deepEqual([waits.length, fake.calls.length], [0, 1])
  }
  fake.inject('PUT', { status: 503, headers: { 'retry-after': 'soon' } }, 3)
  await assert.rejects(remote.write('vault.json', Buffer.from('y')), code('busy', error => error.retryAfter === undefined))
  // Full is full.
  fake.calls.length = 0
  fake.inject('PUT', { status: 507 })
  await assert.rejects(remote.write('vault.json', Buffer.from('y')), code('full'))
  assert.equal(fake.calls.length, 1)
})

test('WebDAV: a refused password is sent once and never again', async () => {
  const fake = await server(), remote = connect(fake, { password: 'taken back' })
  await assert.rejects(remote.list(), code('denied'))
  for (const work of [() => remote.list(), () => remote.read('vault.json'), () => remote.write('vault.json', Buffer.from('x'))]) await assert.rejects(work(), code('denied'))
  assert.equal(fake.calls.length, 1)
  // Not even by those that were waiting for their turn.
  fake.calls.length = 0
  const crowd = connect(fake, { password: 'taken back' })
  for (const { reason } of await Promise.allSettled(Array.from({ length: 40 }, () => crowd.read('vault.json')))) code('denied')(reason)
  assert.ok(fake.calls.length <= 4, `sent ${fake.calls.length} times`)
})

test('WebDAV: a password never follows a redirect to another server', async () => {
  const fake = await server(), stranger = await server()
  for (const status of [301, 302, 303, 307, 308]) {
    for (const location of [`${stranger.url}remote.php/?token=abc`, stranger.url.replace('127.0.0.1', 'localhost'), 'https://example.com/']) {
      fake.inject('GET', { status, headers: { location } })
      await assert.rejects(connect(fake).read('vault.json'), code('redirected', error => error.address === new URL(location).origin + new URL(location).pathname && !inspect(error).includes('abc')))
    }
  }
  assert.equal(stranger.calls.length, 0)
  // On the same server it is only another way there, with what was to be uploaded.
  const remote = connect(fake)
  await remote.list()
  fake.inject('PUT', { status: 307, headers: { location: `${fake.prefix}Void%20Code/moved.json` } })
  await remote.write('vault.json', Buffer.from('moved'))
  assert.equal(String(fake.tree.get('Void Code/moved.json')), 'moved')
  // In a circle, or to nowhere.
  fake.inject('GET', { status: 302, headers: { location: '?' } }, 4)
  await assert.rejects(remote.read('vault.json'), code('unexpected'))
  for (const headers of [{}, { location: '' }, { location: 'http://' }, { location: 'javascript:alert(1)' }]) {
    fake.inject('GET', { status: 302, headers })
    await assert.rejects(remote.read('vault.json'), code('unexpected'), inspect(headers))
    fake.inject('PUT', { status: 302, headers })
    await assert.rejects(remote.write('vault.json', Buffer.from('lost')), code('unexpected'), inspect(headers))
  }
  assert.deepEqual([...fake.tree.keys()], ['', 'Void Code', 'Void Code/moved.json'])
})

test('WebDAV: name and password show up nowhere but in the header', async () => {
  const fake = await server({ user: 'ada.lovelace', password: 'Pässwort:mit Doppelpunkt' }), errors = []
  const remote = connect(fake)
  await remote.write('vault.json', Buffer.from('x'))
  for (const rule of [{ status: 401 }, { status: 500 }, { cutAfter: 0 }, { status: 302, headers: { location: 'http://10.0.0.1/' } }]) {
    fake.inject('GET', rule, 3)
    await connect(fake).read('vault.json').catch(error => errors.push(error))
  }
  await connect(fake, { address: 'http://127.0.0.1:1/' }).read('vault.json').catch(error => errors.push(error))
  for (const address of [`https://${fake.user}:geheim123@example.com/`, `ada.lovelace:geheim123@example.com`, 'https://ada:geheim123@exa mple']) {
    try {
      connect(fake, { address })
    } catch (error) {
      errors.push(error)
    }
  }
  assert.equal(errors.length, 8)
  const basic = Buffer.from(`${fake.user}:${fake.password}`).toString('base64')
  for (const seen of [...errors, remote]) {
    const text = inspect(seen, { depth: 9, showHidden: true }) + JSON.stringify(seen) + (seen.stack ?? '')
    for (const secret of [fake.password, basic, 'geheim123', 'ada.lovelace']) assert.equal(text.includes(secret), false, `${secret} in ${text}`)
  }
  assert.ok(fake.calls.every(call => !call.url.includes('ada.lovelace')))
  assert.throws(() => connect(fake, { name: 'a:b' }), code('invalid'))
  assert.throws(() => connect(fake, { password: undefined }), code('invalid'))
})

test('only https, http in the own network after asking, and a name that means someone else there is noticed', async () => {
  const at = (text, options) => checkedAddress(text, options).href
  assert.equal(at(' cloud.example.com '), 'https://cloud.example.com/')
  assert.equal(at('https://example.com:8443/dav?x=1#y'), 'https://example.com:8443/dav/')
  assert.equal(at('localhost:8080'), 'https://localhost:8080/')
  for (const local of ['http://192.168.1.5/dav', 'http://10.1.2.3', 'http://nas:5005/', 'http://nas.local', 'http://fritz.box/', 'http://nas.fritz.box/', 'http://[::ffff:192.168.1.5]/', 'http://[::1]:80', 'http://[fd00::1]/', 'http://127.0.0.1/', 'http://172.31.0.1/', 'http://[fe80::1]/']) {
    assert.throws(() => checkedAddress(local), code('insecure_local'), local)
    assert.ok(at(local, { localHttp: true }).startsWith('http://'), local)
  }
  for (const far of ['http://example.com', 'http://8.8.8.8/', 'http://172.32.0.1/', 'http://[2001:db8::1]/', 'http://[::ffff:8.8.8.8]/', 'http://0.0.0.0/', 'http://notfritz.box/', 'http://192.168.1.5.example.com/', 'http://3232235777.example/']) assert.throws(() => checkedAddress(far, { localHttp: true }), code('insecure'), far)
  for (const bad of ['', 'ftp://example.com', 'file:///C:/x', 'https://', 'a b', undefined]) assert.throws(() => checkedAddress(bad, { localHttp: true }), code('invalid'), String(bad))

  const fake = await server()
  const address = fake.address.replace('127.0.0.1', 'nas.local')
  const lookup = answer => mock.method(dns, 'lookup', (host, options, done) => process.nextTick(done, null, options.all ? answer.map(ip => ({ address: ip, family: 4 })) : answer[0], 4))
  for (const answer of [['203.0.113.7'], ['127.0.0.1', '203.0.113.7']]) {
    const stub = lookup(answer)
    await assert.rejects(connect(fake, { address }).list(), code('insecure'))
    stub.mock.restore()
  }
  assert.equal(fake.calls.length, 0)
  const stub = lookup(['127.0.0.1'])
  assert.deepEqual(await connect(fake, { address }).list(), [])
  stub.mock.restore()
})

test('https: a certificate nobody vouches for ends it before anything is sent, whatever the environment says', async t => {
  const fake = await server({ tls: true })
  t.after(() => { delete process.env.NODE_TLS_REJECT_UNAUTHORIZED })
  for (const unauthorized of [undefined, '0']) {
    if (unauthorized) process.env.NODE_TLS_REJECT_UNAUTHORIZED = unauthorized
    const remote = connect(fake, { ca: undefined })
    const all = await Promise.allSettled([remote.list(), remote.read('vault.json'), remote.read('other.json')])
    for (const { reason } of all) code('certificate')(reason)
  }
  assert.equal(fake.calls.length, 0)
  // The right certificate, but for another name.
  const stub = mock.method(dns, 'lookup', (host, options, done) => process.nextTick(done, null, options.all ? [{ address: '127.0.0.1', family: 4 }] : '127.0.0.1', 4))
  await assert.rejects(connect(fake, { address: fake.address.replace('127.0.0.1', 'cloud.example') }).list(), code('certificate'))
  stub.mock.restore()
  assert.deepEqual(await connect(fake).list(), [])
})

test('WebDAV: a create whose answer got lost is still ours, and one that lost the race is not', async () => {
  const fake = await server(), remote = connect(fake)
  fake.inject('PUT', { lose: true })
  assert.equal(await remote.create('vault.json', Buffer.from('ours')), true)
  assert.deepEqual(fake.calls.filter(call => call.method === 'PUT').map(call => call.status), [201, 412])
  fake.inject('PUT', { before: () => fake.tree.set('Void Code/late.json', Buffer.from('theirs')) })
  assert.equal(await remote.create('late.json', Buffer.from('ours')), false)
  assert.equal(String(fake.tree.get('Void Code/late.json')), 'theirs')
})

test('WebDAV: a server that writes over the first vault.json is found out by the second look', async () => {
  const fake = await server({ ignoreIfNoneMatch: true }), remote = connect(fake)
  let pauses = 0
  // The other PC had looked before us and is slow with its upload.
  const placed = await placeVault(remote, Buffer.from('ours'), { sleep: async () => { pauses++; fake.tree.set('Void Code/vault.json', Buffer.from('theirs')) } })
  assert.deepEqual([String(placed.file), placed.ours, pauses], ['theirs', false, 1])
  assert.equal(await remote.create('vault.json', Buffer.from('ours')), false, 'one that is there is never written over')
  assert.equal(fake.calls.filter(call => call.method === 'PUT').length, 1)
})

test('WebDAV: a list or a file that is cut off is asked for again, and never taken for all there is', async () => {
  const fake = await server(), remote = connect(fake)
  await remote.write('blobs/ab/one.vcb', crypto.randomBytes(5000))
  for (const cutAfter of [0, 100, 300]) {
    fake.inject('PROPFIND', { cutAfter })
    assert.equal((await remote.list()).length, 1)
    fake.inject('PROPFIND', { cutAfter }, 2)
    await assert.rejects(remote.list(), code('offline'))
  }
  fake.inject('GET', { cutAfter: 100 })
  assert.equal((await remote.read('blobs/ab/one.vcb')).length, 5000)
  fake.inject('GET', { cutAfter: 100 }, 2)
  await assert.rejects(remote.read('blobs/ab/one.vcb'), code('offline'))
  // Another part than the one asked for, or only a part when all was asked for.
  for (const [range, options] of [['bytes 5-9/5000', { length: 12 }], ['bytes 0-9/5000', {}], [undefined, { length: 12 }]]) {
    fake.inject('GET', { status: 206, headers: range ? { 'content-range': range } : {}, body: 'some bytes' })
    await assert.rejects(remote.read('blobs/ab/one.vcb', options), code('unexpected'), range)
  }
  // Whole as an answer, but not as a list.
  fake.inject('PROPFIND', { status: 207, body: '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/x/</d:href>' })
  await assert.rejects(remote.list(), code('no_cloud'))
})

test('WebDAV: a server that says nothing is given up, and one that says too much is stopped', async () => {
  const fake = await server(), remote = connect(fake)
  fake.inject('GET', { hang: true }, 2)
  await assert.rejects(connect(fake, { timeoutMs: 100 }).read('vault.json'), code('offline', error => error.message.includes('ETIMEDOUT')))
  const { path: place } = prepareBlob(Buffer.from('x'), KEYS)
  fake.inject('GET', { status: 200, body: Buffer.alloc(8 * 1024 * 1024 + 1) })
  await assert.rejects(remote.read(place), code('too_large'))
})

test('WebDAV: what is no WebDAV is called that, and a folder removed in between is made again', async () => {
  for (const [status, body] of [[200, '<!DOCTYPE html><html><body>Hello</body></html>'], [405, ''], [501, ''], [207, 'nothing'], [404, '']]) {
    const fake = await server()
    fake.inject(() => true, { status, body }, 100)
    await assert.rejects(connect(fake).list(), code('no_cloud'), String(status))
    if (status === 404) await assert.rejects(connect(fake).write('vault.json', Buffer.from('x')), code('no_cloud'))
  }
  const late = await server(), remote = connect(late)
  await remote.write('blobs/ab/one.vcb', Buffer.from('1'))
  late.tree.delete('Void Code/blobs/ab/one.vcb')
  for (const folder of ['Void Code/blobs/ab', 'Void Code/blobs', 'Void Code']) late.tree.delete(folder)
  await remote.write('blobs/ab/two.vcb', Buffer.from('2'))
  assert.deepEqual(sorted(await remote.list()), ['blobs/ab/two.vcb 1'])
})

test('WebDAV: a list without the folder itself is read all the same, or refused, but never empty', async () => {
  const fake = await server(), remote = connect(fake)
  const listing = (...entries) => `<multistatus xmlns="DAV:">${entries.map(([href, folder]) => `<response><href>${href}</href><propstat><prop><resourcetype>${folder ? '<collection/>' : ''}</resourcetype><getcontentlength>5</getcontentlength></prop><status>HTTP/1.1 200 OK</status></propstat></response>`).join('')}</multistatus>`
  const answers = (...entries) => fake.inject('PROPFIND', { status: 207, body: listing(...entries) })
  const own = `${fake.prefix}Void%20Code/`
  answers([`${own}vault.json`], [`${own}other.json`])
  assert.deepEqual(sorted(await remote.list()), ['other.json 5', 'vault.json 5'])
  // Below a path we do not know: files, folders, another folder, no address that can be read.
  for (const strange of [[['/x/vault.json'], ['/x/other.json']], [['/x/blobs/', true]], [['/x/blobs/', true], ['/x/devices/', true]], [['%']], [['/x/Void%20Code']]]) {
    answers(...strange)
    await assert.rejects(remote.list(), code('unexpected'), inspect(strange))
  }
  answers(['/x/Void%20Code/', true], ['/x/Void%20Code/vault.json'], ['/y/Void%20Code/foreign.json'], ['/x/Void%20Code/deep/er.json'])
  assert.deepEqual(sorted(await remote.list()), ['vault.json 5'])
  // Names that would be a way out as a path.
  answers([own, true], ...['..%2F..%2Fx.json', '..%5Cx.json', '%2e%2e/x.json', '%2Fetc', 'x%00.json', '%2e%2e'].map(name => [own + name]), [`${own}fine.json`])
  assert.deepEqual(sorted(await remote.list()), ['fine.json 5'])
})

test('WebDAV: folders are made once, and no more than four requests are on the way', async () => {
  const fake = await server(), remote = connect(fake)
  let open = 0, most = 0
  fake.inject('PUT', { before: async () => {
    most = Math.max(most, ++open)
    await new Promise(resolve => setTimeout(resolve, 5))
    open--
  } }, 40)
  await Promise.all(Array.from({ length: 40 }, (_, i) => remote.write(`blobs/ab/${i}.vcb`, Buffer.from('x'))))
  assert.equal(fake.calls.filter(call => call.method === 'MKCOL').length <= 5, true, fake.methods().join(' '))
  assert.ok(most <= 4, `${most} at once`)
  const second = connect(fake)
  await second.list()
  fake.calls.length = 0
  await second.write('blobs/ab/more.vcb', Buffer.from('x'))
  assert.deepEqual(fake.methods(), ['PUT'], 'what the list has shown needs no MKCOL')
})

test('the answer of PROPFIND: cut off anywhere it counts as nothing, and strange ones do no harm', () => {
  const xml = '<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/a%20b/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>' +
    '<D:response><D:href>/a%20b/x&amp;y&#x41;</D:href><D:propstat><D:prop><D:getcontentlength> 12 </D:getcontentlength><D:resourcetype/></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>'
  assert.deepEqual(readMultistatus(xml), [{ href: '/a%20b/', folder: true, size: null }, { href: '/a%20b/x&yA', folder: false, size: 12 }])
  for (let length = 0; length < xml.length; length++) assert.equal(readMultistatus(xml.slice(0, length)), null, `${length}`)
  for (const strange of ['', 'text', '<html></html>', '<a><multistatus></multistatus></a>', '<multistatus></response></multistatus>', '<multistatus><!-- </multistatus>', '<multistatus><![CDATA[</multistatus>']) assert.equal(readMultistatus(strange), null, strange)
  assert.deepEqual(readMultistatus('<!DOCTYPE x [<!ENTITY a "b">]><multistatus><response><href>&a;&#x110000;</href></response></multistatus>'), [{ href: '&a;&#x110000;', folder: false, size: null }], 'nothing is expanded')
  assert.deepEqual(readMultistatus('<multistatus/>'), null)
  assert.deepEqual(readMultistatus('<multistatus><response><href>/x</href><propstat><prop><getcontentlength>5</getcontentlength><owner><href>/people/ada</href></owner></prop><status>HTTP/1.1 200 OK</status></propstat>' +
    '<propstat><prop><getcontentlength>999</getcontentlength><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 404 Not Found</status></propstat></response></multistatus>'), [{ href: '/x', folder: false, size: 5 }], 'only what was found, and only the address of the entry')
  const start = performance.now()
  assert.equal(readMultistatus(`<multistatus>${'<a "'.repeat(500_000)}`), null)
  assert.ok(performance.now() - start < 2000)
})

// ---- signing in to a Nextcloud ----

const patient = more => ({ localHttp: true, pauses: [1], sleep: async () => {}, ...more })

test('Nextcloud: the login in the browser gives a password of our own, with which the files are reached and which goes back', async () => {
  const fake = await server({ user: 'ada@example.com', prefix: '/remote.php/dav/files/ada%20l/' })
  fake.login.userId = 'ada l'
  const login = await startLogin(`${fake.url}index.php/apps/files/?dir=/`, patient({ device: 'Büro-PC' }))
  assert.equal(login.url, `${fake.url}login/v2/flow/${'f'.repeat(32)}`)
  assert.equal(fake.login.agent, 'Void Code (B?ro-PC)', 'the name in the list of Nextcloud')
  const waiting = login.wait()
  while (fake.login.polls < 3) await new Promise(resolve => setTimeout(resolve, 5))
  fake.inject('POST', { lose: true })
  fake.inject('POST', { status: 503 })
  await new Promise(resolve => setTimeout(resolve, 20))
  fake.login.grant = {}
  const found = await waiting
  assert.deepEqual(found, { address: fake.url, name: 'ada@example.com', password: fake.password, userId: 'ada l' })
  const { address, name, password, userId } = found
  const remote = createWebdavRemote({ address: nextcloudFiles(new URL(address), userId), name, password, localHttp: true })
  await remote.write('vault.json', Buffer.from('{}'))
  assert.equal(remote.close(), undefined)
  assert.equal(String(fake.tree.get('Void Code/vault.json')), '{}')
  assert.equal(await disconnect(found, patient()), true)
  assert.equal(fake.login.revoked, true)
  assert.equal(await disconnect(found, patient()), true, 'it was taken back in Nextcloud already')
  fake.login.revoked = false
  fake.login.notApp = true
  assert.equal(await disconnect(found, patient()), false)
})

test('Nextcloud: found behind the redirect of its server', async () => {
  const fake = await server()
  const front = http.createServer((request, response) => response.writeHead(301, { location: `${fake.url}status.php` }).end())
  await new Promise(resolve => front.listen(0, '127.0.0.1', resolve))
  const login = await startLogin(`http://127.0.0.1:${front.address().port}/`, patient())
  assert.ok(login.url.startsWith(fake.url))
  login.cancel()
  front.close()
  fake.inject('GET', { status: 302, headers: { location: 'http://example.com/nextcloud/status.php' } })
  await assert.rejects(startLogin(fake.url, patient()), code('insecure'), 'not from https or the own network to http on the internet')
})

test('Nextcloud: what is none, one in maintenance, and a login that is not finished', async () => {
  const fake = await server()
  fake.login.maintenance = true
  await assert.rejects(startLogin(fake.url, patient()), code('busy'))
  fake.login.maintenance = false
  for (const [match, rule] of [['GET', { status: 404 }], ['GET', { status: 200, body: '<html>' }], ['GET', { status: 200, body: 'null' }], ['POST', { status: 404 }], ['POST', { status: 200, body: '{"login":"https://x"}' }]]) {
    fake.inject(match, rule)
    await assert.rejects(startLogin(fake.url, patient()), code('no_cloud'), inspect(rule))
  }
  await assert.rejects(startLogin('http://127.0.0.1:1', patient()), code('offline'))
  let time = 1000
  const late = await startLogin(fake.url, patient({ now: () => time, sleep: async ms => { time += ms } }))
  await assert.rejects(late.wait(), code('expired'))
  assert.ok(fake.login.polls >= 590 && fake.login.polls <= 610, `${fake.login.polls} questions in 20 minutes`)
  const cancelled = await startLogin(fake.url, patient({ sleep: undefined }))
  setTimeout(() => cancelled.cancel(), 30)
  await assert.rejects(cancelled.wait(), code('expired'))
  const stop = new AbortController(), reason = new Error('closed')
  const stopped = await startLogin(fake.url, patient({ sleep: undefined, signal: stop.signal }))
  setTimeout(() => stop.abort(reason), 30)
  await assert.rejects(stopped.wait(), error => error === reason)
})

test('Nextcloud: the token goes to no other server, and a server that is wrong about its own address does not matter', async () => {
  const fake = await server(), stranger = await server()
  fake.login.calls = stranger.url.slice(0, -1).replace('127.0.0.1', 'localhost')
  await assert.rejects(startLogin(fake.url, patient()), code('redirected', error => !inspect(error).includes(fake.login.token)))
  assert.equal(stranger.calls.length, 0)
  // Behind a proxy it takes itself for http, or for another port.
  fake.login.calls = 'https://127.0.0.1:9'
  const login = await startLogin(fake.url, patient())
  assert.ok(login.url.startsWith(fake.url))
  fake.login.grant = {}
  assert.equal((await login.wait()).address, fake.url)
})

test('Nextcloud: a password that comes and cannot be used is given back', async () => {
  for (const spoil of [fake => { fake.login.grant = { server: 'https://elsewhere.example' } }, fake => {
    fake.login.grant = {}
    fake.inject(call => call.url.includes('cloud/user'), { status: 500 }, 5)
  }]) {
    const fake = await server(), login = await startLogin(fake.url, patient())
    spoil(fake)
    await assert.rejects(login.wait(), error => error instanceof CloudSyncError && !inspect(error).includes(fake.password))
    assert.equal(fake.login.revoked, true)
  }
  // Also when the user stops just after it has come.
  const fake = await server(), stop = new AbortController(), login = await startLogin(fake.url, patient({ signal: stop.signal }))
  fake.login.grant = {}
  fake.inject(call => call.url.includes('cloud/user'), { before: () => stop.abort(new Error('stopped')) })
  await assert.rejects(login.wait(), /stopped/)
  assert.equal(fake.login.revoked, true)
})
