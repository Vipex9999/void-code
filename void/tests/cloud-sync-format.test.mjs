// Cloud Sync's format (void/features/cloud-sync/lib): keys, vault.json, contents, manifests and versions. The fixed
// vectors are files as they lie in someone's cloud: when one of them fails, the code is wrong, not the vector.
//   node --test void/tests/cloud-sync-format.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { inspect } from 'node:util'
import { deriveKeys, HEADER_BYTES, LIMITS, open, seal, sealPacked, VERSION } from '../features/cloud-sync/lib/crypto.mjs'
import { blobName, blobPath, joinPieces, openBlob, parseBlobPath, PIECE_BYTES, pieces, prepareBlob } from '../features/cloud-sync/lib/blobs.mjs'
import { changePassword, createVault, isPasswordLongEnough, MAX_VAULT_BYTES, normalizePassword, openVault, readVault, suggestPassword, verifyVault, wrap } from '../features/cloud-sync/lib/vault.mjs'
import { KEEP_UNUSED_MS, manifestPath, namedBlobs, newestManifest, nextNumber, openManifest, outdatedManifests, parseManifestPath, sealManifest, sweep } from '../features/cloud-sync/lib/manifest.mjs'
import { advance, compare, isClock, merge, newest } from '../features/cloud-sync/lib/vector.mjs'

const A = '11'.repeat(16), B = '22'.repeat(16), C = '33'.repeat(16)
const F = '0f'.repeat(32), G = '1e'.repeat(32), H = '2d'.repeat(32)
const PASSWORD = 'Grüße aus der Küche'
const code = expected => error => {
  assert.equal(error.name, 'CloudSyncError', error.stack)
  assert.equal(error.code, expected, error.message)
  return true
}
const flip = (bytes, at) => {
  const copy = Buffer.from(bytes)
  copy[at] ^= 1
  return copy
}

// ---- fixed vectors: format 1 ----

const VAULT_ID = '000102030405060708090a0b0c0d0e0f'
const DATA_KEY = Buffer.from('202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f', 'hex')
const KEYS = deriveKeys(VAULT_ID, DATA_KEY)
const VAULT_FILE = Buffer.from(`{
  "format": "void-code-cloud-sync",
  "version": 1,
  "id": "000102030405060708090a0b0c0d0e0f",
  "revision": 3,
  "kdf": "scrypt",
  "N": 131072,
  "r": 8,
  "p": 1,
  "salt": "QEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEA=",
  "cipher": "aes-256-gcm",
  "nonce": "QUFBQUFBQUFBQUFB",
  "key": "R5XAOIHTUEhot14hWPID9YhRg1+xmkktkcB9evtUg60=",
  "tag": "dKaSRzTxzYb5eNmy1F1i+A==",
  "proof": "F7O3hmxeUfi4TOIx83qIGm4NQTM2PauE+gRS1/IU36E=",
  "check": "dDwcZ1JzbpujPEnKFtxCoDk4jzXNZ3EtHAHq2fKmpPo="
}
`)
const BLOB_NAME = '9a648f36ef9d50164a5488c42a4b1bebb984c30d016797b30fea8f00e921c2f4'
// "Void Code" as gzip writes it without compressing, so that no version of zlib has a say in the vector.
const BLOB_PACKED = Buffer.from('1f8b08000000000000ff010900f6ff566f696420436f646581b5635409000000', 'hex')
const BLOB_FILE = Buffer.from('564343530101000000000020000102030405060708090a0b0c0d0e0ff320171c999568b89b49e7e28012b43259c26299d49c3799756122d8717022fb' +
  '5050505050505050505050503472a3c93ec9d05734ba357977146c6f59bde5882f2d01c3fc5d0138d3b2a2a9e257d1168b6c8bc6747bccebffe672fe', 'hex')
const MANIFEST_FILE = Buffer.from('VkNDUwECAAAAAAHPAAECAwQFBgcICQoLDA0ODz0KrGVbOYRgdV0ZfBZ/IKP0v1FLtDfWIxBEVH6m9TP0UVFRUVFRUVFRUVFRO4HIz7YiqxziOdR8I/xvnMAZpkH+pD/ZIrXY/7/IvuqRocJidfj8cX9OsczLC7csaoYSeb+rNvdwHffPDuQkIb5yJNtXFjfB0xMhDy63hzQJXy1iFrRZEKZbjzPTeETkZoE2ON2odZA8dIAz62C86zzzckri40jnkmm2lVXFgieNP8xe/EXBL3f34ScPyeeJ4quWAM042kFik/Z5/ipLrZL15/2yn0ntzcv9t93cOA06RsSWB7oke/nIKAquaeUAGNaUvIXQY/tMbSHdJgA0f9/tz3Cq9maqfuogz5eLuCyxMeimULGnng2p2OSwO1DSIhUE3x0slDCE4vI1EWyIminrz9+3zJz5Y6F+zET66fkxClDuL1WAWSWAyEd0gbMYH+rsH+sX339UXIyx8Z/F6NFi0qsLBgYrVaWo7afDzw6E7Oxl0fxHaf+ePm6vVkndgPsyQa44FcLXVZQKNTjCpDE0M3B6TSVTMbq25CZxeTZuTO9IAygF7V4c+ElDQTZeODVE+gCnZBDiNxmf81iUqE4o9LOBosFT+IRy3vKQd95pPeOhDURbZygzfydDGnl1V1yyDeoK/Ka9/Y+57EPsvRm7Nmbh4d/xO1UWD4BPJr6GDrelnnBq7Xj8SSZNIKE=', 'base64')
const MANIFEST = {
  device: { id: A, name: 'Laptop' },
  number: 7,
  writtenAt: 1_780_000_000_000,
  packages: [{ id: 'thread-1', clock: { [A]: 2 }, fingerprint: 'ab'.repeat(32), schema: 135, needs: [], parts: [{ role: 'rows', size: 9, blobs: [BLOB_NAME] }], info: { title: 'Küche' } }],
  projects: [],
}

