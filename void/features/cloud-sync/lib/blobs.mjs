// Cloud Sync: contents. blobs/ab/abcdef….vcb holds up to 8 MB and never changes once it is there.
//
// The name is an HMAC over the plain bytes with a key of its own: the same content is stored once, and nobody
// without the key can tell from a name what is inside. Two PCs may still write the same content at the same moment.
// Their files differ (random nonce) but both open under that name, so it does not matter which one the cloud keeps;
// a "conflicted copy" a sync client puts beside it has no name of ours and is left alone.
import crypto from 'node:crypto'
import { fail, open, seal } from './crypto.mjs'

/** Files are cut into pieces of this size. Session files only grow at their end, so only the last piece changes. */
export const PIECE_BYTES = 4 * 1024 * 1024

export const isBlobName = name => typeof name === 'string' && /^[0-9a-f]{64}$/.test(name)

/** Where a content lies in the cloud: only a–z, 0–9 and one dot, which every file system and provider takes. */
export const blobPath = name => isBlobName(name) ? `blobs/${name.slice(0, 2)}/${name}.vcb` : fail('invalid', 'not the name of a content')

/** The name of the content at a path, or null for everything that is not ours (temporary and conflicted copies). */
export function parseBlobPath(path) {
  const name = /^blobs\/[0-9a-f]{2}\/([0-9a-f]{64})\.vcb$/.exec(path)?.[1]
  return name && blobPath(name) === path ? name : null
}

/** @param {Buffer} plain @param {ReturnType<typeof import('./crypto.mjs').deriveKeys>} keys */
export const blobName = (plain, keys) => crypto.createHmac('sha256', keys.name).update(plain).digest('hex')

/**
 * The name comes before the work: call file() only when the cloud does not have it yet. "Has it" means a whole file, not
 * just its name: one that a crash cut off would otherwise never be written again. A whole one is as long as its header
 * says (crypto.mjs).
 * @param {Buffer} plain
 */
export function prepareBlob(plain, keys) {
  const name = blobName(plain, keys)
  const path = blobPath(name)
  return { name, path, size: plain.length, file: () => seal(plain, { kind: 'content', path, keys }) }
}

/** @param {Buffer} file @param {string} name @returns {Promise<Buffer>} the plain bytes */
export async function openBlob(file, name, keys) {
  const path = blobPath(name)
  const plain = await open(file, { kind: 'content', path, keys })
  // The tag proves who wrote it, the name that it was already right when it was written.
  if (blobName(plain, keys) !== name) fail('altered', `${path} does not hold what its name says`)
  return plain
}

/**
 * Cuts a stream into pieces of the same size, holding only one of them.
 * @param {AsyncIterable<Buffer>|Iterable<Buffer>} source  for example fs.createReadStream(file)
 */
export async function* pieces(source, size = PIECE_BYTES) {
  let piece = Buffer.allocUnsafe(size)
  let filled = 0
  for await (const chunk of source) {
    for (let at = 0; at < chunk.length;) {
      const copied = chunk.copy(piece, filled, at)
      at += copied
      filled += copied
      if (filled < size) continue
      yield piece
      piece = Buffer.allocUnsafe(size)
      filled = 0
    }
  }
  if (filled > 0) yield piece.subarray(0, filled)
}

/**
 * The plain pieces of a file in their order, one at a time. Ends only when every byte was there.
 * @param {{ blobs: string[], size: number }} part  from a manifest
 * @param {(path: string, name: string) => Promise<Buffer|null>} load  null: not in the cloud (yet)
 */
export async function* joinPieces({ blobs, size }, load, keys) {
  let total = 0
  for (const name of blobs) {
    const file = await load(blobPath(name), name)
    if (!file) fail('truncated', `${blobPath(name)} has not arrived yet`)
    const plain = await openBlob(file, name, keys)
    total += plain.length
    yield plain
  }
  if (total !== size) fail('altered', `the pieces have ${total} bytes instead of ${size}`)
}
