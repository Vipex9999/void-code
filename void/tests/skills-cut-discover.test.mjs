// "Discover skills": installing a skill from the net and updating it, cut off at every single write (lib/skills-world.mjs).
//   node --test void/tests/skills-cut-discover.test.mjs
import './lib/isolate.mjs'
import { readItem } from '../extensions/skills/library.mjs'
import { MIT, skillMd, smallGithub } from './lib/small-github.mjs'
import { cutOffEach, twoDisks } from './lib/skills-world.mjs'

const github = await smallGithub({ 'maker/tools': { files: { LICENSE: MIT, ...Object.fromEntries(['pdf', 'bread', 'stamps', 'docx'].flatMap(name => [[`skills/${name}/SKILL.md`, skillMd(name)], [`skills/${name}/scripts/run.py`, 'print(1)\n']])) } } })
// Loaded once: it is the disk that fails here, and hundreds of runs at a time are more than a small server takes on Windows.
const once = from => {
  const loaded = new Map()
  const fetcher = from.fetcher()
  return entry => {
    const key = `${entry.commit}/${entry.path}`
    if (!loaded.has(key)) loaded.set(key, fetcher.listed(entry))
    return loaded.get(key)
  }
}
const discover = { fetcher: { listed: once(github) }, find: async id => github.entry('maker/tools', id) }
const install = (name, ...replace) => async app => {
  const { token } = await app.installer.look({ id: `skills/${name}` })
  await app.installer.install(token, replace)
}
const back = async app => app.editor.undo((await app.view()).archived[0].changeId)
const old = async app => {
  await install('bread', 'library:bread')(app)
  await app.editor.archive('library:bread')
}
// A newer version of one that is here, with a file whose name is only spelled differently.
const later = await smallGithub({ 'maker/tools': { commit: 'b'.repeat(40), files: { LICENSE: MIT, 'skills/pdf/SKILL.md': skillMd('pdf', '', '# Newer\n'), 'skills/pdf/scripts/RUN.py': 'print(1)\n', 'skills/pdf/FORMS.md': 'forms\n' } } })
const [before, after] = [once(github), once(later)]
const versions = { fetcher: { listed: entry => (entry.commit === later.commitOf('maker/tools') ? after : before)(entry) }, find: async id => ({ ...(versions.newer ? later : github).entry('maker/tools', id.replace('maker/tools/', '')), name: 'pdf' }) }
const having = (...then) => async app => {
  versions.newer = false
  await install('pdf')(app)
  versions.newer = true
  for (const change of then) await change(app)
}
const update = mine => async app => {
  const { token } = await app.installer.look({ update: 'library:pdf' })
  await app.installer.update(token, mine)
}
const off = app => app.changes.switch(['library:pdf'], false)
const mine = async app => {
  const { markdown, hash } = await readItem((await app.scan()).found.get('library:pdf'))
  await app.editor.save('library:pdf', `${markdown}Mine.\n`, hash)
}
const undo = async app => app.editor.undo((await app.store.ledger()).findLast(line => line.kind === 'updated').id)
// What no system does differently is left to the others on Windows: all of it at once there took so much of the release's
// machine that other files ran out of their time.
const elsewhere = process.platform !== 'win32' || process.env.VOID_TEST_ALL_CUTS
await cutOffEach(import.meta.url, {
  'a new one': { parts: ['bread'], app: discover, change: install('pdf') },
  'instead of one in the library': { parts: ['bread'], app: discover, change: install('bread', 'library:bread') },
  'what claude.ai has as well': { parts: ['cloud'], app: discover, change: install('docx') },
  'a newer version': { parts: ['bread'], app: versions, before: having(), change: update() },
  'back to the version before': { parts: ['bread'], app: versions, before: having(update()), change: undo },
  ...(elsewhere && {
    'a new one, over two disks': { parts: ['bread'], app: discover, otherDisk: twoDisks, change: install('pdf') },
    'instead of one in the library, over two disks': { parts: ['bread'], app: discover, otherDisk: twoDisks, change: install('bread', 'library:bread') },
    'the one before comes back': { parts: ['bread'], app: discover, before: old, change: back },
    'a newer version, over two disks': { parts: ['bread'], app: versions, otherDisk: twoDisks, before: having(), change: update() },
    'a newer version of one that is off': { parts: ['bread'], app: versions, before: having(off), change: update() },
    'a newer version instead of what the user changed': { parts: ['bread'], app: versions, before: having(mine), change: update(true) },
  }),
})