test('fixed vector: the working keys', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(KEYS).map(([name, key]) => [name, key.toString('hex')])), {
    vault: VAULT_ID,
    content: '8d0e12a66721971829720452c7907a59889a0c037640f2f17c6d99576103442e',
    manifest: '7b174cc1a1d1b0f3421c9d1e935723048916ac51f7fd532842413e4fdbb41f22',
    name: '30d0bd01b7234690a7306085491f201457f604fd7b7ba6df983a50ad61b86b62',
    proof: 'ee74bcf03262c7779d797ea1ad93677c47bda7eeb0cfc5f11e97a536b8892e77',
  })
})

test('fixed vector: vault.json is written like this and opens with its password, typed on any keyboard', async () => {
  let next = 0x40
  const written = await wrap({ id: VAULT_ID, revision: 3, dataKey: DATA_KEY, password: PASSWORD, random: length => Buffer.alloc(length, next++) })
  assert.equal(written.toString(), VAULT_FILE.toString())
  // macOS hands over "ü" as two characters, and a copied password brings a line break along.
  assert.deepEqual(await openVault(VAULT_FILE, ` ${PASSWORD.normalize('NFD')}\r\n`), { id: VAULT_ID, revision: 3, dataKey: DATA_KEY })
})

test('fixed vector: a content', async () => {
  assert.equal(blobName(Buffer.from('Void Code'), KEYS), BLOB_NAME)
  const path = `blobs/9a/${BLOB_NAME}.vcb`
  assert.equal(blobPath(BLOB_NAME), path)
  assert.deepEqual(sealPacked(BLOB_PACKED, { kind: 'content', path, keys: KEYS, nonce: Buffer.alloc(12, 0x50) }), BLOB_FILE)
  assert.equal((await openBlob(BLOB_FILE, BLOB_NAME, KEYS)).toString(), 'Void Code')
})

test('fixed vector: a manifest', async () => {
  assert.equal(manifestPath(A, 7), `devices/${A}/0000000007.vcm`)
  assert.deepEqual(await openManifest(MANIFEST_FILE, { device: A, number: 7 }, KEYS), MANIFEST)
})

test('a file can be read from its description alone, with nothing of ours', () => {
  const key = Buffer.from(crypto.hkdfSync('sha256', DATA_KEY, Buffer.from(VAULT_ID, 'hex'), 'void-code/cloud-sync/v1/content', 32))
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, BLOB_FILE.subarray(60, 72))
  decipher.setAAD(BLOB_FILE.subarray(0, 72))
  decipher.setAuthTag(BLOB_FILE.subarray(-16))
  assert.equal(zlib.gunzipSync(Buffer.concat([decipher.update(BLOB_FILE.subarray(72, -16)), decipher.final()])).toString(), 'Void Code')
  assert.equal(BLOB_FILE.subarray(28, 60).toString('hex'), crypto.createHash('sha256').update(`blobs/9a/${BLOB_NAME}.vcb`).digest('hex'))
})

// ---- the password and vault.json ----

test('there is no vault without a password, and none with a short one', async () => {
  for (const password of [undefined, null, '', '           ', 'elf Zeichen', ' kurz        ', 123456789012]) await assert.rejects(createVault(password), code('weak_password'), String(password))
  await assert.rejects(changePassword(VAULT_FILE, { id: VAULT_ID, dataKey: DATA_KEY }, 'zu kurz'), code('weak_password'))
  assert.equal(isPasswordLongEnough('zwölfzeichen'), true)
  // Characters count, not what they take in memory.
  assert.equal(isPasswordLongEnough('😀'.repeat(6)), false)
  assert.equal(normalizePassword('a\u00a0b\u3000c'), 'a b c')
})

