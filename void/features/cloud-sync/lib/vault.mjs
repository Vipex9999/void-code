// Cloud Sync: vault.json, the one file in the cloud that can be read without a key. It says which format this is
// and holds the data key, wrapped with the password: scrypt makes a key from the password, AES-256-GCM wraps.
//
//   format    "void-code-cloud-sync"
//   version   1                       (these two stay in every later version)
//   id        32 hex digits, random: names the vault; every sealed file carries it
//   revision  1, one more with every new password
//   kdf       "scrypt", with N, r, p and salt (32 bytes, base64)
//   cipher    "aes-256-gcm", with nonce (12), key (32, encrypted) and tag (16), base64
//             its additional data: format … salt as a JSON array in the order of HEADER
//   proof     HMAC-SHA256 with a key from the data key, over the array of everything above it: a PC that has the
//             data key sees without the password whether this vault.json was made by someone who has it too
//   check     SHA-256 over the array of everything above it. Not a protection, anyone can compute it: it tells a
//             damaged file from a wrong password, which would otherwise look the same
//
// All values sit side by side: a file without "}" at the end is one that has not arrived whole.
//
// Only here two PCs may write the same file. A new password leaves the data key as it is, so whichever file wins,
// no data is lost and a PC that is set up already keeps working. Two vaults made at the same moment have different
// ids: read vault.json again after writing it, and use what is there.
import crypto from 'node:crypto'
import { promisify } from 'node:util'
import { deriveKeys, fail, isBlank, KEY_BYTES, TAG_BYTES } from './crypto.mjs'

const scrypt = promisify(crypto.scrypt)

export const VAULT_FILE = 'vault.json'
export const VAULT_VERSION = 1
export const MIN_PASSWORD = 12
/** vault.json has some 500 bytes, and a later version may add to it. Anything beyond is not read at all. */
export const MAX_VAULT_BYTES = 64 * 1024
const FORMAT = 'void-code-cloud-sync'
const CIPHER = 'aes-256-gcm'
const KDF = Object.freeze({ N: 2 ** 17, r: 8, p: 1 })
const HEADER = ['format', 'version', 'id', 'revision', 'kdf', 'N', 'r', 'p', 'salt']
const WRAPPED = [...HEADER, 'cipher', 'nonce', 'key', 'tag']
const PROVEN = [...WRAPPED, 'proof']

const listed = (doc, fields) => Buffer.from(JSON.stringify(fields.map(field => doc[field])), 'utf8')
const checkOf = doc => crypto.createHash('sha256').update(listed(doc, PROVEN)).digest('base64')
const proofOf = (doc, keys) => crypto.createHmac('sha256', keys.proof).update(listed(doc, WRAPPED)).digest()

/**
 * The same password whichever keyboard and system it was typed on: "ä" may come as one character or as two (macOS),
 * and a copied one brings spaces or a line break along at its ends.
 */
export function normalizePassword(password) {
  if (typeof password !== 'string') return ''
  return password.toWellFormed().normalize('NFC').replace(/\p{Zs}/gu, ' ').trim()
}

/** Whether a password may be used for a vault: at least 12 characters. */
export const isPasswordLongEnough = password => [...normalizePassword(password)].length >= MIN_PASSWORD

/** A password to write down: 20 characters without look-alikes, about 99 bits. */
export function suggestPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789'
  const group = () => Array.from({ length: 5 }, () => letters[crypto.randomInt(letters.length)]).join('')
  return Array.from({ length: 4 }, group).join('-')
}

async function wrappingKey(password, { N, r, p, salt }) {
  // Node refuses these values with its own limit of 32 MB; scrypt needs 128 * N * r bytes and a little more.
  return scrypt(Buffer.from(normalizePassword(password), 'utf8'), Buffer.from(salt, 'base64'), KEY_BYTES, { N, r, p, maxmem: 128 * N * r + 32 * 1024 * 1024 })
}

/** The bytes of a vault.json. `random` is for the fixed vectors only. */
export async function wrap({ id, revision, dataKey, password, random = crypto.randomBytes }) {
  if (!isPasswordLongEnough(password)) fail('weak_password', `a password of at least ${MIN_PASSWORD} characters is needed`)
  const keys = deriveKeys(id, dataKey)
  const doc = { format: FORMAT, version: VAULT_VERSION, id, revision, kdf: 'scrypt', ...KDF, salt: random(32).toString('base64') }
  const key = await wrappingKey(password, doc)
  const nonce = random(12)
  const cipher = crypto.createCipheriv(CIPHER, key, nonce, { authTagLength: TAG_BYTES })
  cipher.setAAD(listed(doc, HEADER))
  const wrapped = Buffer.concat([cipher.update(dataKey), cipher.final()])
  key.fill(0)
  Object.assign(doc, { cipher: CIPHER, nonce: nonce.toString('base64'), key: wrapped.toString('base64'), tag: cipher.getAuthTag().toString('base64') })
  doc.proof = proofOf(doc, keys).toString('base64')
  doc.check = checkOf(doc)
  return Buffer.from(`${JSON.stringify(doc, null, 2)}\n`, 'utf8')
}

