// The licence rules of NOTICE stay true when folders and extensions are added.
//   node --test void/tests/licence.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8')
// LICENSE, LICENCE.md, COPYING.txt, LICENSE-MIT …; not code files such as licence.test.mjs.
const LICENCE_FILE = /^(license|licence|copying)([-_][\w-]+)?(\.(md|txt|rst|html))?$/i
const SKIP = new Set(['.git', 'node_modules', 'build'])

/** Folders below the top level that hold their own licence file; only the topmost of nested ones. */
function partsByOthers(dir = ROOT, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || SKIP.has(entry.name)) continue
    const folder = path.join(dir, entry.name)
    if (fs.readdirSync(folder).some(name => LICENCE_FILE.test(name))) found.push(path.relative(ROOT, folder).split(path.sep).join('/'))
    else partsByOthers(folder, found)
  }
  return found
}

test('the repository is under the Void Code License, with T3 Code\'s MIT notice beside it', () => {
  const licence = read('LICENSE')
  assert.match(licence, /^Void Code License\n\nCopyright \(c\) 2026 VpexZ\. All rights reserved\.\n/)
  // Free to use, readable, closed to copies and changes, open to pull requests.
  for (const section of ['1. Using the app', '2. Reading the code', '3. Contributing', '4. What is not allowed']) assert.ok(licence.includes(section), section)
  // Void Code itself was under the MPL before; only a part by others (rule 2) may still name it, as its own licence.
  const ownWords = read('NOTICE').replace(/\n2\. Parts by others[\s\S]*?\n3\. /, '\n3. ')
  assert.doesNotMatch(ownWords + read('README.md'), /MPL|Mozilla/, 'no word of the earlier licence')
  assert.match(read('LICENSE-T3-CODE'), /^MIT License\n\nCopyright \(c\) 2026 T3 Tools Inc\.\n/)
  assert.match(read('NOTICE'), /Copyright \(c\) 2026 VpexZ/)
})

test('NOTICE names every part by others, so a new one cannot slip in unnoticed', () => {
  const notice = read('NOTICE')
  const parts = partsByOthers()
  assert.ok(parts.includes('void/features/token-optimizer'))
  for (const part of parts) assert.ok(notice.includes(`${part}/`), `${part} has its own licence: name it under rule 2 of NOTICE`)
})

test('every extension says the licence it really has', () => {
  const features = path.join(ROOT, 'void/features')
  for (const id of fs.readdirSync(features)) {
    const meta = JSON.parse(read(`void/features/${id}/feature.json`))
    const own = !fs.readdirSync(path.join(features, id)).some(name => LICENCE_FILE.test(name))
    if (own) {
      assert.equal(meta.license?.name, 'Void Code License', `${id}: Void Code's own extension, so "license": { "name": "Void Code License" }`)
      assert.equal(meta.license?.url, 'https://github.com/Vipex9999/void-code/blob/void/LICENSE', id)
    } else {
      assert.ok(meta.license?.name && meta.license.name !== 'Void Code License', `${id}: has its own licence file, name that licence`)
    }
  }
})