test('a suggested password is long enough, comes back as it was, and is another one each time', () => {
  const suggested = Array.from({ length: 50 }, suggestPassword)
  for (const password of suggested) {
    assert.match(password, /^[a-hj-km-np-z2-9]{5}(-[a-hj-km-np-z2-9]{5}){3}$/)
    assert.equal(normalizePassword(password), password)
  }
  assert.equal(new Set(suggested).size, 50)
})

test('a wrong password is one thing, a damaged vault.json another', async () => {
  for (const password of ['Grüße aus der Kuche', 'grüße aus der küche', 'Grüße  aus der Küche', '', undefined]) await assert.rejects(openVault(VAULT_FILE, password), code('wrong_password'), String(password))
  const text = VAULT_FILE.toString()
  // Every value, also those that are not secret: changed, taken away, or of another type.
  const doc = JSON.parse(text)
  for (const field of Object.keys(doc).filter(name => name !== 'format')) {
    const { [field]: value, ...without } = doc
    const changed = typeof value === 'number' ? value * 2 || 0 : `${value[0] === 'A' ? 'B' : 'A'}${value.slice(1)}`
    const expected = field === 'version' ? 'too_new' : 'altered'
    assert.throws(() => readVault(Buffer.from(JSON.stringify({ ...doc, [field]: changed }))), code(expected), field)
    for (const wrong of [without, { ...doc, [field]: null }, { ...doc, [field]: [value] }]) assert.throws(() => readVault(Buffer.from(JSON.stringify(wrong))), code('altered'), field)
  }
})

test('vault.json cut off anywhere is "not there yet", never "wrong password"', () => {
  const whole = VAULT_FILE.toString().trimEnd()
  for (let length = 0; length < whole.length; length++) assert.throws(() => readVault(Buffer.from(whole.slice(0, length))), code('truncated'), `${length} bytes`)
  assert.throws(() => readVault(Buffer.alloc(500)), code('truncated'))
  assert.throws(() => readVault(Buffer.concat([VAULT_FILE.subarray(0, 100), Buffer.alloc(300)])), code('truncated'))
})

test('vault.json: a newer format, a foreign file, and a harmless rewrite by an editor', () => {
  assert.throws(() => readVault(Buffer.from('{"format":"void-code-cloud-sync","version":2,"anything":{}}')), code('too_new'))
  for (const foreign of ['<!DOCTYPE html><html></html>', '{"a":1}', '[]', 'null', '{}']) assert.throws(() => readVault(Buffer.from(foreign)), error => ['not_ours', 'truncated'].includes(error.code), foreign)
  assert.throws(() => readVault(Buffer.from('<!DOCTYPE html><html></html>')), code('not_ours'))
  assert.throws(() => readVault(Buffer.alloc(MAX_VAULT_BYTES + 1, ' ')), code('too_large'))
  assert.equal(readVault(Buffer.from(`\uFEFF${VAULT_FILE.toString().replaceAll('\n', '\r\n')}`)).id, VAULT_ID)
  assert.equal(readVault(Buffer.from(JSON.stringify({ ...JSON.parse(VAULT_FILE), hint: 'from a later version' }))).id, VAULT_ID)
})

test('someone without the key cannot hand a PC another vault.json, a weaker one, or one that takes all its memory', async () => {
  const doc = JSON.parse(VAULT_FILE)
  const FIELDS = ['format', 'version', 'id', 'revision', 'kdf', 'N', 'r', 'p', 'salt', 'cipher', 'nonce', 'key', 'tag', 'proof']
  const forged = change => {
    const next = { ...doc, ...change }
    next.check = crypto.createHash('sha256').update(JSON.stringify(FIELDS.map(field => next[field]))).digest('base64')
    return Buffer.from(JSON.stringify(next))
  }
  assert.equal(readVault(forged({})).check, doc.check, 'the check is made as described')
  for (const change of [{ N: 2 ** 14 }, { N: 2 ** 21 }, { N: 2 ** 30 }, { N: 131073 }, { r: 1 }, { p: 1000 }, { kdf: 'none' }, { cipher: 'none' }]) assert.throws(() => readVault(forged(change)), code('altered'), JSON.stringify(change))
  assert.throws(() => verifyVault(forged({ revision: 9 }), { id: VAULT_ID, dataKey: DATA_KEY }), code('altered'))
  await assert.rejects(openVault(forged({ revision: 9 }), PASSWORD), code('wrong_password'))
  assert.throws(() => verifyVault(VAULT_FILE, { id: VAULT_ID, dataKey: Buffer.alloc(32, 1) }), code('altered'))
  await assert.rejects(openVault(forged({ proof: Buffer.alloc(32, 1).toString('base64') }), PASSWORD), code('altered'))
})

