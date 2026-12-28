// Cloud Sync: keys and the sealed file. Everything that lies in the cloud besides vault.json has this one shape.
//
// The format is meant to last for years, so it is written down here and pinned by the fixed vectors in
// void/tests/cloud-sync-format.test.mjs. A change that breaks one of them needs a new VERSION, never a new vector.
//
// A sealed file, numbers big-endian:
//   offset  size
//        0     4  "VCCS"
//        4     1  version of the format, now 1        (these two stay where they are in every later version)
//        5     1  kind: 1 content (.vcb), 2 manifest (.vcm)
//        6     2  0
//        8     4  length of the encrypted part
//       12    16  id of the vault (vault.json)
//       28    32  SHA-256 of the file's path in the cloud, "blobs/ab/….vcb": where this file belongs
//       60    12  nonce, random
//       72     n  gzip of the plain bytes, encrypted with AES-256-GCM
//     72+n    16  the GCM tag; the 72 bytes above are its additional data
//
// Nothing in the header is secret: the path is what the cloud sees anyway. It is there so that a file that is cut
// off, one that lies in another's place and one that was changed are told apart. The tag comes last on purpose: a
// sync client that reserves the space first and fills it later leaves zeros there.
//
// Keys: vault.json holds one random data key, wrapped with the password (vault.mjs). HKDF-SHA256 makes one key for
// each purpose from it, so no key is ever used for two things.
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { promisify } from 'node:util'

const gzip = promisify(zlib.gzip)
const gunzip = promisify(zlib.gunzip)
// Node's own 16 KB would mean a round trip through the event loop for each of them.
const CHUNK_BYTES = 256 * 1024

export const VERSION = 1
export const KIND = Object.freeze({ content: 1, manifest: 2 })
export const HEADER_BYTES = 72
export const TAG_BYTES = 16
export const KEY_BYTES = 32
const MAGIC = Buffer.from('VCCS', 'latin1')
const CIPHER = 'aes-256-gcm'

/**
 * code:
 *   weak_password   no password, or one that is too short: there is no way without one
 *   wrong_password  the password does not open this vault
 *   truncated       only a part of the file is there; often the cloud folder is still catching up, so try again later
 *   swapped         a whole file of this vault, but it belongs in another place
 *   altered         damaged or changed by someone else
 *   too_new         written by a newer Void Code
 *   other_vault     belongs to another vault, for example when two PCs were set up at the same moment
 *   rolled_back     the cloud shows an older state than this PC has already seen
 *   device_reused   someone else writes under this PC's id (a copied or restored disk)
 *   not_ours        not a file of Cloud Sync
 *   too_large       more than one file may hold
 *   invalid         the caller handed over something the format does not allow
 * The connection to the cloud adds its own, see remote.mjs.
 */
export class CloudSyncError extends Error {
  /** @param {string} code @param {string} message @param {{ cause?: unknown }} [opts] */
  constructor(code, message, opts) {
    super(message, opts)
    this.name = 'CloudSyncError'
    this.code = code
  }
}
export const fail = (code, message, cause) => {
  throw new CloudSyncError(code, message, cause === undefined ? undefined : { cause })
}

/** Nothing in it yet: an empty file, or space a sync client has reserved but not filled. */
export const isBlank = bytes => bytes.every(byte => byte === 0)

/**
 * The working keys of a vault. Keep the result in memory only; what a PC stores is the data key.
 * @param {string} vaultId  32 hex digits, from vault.json
 * @param {Buffer} dataKey
 */
export function deriveKeys(vaultId, dataKey) {
  if (!/^[0-9a-f]{32}$/.test(vaultId)) fail('invalid', 'the id of a vault has 32 hex digits')
  if (!Buffer.isBuffer(dataKey) || dataKey.length !== KEY_BYTES) fail('invalid', 'the data key has 32 bytes')
  const vault = Buffer.from(vaultId, 'hex')
  const key = purpose => Buffer.from(crypto.hkdfSync('sha256', dataKey, vault, `void-code/cloud-sync/v1/${purpose}`, KEY_BYTES))
  return Object.freeze({ vault, content: key('content'), manifest: key('manifest'), name: key('name'), proof: key('proof') })
}

// How much one file may hold, before and after encryption. Contents stay below 8 MB in the cloud even when gzip
// finds nothing to save; a manifest lists everything a PC has and may grow further.
export const LIMITS = Object.freeze({
  content: Object.freeze({ plain: 8_000_000, file: 8 * 1024 * 1024 }),
  manifest: Object.freeze({ plain: 64_000_000, file: 64 * 1024 * 1024 }),
})

/** So much of a file is enough for wholeSize(). */
export const SIZE_BYTES = 12

