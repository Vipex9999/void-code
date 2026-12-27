// Skills & Plugins: taking skills over into the library and giving them back, cut off at every single write
// (lib/skills-world.mjs).
//   node --test void/tests/skills-cut-setup.test.mjs
import './lib/isolate.mjs'
import { adoptAll, cutOffEach, finish, twoDisks } from './lib/skills-world.mjs'

const take = (...ids) => async app => finish(await app.changes.setup(adoptAll(...ids)))
const back = async app => finish(await app.changes.undoSetup())
const merge = async app => finish(await app.changes.setup([{ id: 'claude-own:stamps', action: 'adopt', keep: 'library:stamps' }]))
await cutOffEach(import.meta.url, {
  'one of two versions': { parts: ['birds'], change: take('claude-own:birds', 'codex:birds') },
  'what the library has in another version': { parts: ['stamps'], change: take('claude-own:stamps') },
  "into the library's own version": { parts: ['stamps'], change: merge },
  'from claude.ai': { parts: ['cloud'], change: take('claude-cloud:letter') },
  'two versions back': { parts: ['birds'], before: take('claude-own:birds', 'codex:birds'), change: back },
  'back what replaced a version': { parts: ['stamps'], before: take('claude-own:stamps'), change: back },
  'back what came from claude.ai': { parts: ['cloud'], before: take('claude-cloud:letter'), change: back },
  'what the library has in another version, over two disks': { parts: ['stamps'], otherDisk: twoDisks, change: take('claude-own:stamps') },
  'back what replaced a version, over two disks': { parts: ['stamps'], otherDisk: twoDisks, before: take('claude-own:stamps'), change: back },
})