test('a vault.json a later version made harder to guess opens in this one', async () => {
  // Made from the description alone, with twice the memory of today's.
  const list = (doc, fields) => JSON.stringify(fields.map(field => doc[field]))
  const HEADER = ['format', 'version', 'id', 'revision', 'kdf', 'N', 'r', 'p', 'salt'], WRAPPED = [...HEADER, 'cipher', 'nonce', 'key', 'tag']
  const doc = { ...JSON.parse(VAULT_FILE), N: 2 ** 18 }
  const key = crypto.scryptSync(PASSWORD.normalize('NFC'), Buffer.from(doc.salt, 'base64'), 32, { N: doc.N, r: 8, p: 1, maxmem: 2 ** 29 })
  const cipher = crypto.createCipheriv('aes-256-gcm', key, Buffer.from(doc.nonce, 'base64'))
  cipher.setAAD(Buffer.from(list(doc, HEADER)))
  doc.key = Buffer.concat([cipher.update(DATA_KEY), cipher.final()]).toString('base64')
  doc.tag = cipher.getAuthTag().toString('base64')
  doc.proof = crypto.createHmac('sha256', KEYS.proof).update(list(doc, WRAPPED)).digest('base64')
  doc.check = crypto.createHash('sha256').update(list(doc, [...WRAPPED, 'proof'])).digest('base64')
  assert.deepEqual((await openVault(Buffer.from(JSON.stringify(doc)), PASSWORD)).dataKey, DATA_KEY)
})

test('a new password: the data key stays, the old password no longer opens it, an older vault.json is noticed', async () => {
  const stored = { id: VAULT_ID, dataKey: DATA_KEY, revision: 3 }
  const changed = await changePassword(VAULT_FILE, stored, 'ein ganz neues Passwort')
  assert.equal(changed.revision, 4)
  assert.deepEqual((await openVault(changed.file, 'ein ganz neues Passwort')).dataKey, DATA_KEY)
  await assert.rejects(openVault(changed.file, PASSWORD), code('wrong_password'))
  assert.equal(verifyVault(changed.file, stored).revision, 4)
  assert.throws(() => verifyVault(VAULT_FILE, { ...stored, revision: 4 }), code('rolled_back'))
  assert.notEqual(readVault(changed.file).salt, readVault(VAULT_FILE).salt)
})

test('two PCs at vault.json at the same moment: either file keeps all data, and two new vaults are told apart', async () => {
  const stored = { id: VAULT_ID, dataKey: DATA_KEY, revision: 3 }
  const [one, two] = await Promise.all([changePassword(VAULT_FILE, stored, 'Passwort von PC eins'), changePassword(VAULT_FILE, stored, 'Passwort von PC zwei')])
  assert.deepEqual((await openVault(one.file, 'Passwort von PC eins')).dataKey, (await openVault(two.file, 'Passwort von PC zwei')).dataKey)

  const [first, second] = await Promise.all([createVault(PASSWORD), createVault(PASSWORD)])
  assert.notEqual(first.id, second.id)
  assert.notDeepEqual(first.dataKey, second.dataKey)
  assert.throws(() => verifyVault(second.file, first), code('other_vault'))
  const blob = prepareBlob(Buffer.from('from the first vault'), deriveKeys(first.id, first.dataKey))
  await assert.rejects(openBlob(await blob.file(), blob.name, deriveKeys(second.id, second.dataKey)), code('other_vault'))
})

// ---- contents ----

test('contents: there and back, from nothing at all up to the largest one that does not compress', async () => {
  for (const plain of [Buffer.alloc(0), Buffer.from('ä'), Buffer.alloc(100_000, 'abc'), crypto.randomBytes(LIMITS.content.plain)]) {
    const blob = prepareBlob(plain, KEYS)
    const file = await blob.file()
    assert.ok(file.length <= LIMITS.content.file, `${file.length} bytes`)
    assert.ok((await openBlob(file, blob.name, KEYS)).equals(plain))
  }
  await assert.rejects(prepareBlob(Buffer.alloc(LIMITS.content.plain + 1), KEYS).file(), code('too_large'))
  const large = Buffer.alloc(LIMITS.content.file - HEADER_BYTES - 16 + 1)
  assert.throws(() => sealPacked(large, { kind: 'content', path: blobPath(BLOB_NAME), keys: KEYS }), code('too_large'))
  const header = Buffer.from(BLOB_FILE.subarray(0, HEADER_BYTES))
  header.writeUInt32BE(large.length, 8)
  await assert.rejects(openBlob(Buffer.concat([header, large, Buffer.alloc(16, 1)]), BLOB_NAME, KEYS), code('too_large'))
  // A small file that would unpack to more than one may hold stops there instead of filling the memory.
  const path = blobPath(BLOB_NAME)
  const bomb = sealPacked(zlib.gzipSync(Buffer.alloc(LIMITS.content.plain + 1)), { kind: 'content', path, keys: KEYS })
  await assert.rejects(open(bomb, { kind: 'content', path, keys: KEYS }), code('too_large'))
  await assert.rejects(open(sealPacked(Buffer.from('not gzip'), { kind: 'content', path, keys: KEYS }), { kind: 'content', path, keys: KEYS }), code('altered'))
})

