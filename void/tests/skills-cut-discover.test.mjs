// "Discover skills": installing a skill from the net, cut off at every single write (lib/skills-world.mjs).
//   node --test void/tests/skills-cut-discover.test.mjs
import './lib/isolate.mjs'
import { MIT, skillMd, smallGithub } from './lib/small-github.mjs'
import { cutOffEach, twoDisks } from './lib/skills-world.mjs'

const github = await smallGithub({ 'maker/tools': { files: { LICENSE: MIT, ...Object.fromEntries(['pdf', 'bread', 'stamps', 'docx'].flatMap(name => [[`skills/${name}/SKILL.md`, skillMd(name)], [`skills/${name}/scripts/run.py`, 'print(1)\n']])) } } })
const discover = { fetcher: github.fetcher(), find: async id => github.entry('maker/tools', id) }
const install = (name, ...replace) => async app => {
  const { token } = await app.installer.look({ id: `skills/${name}` })
  await app.installer.install(token, replace)
}
const back = async app => app.editor.undo((await app.view()).archived[0].changeId)
const old = async app => {
  await install('bread', 'library:bread')(app)
  await app.editor.archive('library:bread')
}
await cutOffEach(import.meta.url, {
  'a new one': { parts: ['bread'], app: discover, change: install('pdf') },
  'a new one, over two disks': { parts: ['bread'], app: discover, otherDisk: twoDisks, change: install('pdf') },
  'instead of one in the library': { parts: ['bread'], app: discover, change: install('bread', 'library:bread') },
  'instead of one in the library, over two disks': { parts: ['bread'], app: discover, otherDisk: twoDisks, change: install('bread', 'library:bread') },
  'what claude.ai has as well': { parts: ['cloud'], app: discover, change: install('docx') },
  'the one before comes back': { parts: ['bread'], app: discover, before: old, change: back },
})