/**
 * A new vault with a new data key.
 * @param {string} password  required, at least 12 characters
 * @returns {Promise<{ id: string, revision: number, dataKey: Buffer, file: Buffer }>} file: the bytes of vault.json
 */
export async function createVault(password) {
  const id = crypto.randomBytes(16).toString('hex')
  const dataKey = crypto.randomBytes(KEY_BYTES)
  return { id, revision: 1, dataKey, file: await wrap({ id, revision: 1, dataKey, password }) }
}

const isBase64 = (value, length) => typeof value === 'string' && Buffer.from(value, 'base64').length === length && Buffer.from(value, 'base64').toString('base64') === value
const isCount = value => Number.isSafeInteger(value) && value >= 1

/**
 * vault.json without its secret: whole, in a format we know, and undamaged.
 * @param {Buffer} file
 */
export function readVault(file) {
  if (file.length > MAX_VAULT_BYTES) fail('too_large', `vault.json has ${file.length} bytes`)
  if (isBlank(file)) fail('truncated', 'vault.json is still empty')
  const text = file.toString('utf8').replace(/^\uFEFF/, '').trim()
  let doc
  try {
    doc = JSON.parse(text)
  } catch (error) {
    if (!text.startsWith('{')) fail('not_ours', 'vault.json is not a file of Cloud Sync', error)
    fail(text.endsWith('}') ? 'altered' : 'truncated', text.endsWith('}') ? 'vault.json is damaged' : 'vault.json is cut off', error)
  }
  if (doc?.format !== FORMAT) fail('not_ours', 'vault.json is not a file of Cloud Sync')
  if (isCount(doc.version) && doc.version > VAULT_VERSION) fail('too_new', `vault.json has format ${doc.version}, this Void Code knows up to ${VAULT_VERSION}`)
  const sound = doc.version === VAULT_VERSION && typeof doc.id === 'string' && /^[0-9a-f]{32}$/.test(doc.id) && isCount(doc.revision) &&
    // Never weaker than what we write, and never so much that a changed file could use up a PC's memory (1 GB).
    doc.kdf === 'scrypt' && [17, 18, 19, 20].some(n => doc.N === 2 ** n) && doc.r === KDF.r && doc.p === KDF.p && isBase64(doc.salt, 32) &&
    doc.cipher === CIPHER && isBase64(doc.nonce, 12) && isBase64(doc.key, KEY_BYTES) && isBase64(doc.tag, TAG_BYTES) && isBase64(doc.proof, 32) &&
    doc.check === checkOf(doc)
  if (!sound) fail('altered', 'vault.json is damaged or was changed')
  return doc
}

/**
 * Opens a vault with its password (a PC that is being set up).
 * @param {Buffer} file  the bytes of vault.json
 * @param {string} password
 * @returns {Promise<{ id: string, revision: number, dataKey: Buffer }>}
 */
export async function openVault(file, password) {
  const doc = readVault(file)
  if (normalizePassword(password) === '') fail('wrong_password', 'the password is missing')
  const key = await wrappingKey(password, doc)
  const decipher = crypto.createDecipheriv(CIPHER, key, Buffer.from(doc.nonce, 'base64'), { authTagLength: TAG_BYTES })
  key.fill(0)
  decipher.setAAD(listed(doc, HEADER))
  decipher.setAuthTag(Buffer.from(doc.tag, 'base64'))
  let dataKey
  try {
    dataKey = Buffer.concat([decipher.update(Buffer.from(doc.key, 'base64')), decipher.final()])
  } catch (error) {
    fail('wrong_password', 'the password does not open this vault', error)
  }
  verifyVault(file, { id: doc.id, dataKey })
  return { id: doc.id, revision: doc.revision, dataKey }
}

/**
 * Whether vault.json belongs to the key a PC has stored, without the password.
 * @param {Buffer} file
 * @param {{ id: string, dataKey: Buffer, revision?: number }} stored  revision: the last one this PC has seen
 */
export function verifyVault(file, { id, dataKey, revision = 1 }) {
  const doc = readVault(file)
  if (doc.id !== id) fail('other_vault', 'the cloud holds another vault than the one this PC was set up with')
  if (!crypto.timingSafeEqual(proofOf(doc, deriveKeys(id, dataKey)), Buffer.from(doc.proof, 'base64'))) fail('altered', 'vault.json was changed by someone without the key')
  if (doc.revision < revision) fail('rolled_back', 'the cloud shows an older vault.json than this PC has seen')
  return doc
}

/**
 * A new password for the same vault: only vault.json is written again. The old password is not needed, a PC that is
 * set up has the data key. Someone who kept the old vault.json can still open that one with the old password.
 * @returns {Promise<{ id: string, revision: number, dataKey: Buffer, file: Buffer }>}
 */
export async function changePassword(file, { id, dataKey, revision }, password) {
  const next = verifyVault(file, { id, dataKey, revision }).revision + 1
  return { id, revision: next, dataKey, file: await wrap({ id, revision: next, dataKey, password }) }
}