test('two PCs store the same content at the same moment: the same name, and either file opens', async () => {
  const plain = Buffer.from('the same picture in two threads')
  const [one, two] = [prepareBlob(plain, KEYS), prepareBlob(plain, KEYS)]
  assert.equal(one.path, two.path)
  const [first, second] = await Promise.all([one.file(), two.file()])
  assert.notDeepEqual(first, second, 'never the same nonce')
  for (const file of [first, second]) assert.deepEqual(await openBlob(file, one.name, KEYS), plain)
  assert.notEqual(blobName(plain, deriveKeys(VAULT_ID, Buffer.alloc(32, 7))), one.name, 'another vault, another name')
})

test('a content that is cut off anywhere is "not there yet"', async () => {
  for (let length = 0; length < BLOB_FILE.length; length++) await assert.rejects(openBlob(BLOB_FILE.subarray(0, length), BLOB_NAME, KEYS), code('truncated'), `${length} bytes`)
  // Space that is reserved and not filled yet: all of it, or from some point on.
  await assert.rejects(openBlob(Buffer.alloc(BLOB_FILE.length), BLOB_NAME, KEYS), code('truncated'))
  for (const from of [HEADER_BYTES, 90, BLOB_FILE.length - 16]) await assert.rejects(openBlob(Buffer.concat([BLOB_FILE.subarray(0, from), Buffer.alloc(BLOB_FILE.length - from)]), BLOB_NAME, KEYS), code('truncated'), `zeros from ${from}`)
})

test('a changed content is refused, whichever byte it is', async () => {
  const expected = at => at < 4 ? 'not_ours' : at === 4 ? 'altered' : at === 5 ? 'swapped' : at < 8 ? 'altered' : at < 12 ? null : at < 28 ? 'other_vault' : at < 60 ? 'swapped' : 'altered'
  for (let at = 0; at < BLOB_FILE.length; at++) {
    // A changed length says "longer than it is" or "shorter than it is".
    await assert.rejects(openBlob(flip(BLOB_FILE, at), BLOB_NAME, KEYS), expected(at) ? code(expected(at)) : error => ['truncated', 'altered'].includes(error.code), `byte ${at}`)
  }
  await assert.rejects(openBlob(Buffer.concat([BLOB_FILE, Buffer.from([0])]), BLOB_NAME, KEYS), code('altered'))
  await assert.rejects(openBlob(Buffer.from('<html>Too many requests</html>'), BLOB_NAME, KEYS), code('not_ours'))
})

test('swapped contents, a content as a manifest, and one relabelled for another place', async () => {
  const other = prepareBlob(Buffer.from('another content'), KEYS)
  const file = await other.file()
  await assert.rejects(openBlob(file, BLOB_NAME, KEYS), code('swapped'))
  await assert.rejects(openBlob(BLOB_FILE, other.name, KEYS), code('swapped'))
  await assert.rejects(openManifest(BLOB_FILE, { device: A, number: 7 }, KEYS), code('swapped'))
  // The place in the header is covered by the tag, so writing the wanted one into it does not help.
  const relabelled = Buffer.from(file)
  BLOB_FILE.copy(relabelled, 28, 28, 60)
  await assert.rejects(openBlob(relabelled, BLOB_NAME, KEYS), code('altered'))
  // Sealed by someone with the key, but under a name that is not its own.
  await assert.rejects(openBlob(await seal(Buffer.from('x'), { kind: 'content', path: blobPath(BLOB_NAME), keys: KEYS }), BLOB_NAME, KEYS), code('altered'))
})

test('a file of a newer format says so, even when the rest looks quite different', async () => {
  const newer = Buffer.from(BLOB_FILE)
  newer[4] = VERSION + 1
  await assert.rejects(openBlob(newer, BLOB_NAME, KEYS), code('too_new'))
  await assert.rejects(openBlob(newer.subarray(0, 20), BLOB_NAME, KEYS), code('too_new'))
  await assert.rejects(openManifest(newer, { device: A, number: 7 }, KEYS), code('too_new'))
})

test('names in the cloud suit Windows, macOS and Linux, and what is not ours is left alone', () => {
  const blob = blobPath(BLOB_NAME), manifest = manifestPath(A, 42)
  for (const path of [blob, manifest]) {
    assert.ok(path.length < 100, 'room for a long folder before it')
    for (const part of path.split('/')) {
      assert.match(part, /^[a-z0-9]+(\.[a-z]+)?$/, 'no capitals two file systems see differently, no signs one of them refuses')
      assert.doesNotMatch(part, /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/)
    }
  }
  assert.equal(parseBlobPath(blob), BLOB_NAME)
  assert.deepEqual(parseManifestPath(manifest), { device: A, number: 42 })
  for (const path of [blob.replace('blobs/9a', 'blobs/9b'), blob.toUpperCase(), `${blob}.tmp`, `x/${blob}`, blob.replace('.vcb', ' (conflicted copy).vcb'), blob.replace('.vcb', '-LAPTOP.vcb'), blob.replaceAll('/', '\\'), `${blob}\n`, '', 'vault.json']) assert.equal(parseBlobPath(path), null, path)
  for (const path of [`devices/${A}/42.vcm`, `devices/${A}/0000000000.vcm`, `devices/../0000000001.vcm`, `devices/${A}/0000000042-LAPTOP.vcm`, `devices/${A}/~0000000042.vcm`]) assert.equal(parseManifestPath(path), null, path)
  for (const bad of ['../vault', 'ab', undefined, BLOB_NAME.toUpperCase()]) assert.throws(() => blobPath(bad), code('invalid'))
  for (const bad of [0, -1, 1.5, 1e10, '7']) assert.throws(() => manifestPath(A, bad), code('invalid'))
})

