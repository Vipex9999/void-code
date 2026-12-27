// Skills & Plugins: switching, sharing, editing and putting away, cut off at every single write (lib/skills-world.mjs).
//   node --test void/tests/skills-cut-switch.test.mjs
import './lib/isolate.mjs'
import { readItem } from '../extensions/skills/library.mjs'
import { cutOffEach, twoDisks } from './lib/skills-world.mjs'

const flip = (id, on) => app => app.changes.switch([id], on)
const edit = async app => {
  const { found } = await app.scan()
  const { markdown, hash } = await readItem(found.get('claude-own:routes'))
  return app.editor.save('claude-own:routes', markdown.replace('Does', 'Really does'), hash)
}
const newest = async (app, kind) => (await app.store.ledger()).findLast(line => line.kind === kind).id
const CHANGES = {
  'a new text': { parts: ['routes'], change: edit },
  'the text from before': { parts: ['routes'], before: edit, change: async app => app.editor.undo(await newest(app, 'edited')) },
  'putting away': { parts: ['bread'], change: app => app.editor.archive('library:bread') },
  'back from the archive': { parts: ['bread'], before: app => app.editor.archive('library:bread'), change: async app => app.editor.undo(await newest(app, 'archived')) },
  'a switched-off skill back from the archive': {
    parts: ['bread'],
    before: async app => (await app.changes.switch(['library:bread'], false), app.editor.archive('library:bread')),
    change: async app => app.editor.undo(await newest(app, 'archived')),
  },
  'putting away, over two disks': { parts: ['bread'], otherDisk: twoDisks, change: app => app.editor.archive('library:bread') },
  'back from the archive, over two disks': { parts: ['bread'], otherDisk: twoDisks, before: app => app.editor.archive('library:bread'), change: async app => app.editor.undo(await newest(app, 'archived')) },
  'a library skill off': { parts: ['bread'], change: flip('library:bread', false) },
  'a library skill on again': { parts: ['bread'], before: flip('library:bread', false), change: flip('library:bread', true) },
  'a link off': { parts: ['arm'], change: flip('library:robot-arm', false) },
  'a link on again': { parts: ['arm'], before: flip('library:robot-arm', false), change: flip('library:robot-arm', true) },
  'an own skill off': { parts: ['routes'], change: flip('claude-own:routes', false) },
  'a claude.ai skill off': { parts: ['cloud'], change: flip('claude-cloud:docx', false) },
  'a claude.ai skill on again': { parts: ['cloud'], before: flip('claude-cloud:docx', false), change: flip('claude-cloud:docx', true) },
  sharing: { parts: ['stamps'], before: flip('claude-own:stamps', false), change: app => app.changes.share('library:stamps', true) },
  'no longer sharing': { parts: ['bread'], change: app => app.changes.share('library:bread', false) },
  'a library skill off, over two disks': { parts: ['bread'], otherDisk: twoDisks, change: flip('library:bread', false) },
  'a library skill on again, over two disks': { parts: ['bread'], otherDisk: twoDisks, before: flip('library:bread', false), change: flip('library:bread', true) },
}
await cutOffEach(import.meta.url, CHANGES)