/** How long a sealed file has to be, from its first 12 bytes; null when they are not those of this format. */
export const wholeSize = start => start.length >= SIZE_BYTES && start.subarray(0, MAGIC.length).equals(MAGIC) && start[4] === VERSION
  ? HEADER_BYTES + start.readUInt32BE(8) + TAG_BYTES
  : null

const kindOf = kind => Object.hasOwn(KIND, kind) ? KIND[kind] : fail('invalid', `unknown kind of file: ${kind}`)
const placeOf = path => crypto.createHash('sha256').update(path, 'utf8').digest()

/**
 * Encrypts what is already packed. The nonce is a parameter for the fixed vectors only: the same one twice with
 * different contents would give both away.
 */
export function sealPacked(packed, { kind, path, keys, nonce = crypto.randomBytes(12) }) {
  const header = Buffer.alloc(HEADER_BYTES)
  MAGIC.copy(header, 0)
  header[4] = VERSION
  header[5] = kindOf(kind)
  header.writeUInt32BE(packed.length, 8)
  keys.vault.copy(header, 12)
  placeOf(path).copy(header, 28)
  nonce.copy(header, 60)
  const cipher = crypto.createCipheriv(CIPHER, keys[kind], nonce, { authTagLength: TAG_BYTES })
  cipher.setAAD(header)
  const file = Buffer.concat([header, cipher.update(packed), cipher.final(), cipher.getAuthTag()])
  if (file.length > LIMITS[kind].file) fail('too_large', `${file.length} bytes do not fit into one ${kind} file`)
  return file
}

/**
 * Packs and encrypts one file for its place in the cloud.
 * @param {Buffer} plain
 * @param {{ kind: 'content'|'manifest', path: string, keys: ReturnType<typeof deriveKeys> }} where
 * @returns {Promise<Buffer>} the bytes of the file
 */
export async function seal(plain, { kind, path, keys }) {
  kindOf(kind)
  if (plain.length > LIMITS[kind].plain) fail('too_large', `${plain.length} bytes do not fit into one ${kind} file`)
  return sealPacked(await gzip(plain, { chunkSize: CHUNK_BYTES }), { kind, path, keys })
}

/**
 * Checks and decrypts one file. Throws a CloudSyncError that says what is wrong; never returns a part.
 * @param {Buffer} file
 * @param {{ kind: 'content'|'manifest', path: string, keys: ReturnType<typeof deriveKeys> }} where
 * @returns {Promise<Buffer>} the plain bytes
 */
export async function open(file, { kind, path, keys }) {
  const number = kindOf(kind)
  if (isBlank(file.subarray(0, HEADER_BYTES))) fail('truncated', `${path} is still empty`)
  const start = file.subarray(0, MAGIC.length)
  if (!start.equals(MAGIC.subarray(0, start.length))) fail('not_ours', `${path} is not a file of Cloud Sync`)
  if (file.length > 4 && file[4] > VERSION) fail('too_new', `${path} has format ${file[4]}, this Void Code knows up to ${VERSION}`)
  if (file.length < HEADER_BYTES + TAG_BYTES) fail('truncated', `${path} is cut off`)
  if (file[4] !== VERSION) fail('altered', `${path} has a damaged header`)
  if (!file.subarray(12, 28).equals(keys.vault)) fail('other_vault', `${path} belongs to another vault`)
  if (file[5] !== number || !file.subarray(28, 60).equals(placeOf(path))) fail('swapped', `${path} holds a file that belongs in another place`)
  const end = HEADER_BYTES + file.readUInt32BE(8)
  if (file.length < end + TAG_BYTES) fail('truncated', `${path} is cut off`)
  if (file.length > end + TAG_BYTES) fail('altered', `${path} is longer than it says`)
  if (file.length > LIMITS[kind].file) fail('too_large', `${path} is larger than a ${kind} file can be`)
  const tag = file.subarray(end)
  if (isBlank(tag)) fail('truncated', `${path} has not arrived whole`)
  const decipher = crypto.createDecipheriv(CIPHER, keys[kind], file.subarray(60, HEADER_BYTES), { authTagLength: TAG_BYTES })
  decipher.setAAD(file.subarray(0, HEADER_BYTES))
  decipher.setAuthTag(tag)
  let packed
  try {
    packed = Buffer.concat([decipher.update(file.subarray(HEADER_BYTES, end)), decipher.final()])
  } catch (error) {
    fail('altered', `${path} is damaged or was changed`, error)
  }
  try {
    return await gunzip(packed, { chunkSize: CHUNK_BYTES, maxOutputLength: LIMITS[kind].plain })
  } catch (error) {
    if (error.code === 'ERR_BUFFER_TOO_LARGE') fail('too_large', `${path} holds more than a ${kind} file can`, error)
    // This PC running out of memory says nothing about the file.
    if (error.code === 'Z_MEM_ERROR') throw error
    return fail('altered', `${path} holds nothing that can be unpacked`, error)
  }
}