// ---- files in pieces ----

test('a file is cut at fixed places, however the stream delivers it, so only its end changes when it grows', async () => {
  const data = crypto.randomBytes(1000)
  const cut = async (source, size) => {
    const names = []
    for await (const piece of pieces(source, size)) names.push(blobName(piece, KEYS))
    return names
  }
  // Kept side by side, as several uploads at once do: none is written over by the next.
  const kept = []
  for await (const piece of pieces([data], 300)) kept.push(piece)
  assert.deepEqual(Buffer.concat(kept), data)
  assert.equal(PIECE_BYTES, 4 * 1024 * 1024, 'another size uploads every session again')
  const names = await cut([data], 300)
  assert.equal(names.length, 4)
  assert.deepEqual(await cut([data.subarray(0, 1), data.subarray(1, 650), Buffer.alloc(0), data.subarray(650)], 300), names)
  assert.deepEqual((await cut([data, Buffer.from('more')], 300)).slice(0, 3), names.slice(0, 3))
  assert.equal((await cut([data.subarray(0, 900)], 300)).length, 3, 'nothing empty at the end')
  assert.deepEqual(await cut([], 300), [])
})

test('the pieces come back as one file, or it says that one is missing', async () => {
  const data = crypto.randomBytes(1000), cloud = new Map(), blobs = []
  for await (const piece of pieces([data], 300)) {
    const blob = prepareBlob(piece, KEYS)
    cloud.set(blob.path, await blob.file())
    blobs.push(blob.name)
  }
  const join = async part => {
    const got = []
    for await (const piece of joinPieces(part, async path => cloud.get(path) ?? null, KEYS)) got.push(piece)
    return Buffer.concat(got)
  }
  assert.deepEqual(await join({ blobs, size: 1000 }), data)
  await assert.rejects(join({ blobs, size: 999 }), code('altered'))
  cloud.delete(blobPath(blobs[2]))
  await assert.rejects(join({ blobs, size: 1000 }), code('truncated'))
})

test('200 MB go up and come back without filling the memory', async () => {
  const SIZE = 200 * 1024 * 1024, CHUNK = 64 * 1024
  const pattern = crypto.randomBytes(CHUNK)
  const sent = crypto.createHash('sha256'), got = crypto.createHash('sha256')
  async function* session() {
    for (let at = 0; at < SIZE; at += CHUNK) {
      const chunk = Buffer.from(pattern)
      chunk.writeUInt32BE(at, 0)
      sent.update(chunk)
      yield chunk
    }
  }
  const before = process.memoryUsage().rss
  let peak = 0, count = 0, inCloud = 0
  for await (const piece of pieces(session())) {
    const blob = prepareBlob(piece, KEYS)
    const file = await blob.file()
    inCloud += file.length
    got.update(await openBlob(file, blob.name, KEYS))
    peak = Math.max(peak, process.memoryUsage().rss - before)
    count++
  }
  assert.equal(count, SIZE / PIECE_BYTES)
  assert.equal(got.digest('hex'), sent.digest('hex'))
  assert.ok(inCloud > SIZE * 0.9, 'the data was not one that disappears in gzip')
  assert.ok(peak < 150 * 1024 * 1024, `${Math.round(peak / 1024 / 1024)} MB more at its highest`)
})

// ---- manifests ----

const manifest = (number, change = {}) => ({ ...structuredClone(MANIFEST), number, ...change })

test('a manifest: there and back, with fields a later version may add, and nothing readable from outside', async () => {
  const later = manifest(8, { later: { kept: true } })
  later.packages[0].later = 1
  const { path, file } = await sealManifest(later, KEYS)
  assert.equal(path, manifestPath(A, 8))
  assert.deepEqual(await openManifest(file, { device: A, number: 8 }, KEYS), later)
  for (const secret of ['Laptop', 'Küche', 'thread-1']) assert.equal(file.includes(secret), false, secret)
})

test('a manifest is refused when it is cut off, changed, or in the place of another number or PC', async () => {
  const { file } = await sealManifest(manifest(8), KEYS)
  for (let length = 0; length < file.length; length += 7) await assert.rejects(openManifest(file.subarray(0, length), { device: A, number: 8 }, KEYS), code('truncated'))
  await assert.rejects(openManifest(flip(file, 100), { device: A, number: 8 }, KEYS), code('altered'))
  await assert.rejects(openManifest(file, { device: A, number: 9 }, KEYS), code('swapped'))
  await assert.rejects(openManifest(file, { device: B, number: 8 }, KEYS), code('swapped'))
  // Whoever has the key and still writes nonsense (a bug) is stopped as well.
  const sealed = async text => seal(Buffer.from(text), { kind: 'manifest', path: manifestPath(A, 8), keys: KEYS })
  await assert.rejects(openManifest(await sealed('{"title":"private words'), { device: A, number: 8 }, KEYS), error => code('altered')(error) && !inspect(error).includes('private'), 'what is inside stays out of every log')
  for (const text of ['no JSON', 'null', '{}', JSON.stringify(manifest(9)), JSON.stringify(manifest(8, { device: { id: B, name: 'x' } }))]) await assert.rejects(openManifest(await sealed(text), { device: A, number: 8 }, KEYS), code('altered'), text)
})

test('a faulty manifest is never written', async () => {
  const pack = change => [{ ...MANIFEST.packages[0], ...change }]
  const faulty = [
    { device: { id: 'my laptop', name: 'x' } }, { device: { id: A } }, { number: 0 }, { writtenAt: 'today' }, { projects: [{}] }, { packages: null },
    ...[{ id: '' }, { clock: {} }, { clock: { [A]: 0 } }, { fingerprint: 'x' }, { schema: 0 }, { needs: ['thread-1'] }, { info: null },
      { parts: [{ role: 'rows', size: 1, blobs: ['../../vault'] }] }, { parts: [{ role: 'rows', size: 1, blobs: [] }] }, { parts: [{ role: '', size: 0, blobs: [] }] }].map(change => ({ packages: pack(change) })),
    { packages: [...pack({}), ...pack({})] },
  ]
  for (const change of faulty) await assert.rejects(sealManifest(manifest(8, change), KEYS), code('invalid'), JSON.stringify(change))
})

test('the newest manifest of a PC: while it is still arriving the one before it counts, and nothing older than already seen', async () => {
  const cloud = new Map()
  for (const number of [5, 6, 7]) {
    const { path, file } = await sealManifest(manifest(number), KEYS)
    cloud.set(path, file)
  }
  const at = number => manifestPath(A, number)
  const look = (numbers, lastSeen) => newestManifest({ device: A, numbers, lastSeen, load: async path => cloud.get(path) ?? null }, KEYS)
  assert.deepEqual(await look([5, 7, 6]), { manifest: manifest(7), waiting: false })
  assert.deepEqual(await look([]), { manifest: null, waiting: false })
  const whole = cloud.get(at(7))
  for (const half of [whole.subarray(0, 60), Buffer.alloc(whole.length), null]) {
    cloud.set(at(7), half)
    assert.deepEqual(await look([5, 6, 7]), { manifest: manifest(6), waiting: true })
    assert.deepEqual(await look([5, 6, 7], 7), { manifest: null, waiting: true }, 'this PC knows 7 already')
  }
  // Changed, or newer than this Void Code: not quietly replaced by an older one.
  cloud.set(at(7), flip(whole, 100))
  await assert.rejects(look([5, 6, 7]), code('altered'))
  cloud.set(at(7), cloud.get(at(5)))
  await assert.rejects(look([5, 6, 7]), code('swapped'))
  await assert.rejects(look([5, 6], 7), code('rolled_back'))
  await assert.rejects(look([], 7), code('rolled_back'))
  // A cloud that does not answer is not a file that is missing.
  await assert.rejects(newestManifest({ device: A, numbers: [7], load: async () => { throw new Error('offline') } }, KEYS), /offline/)
})

test('a number is used once, and a second PC with the same id is noticed', () => {
  assert.equal(nextNumber([], 0), 1)
  assert.equal(nextNumber([4, 5], 5), 6)
  assert.equal(nextNumber([4, 5], 7), 8, 'numbers that were stored and never written stay unused')
  assert.throws(() => nextNumber([4, 5, 6], 5), code('device_reused'))
  assert.deepEqual(outdatedManifests([1, 2, 3, 12, 11, 10, 9, 8, 7, 6, 5, 4]), [2, 1])
  assert.deepEqual(outdatedManifests([1, 2]), [])
})

test('a content goes after 30 days without a manifest that names it, and not while one cannot be read', () => {
  assert.equal(KEEP_UNUSED_MS, 30 * 24 * 60 * 60_000)
  const [used, old, fresh] = [BLOB_NAME, F, G]
  const NOW = 1_780_000_000_000
  const state = { blobs: [used, old, fresh], manifests: [MANIFEST], complete: true, now: NOW }
  assert.deepEqual([...namedBlobs(MANIFEST)], [used])
  assert.deepEqual(sweep({ ...state, unused: {} }), { remove: [], unused: { at: NOW, for: { [old]: 0, [fresh]: 0 } } })
  const unused = { at: NOW - 1000, for: { [old]: KEEP_UNUSED_MS - 1000, [fresh]: KEEP_UNUSED_MS - 1001, [used]: KEEP_UNUSED_MS } }
  const later = sweep({ ...state, unused })
  assert.deepEqual(later.remove, [old])
  assert.deepEqual(sweep({ ...state, unused, complete: false }), { remove: [], unused })
  assert.equal(used in later.unused.for, false, 'named again: its time starts anew')
})

test('a clock that is wrong once lets no content go early, and keeps none for ever', () => {
  const NOW = 1_780_000_000_000, DAY = 24 * 60 * 60_000
  const look = (unused, now) => sweep({ blobs: [F], manifests: [MANIFEST], complete: true, unused, now })
  const { unused } = look({}, NOW)
  for (const wrong of [0, NOW - 400 * DAY, NOW + 400 * DAY]) {
    const during = look(unused, wrong)
    assert.deepEqual(during.remove, [], 'while it is wrong')
    let state = look(during.unused, NOW + DAY), days = 1
    assert.deepEqual(state.remove, [], 'when it is right again')
    while (state.remove.length === 0 && days < 40) state = look(state.unused, NOW + ++days * DAY)
    assert.ok(days >= 29 && days <= 32, `gone after ${days} days`)
  }
})

// ---- versions ----

test('which version is newer: all four cases, from both sides', () => {
  const version = (clock, fingerprint) => ({ clock, fingerprint })
  const cases = [
    [version({ [A]: 7, [B]: 3 }, F), version({ [A]: 7, [B]: 4 }, G), 'fetch'],
    [version({ [A]: 7 }, F), version({ [A]: 7, [B]: 1 }, G), 'fetch'],
    [version({ [A]: 8, [B]: 3 }, F), version({ [A]: 7, [B]: 3 }, G), 'upload'],
    [version({ [A]: 7, [B]: 3 }, F), version({ [B]: 3, [A]: 7 }, F), 'same'],
    [version({ [A]: 8, [B]: 3 }, F), version({ [A]: 7, [B]: 4 }, G), 'conflict'],
    [version({ [A]: 1 }, F), version({ [B]: 1 }, G), 'conflict'],
    // Both went on and arrived at the same content; and counters that lie because a disk was set back.
    [version({ [A]: 1 }, F), version({ [B]: 1 }, F), 'same'],
    [version({ [A]: 1 }, F), version({ [A]: 1 }, G), 'conflict'],
  ]
  const turned = { fetch: 'upload', upload: 'fetch', same: 'same', conflict: 'conflict' }
  for (const [own, cloud, expected] of cases) {
    assert.equal(compare(own, cloud), expected)
    assert.equal(compare(cloud, own), turned[expected])
  }
  for (const bad of [{}, null, [], { [A]: 0 }, { [A]: 1.5 }, { [A]: '1' }, { laptop: 1 }]) {
    assert.equal(isClock(bad), false)
    assert.throws(() => compare(version(bad, F), version({ [A]: 1 }, F)), code('invalid'))
  }
})

test('our counter rises with the content only, and a fetched version is ours without counting again', () => {
  const first = advance(null, A, F)
  assert.deepEqual(first, { clock: { [A]: 1 }, fingerprint: F })
  assert.equal(advance(first, A, F), first, 'opened, renamed, pinned: the same version')
  const onB = advance(first, B, G)
  assert.deepEqual(onB, { clock: { [A]: 1, [B]: 1 }, fingerprint: G })
  assert.equal(compare(first, onB), 'fetch')
  assert.equal(advance(onB, A, G), onB, 'A has fetched it and does not send it back')
  assert.deepEqual(advance(onB, A, H).clock, { [A]: 2, [B]: 1 })
  assert.deepEqual(first.clock, { [A]: 1 }, 'never changed in place')
  assert.deepEqual(merge({ [A]: 2, [B]: 1 }, { [B]: 5, [C]: 1 }), { [A]: 2, [B]: 5, [C]: 1 })
})

test('of the versions of three PCs only those stay that no other one contains', () => {
  const v = (clock, fingerprint, from) => ({ clock, fingerprint, from })
  const old = v({ [A]: 1 }, F, 'A'), next = v({ [A]: 1, [B]: 1 }, G, 'B'), side = v({ [A]: 1, [C]: 1 }, H, 'C')
  assert.deepEqual(newest([old, next]), [next])
  assert.deepEqual(newest([side, old, next]), [side, next])
  assert.deepEqual(newest([next, next]), [next])
  assert.deepEqual(newest([]), [])
  // The same content reached twice: one version that knows both, otherwise the next change would look like a conflict.
  const [both] = newest([v({ [A]: 2 }, F, 'A'), v({ [A]: 1, [B]: 1 }, F, 'B')])
  assert.deepEqual(both.clock, { [A]: 2, [B]: 1 })
  assert.equal(newest([v({ [A]: 1 }, F, 'A'), v({ [A]: 1, [B]: 1 }, F, 'B')])[0].from, 'B')
})
