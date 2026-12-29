// "New in Void Code": the host side (void/extensions/whats-new.mjs) and the release notes (tools/whats-new.mjs).
//   node --test void/tests/whats-new.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compareVersions, createWhatsNew, offerOnlyNew, unseenEntries } from '../extensions/whats-new.mjs'
import { createHost, listen } from '../extensions/host.mjs'
import { MAX_BODY, notes, splitT3Notes, stamp } from '../../tools/whats-new.mjs'

const item = (en, extension) => ({ title: { en, de: `${en} (de)` }, text: { en: `${en} text` }, ...(extension ? { extension } : {}) })

test('versions: void.N counts as a number, plain T3 versions come before void.1', () => {
  assert.ok(compareVersions('0.1.13-void.10', '0.1.13-void.9') > 0)
  assert.ok(compareVersions('0.1.14-void.1', '0.1.13-void.12') > 0)
  assert.ok(compareVersions('0.1.13', '0.1.13-void.1') < 0)
  assert.equal(compareVersions('v0.1.13-void.4', '0.1.13-void.4'), 0)
})

test('stamp: the texts under next belong to the version being built, once', () => {
  const data = { next: [item('A')], released: [{ version: '0.1.13-void.9', upstream: 'v0.1.13', items: [item('old')] }] }
  const once = stamp(data, '0.1.13-void.10', 'v0.1.13')
  assert.deepEqual(once.next, [])
  assert.equal(once.current, '0.1.13-void.10')
  assert.deepEqual(once.released.map(e => e.version), ['0.1.13-void.10', '0.1.13-void.9'])
  assert.deepEqual(once.released[0].items, [item('A')])
  // The build job and the publish job both stamp: the second time adds nothing.
  assert.deepEqual(stamp(once, '0.1.13-void.10', 'v0.1.13'), once)
})

test('unseen: after an update everything since the last seen version; a first start only the current one', () => {
  const data = {
    current: '0.1.13-void.11',
    released: [
      { version: '0.1.13-void.12', items: [item('future')] },
      { version: '0.1.13-void.11', items: [item('C')] },
      { version: '0.1.13-void.10', items: [] },
      { version: '0.1.13-void.9', items: [item('B', 'computer-use')] },
      { version: '0.1.13-void.8', items: [item('A')] },
    ],
  }
  assert.deepEqual(unseenEntries(data, '0.1.13-void.8').map(e => e.version), ['0.1.13-void.11', '0.1.13-void.9'])
  assert.deepEqual(unseenEntries(data, null).map(e => e.version), ['0.1.13-void.11'])
  assert.deepEqual(unseenEntries(data, '0.1.13-void.11'), [])
  assert.equal(unseenEntries(data, '0.1.13-void.8')[1].items[0].extension, 'computer-use')
  // An update that only brings a new T3 Code has no points of its own: no window.
  assert.deepEqual(unseenEntries({ ...data, current: '0.1.13-void.10' }, '0.1.13-void.9'), [])
})

test('host: GET /v1/whats-new answers until the window was closed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-new-'))
  const file = path.join(root, 'whats-new.json')
  fs.writeFileSync(file, JSON.stringify({ current: '0.1.13-void.10', released: [{ version: '0.1.13-void.10', items: [item('A', 'computer-use')] }] }))
  const whatsNew = createWhatsNew({ file, seenFile: path.join(root, 'state', 'seen.json') })
  const host = createHost({ featuresDir: path.join(root, 'features'), features: [], stateFile: path.join(root, 'state.json'), whatsNew })
  const [status, first] = await host.handle('GET', '/v1/whats-new', null)
  assert.equal(status, 200)
  assert.deepEqual(first.entries.map(e => e.version), ['0.1.13-void.10'])
  assert.equal((await host.handle('POST', '/v1/whats-new/seen', null))[0], 200)
  assert.deepEqual((await host.handle('GET', '/v1/whats-new', null))[1].entries, [])
  // The page About Void Code can show the current points again, without switches and without changing what was seen.
  const again = (await host.handle('GET', '/v1/whats-new/current', null))[1]
  assert.deepEqual(again.entries.map(e => e.version), ['0.1.13-void.10'])
  assert.equal(again.entries[0].items[0].extension, null)
  assert.deepEqual((await host.handle('GET', '/v1/whats-new', null))[1].entries, [])
  assert.equal((await host.handle('GET', '/v1/whats-new/other', null))[0], 404)
  // A host without the texts (tests, older builds) still answers extensions only.
  const bare = createHost({ featuresDir: path.join(root, 'features'), features: [], stateFile: path.join(root, 'state2.json') })
  assert.equal((await bare.handle('GET', '/v1/whats-new', null))[0], 404)
})

// An extension "cu" whose one required check is in place once globalThis.cuSetUp is true.
const CU = `
export default {
  defaultEnabled: () => false,
  async checks() { return [{ id: 'engine', required: true, state: globalThis.cuSetUp ? 'ok' : 'missing', action: 'install', title: { en: 'Engine' } }] },
  options: [{ id: 'compact', label: { en: 'Compact' }, default: false }],
  actions: { install: { label: { en: 'Install' }, async run() { globalThis.cuSetUp = true } } },
}
`

function whatsNewHost(stored) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-new-ext-'))
  fs.mkdirSync(path.join(root, 'features', 'cu'), { recursive: true })
  fs.writeFileSync(path.join(root, 'features', 'cu', 'extension.mjs'), CU)
  const file = path.join(root, 'whats-new.json')
  fs.writeFileSync(file, JSON.stringify({
    current: '0.1.14-void.2',
    released: [
      { version: '0.1.14-void.2', items: [item('Computer Use: better', 'cu'), item('Gone', 'removed-extension'), item('Plain')] },
      { version: '0.1.14-void.1', items: [item('Old')] },
    ],
  }))
  const stateFile = path.join(root, 'state.json')
  if (stored) fs.writeFileSync(stateFile, JSON.stringify({ version: 1, extensions: { cu: stored } }))
  fs.writeFileSync(path.join(root, 'seen.json'), JSON.stringify({ seen: '0.1.14-void.1' }))
  let host = null
  const whatsNew = createWhatsNew({ file, seenFile: path.join(root, 'seen.json'), isNewExtension: id => host.isNewToUser(id) })
  host = createHost({ featuresDir: path.join(root, 'features'), features: [{ id: 'cu', extension: 'extension.mjs', name: 'CU' }], stateFile, whatsNew })
  return { root, host }
}

const offered = async host => (await host.handle('GET', '/v1/whats-new', null))[1].entries.flatMap(e => e.items.map(i => i.extension))

test('the window offers an extension\'s switch only to someone for whom it is new; news about one in use stays plain news', async () => {
  globalThis.cuSetUp = false
  // Never touched (first start stored the default "off"), not set up: the switch is offered.
  const fresh = whatsNewHost(null)
  await fresh.host.load()
  assert.deepEqual(await offered(fresh.host), ['cu', null, null])
  // Switched on: every point stays, none offers the switch again (the bug: Computer Use introduced after each update).
  const on = whatsNewHost({ enabled: true, options: { compact: false } })
  await on.host.load()
  const [, answer] = await on.host.handle('GET', '/v1/whats-new', null)
  assert.deepEqual(answer.entries.map(e => e.items.map(i => i.title.en)), [['Computer Use: better', 'Gone', 'Plain']])
  assert.deepEqual(await offered(on.host), [null, null, null])
  // Used before and switched off again, or only an option changed: not new either.
  for (const stored of [{ enabled: false, used: true }, { enabled: false, options: { compact: true } }]) {
    const { host } = whatsNewHost(stored)
    await host.load()
    assert.deepEqual(await offered(host), [null, null, null], JSON.stringify(stored))
  }
  // Met before use was remembered, off, but set up already (every required check in place): used once, not new.
  globalThis.cuSetUp = true
  const setUp = whatsNewHost({ enabled: false })
  await setUp.host.load()
  assert.deepEqual(await offered(setUp.host), [null, null, null])
  // A new extension that needs no setup (every check in place from the start) is still new: offered.
  const ready = whatsNewHost(null)
  await ready.host.load()
  assert.ok(ready.host.state.extensions.cu.addedAt)
  assert.deepEqual(await offered(ready.host), ['cu', null, null])
  // Asked while the host is still loading its extensions: waits for them instead of guessing.
  globalThis.cuSetUp = false
  const early = whatsNewHost(null)
  const loading = early.host.load()
  assert.deepEqual(await offered(early.host), ['cu', null, null])
  await loading
  for (const { root } of [fresh, on, setUp, ready, early]) fs.rmSync(root, { recursive: true, force: true })
})

test('using an extension is remembered: switching it on, a setup step or an option, and switching off keeps it', async () => {
  globalThis.cuSetUp = false
  const { root, host } = whatsNewHost(null)
  await host.load()
  assert.equal(await host.isNewToUser('cu'), true)
  assert.equal((await host.handle('POST', '/v1/extensions/cu/actions/install', null))[0], 200)
  for (let i = 0; i < 100 && host.entries.get('cu').operation?.phase === 'running'; i++) await new Promise(r => setTimeout(r, 10))
  assert.equal((await host.handle('POST', '/v1/extensions/cu/enabled', { enabled: true }))[0], 200)
  assert.equal((await host.handle('POST', '/v1/extensions/cu/enabled', { enabled: false }))[0], 200)
  globalThis.cuSetUp = false
  const stored = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8')).extensions.cu
  assert.deepEqual({ ...stored, addedAt: undefined }, { enabled: false, used: true, addedAt: undefined })
  assert.equal(await host.isNewToUser('cu'), false)
  assert.equal(await host.isNewToUser('removed-extension'), false)
  fs.rmSync(root, { recursive: true, force: true })
})

test('offerOnlyNew: a failing or missing answer counts as "not new", and each extension is asked once', async () => {
  const entries = [{ version: '1', items: [{ title: { en: 'a' }, text: null, extension: 'x' }, { title: { en: 'b' }, text: null, extension: 'x' }, { title: { en: 'c' }, text: null, extension: 'y' }] }]
  const asked = []
  const result = await offerOnlyNew(entries, async id => {
    asked.push(id)
    if (id === 'y') throw new Error('checks failed')
    return true
  })
  assert.deepEqual(asked, ['x', 'y'])
  assert.deepEqual(result[0].items.map(i => i.extension), ['x', 'x', null])
  assert.deepEqual((await offerOnlyNew(entries, null))[0].items.map(i => i.extension), [null, null, null])
})

test('the window\'s own requests reach the service: 127.0.0.1:<port> with the app\'s Origin or none, closing writes "seen"', async () => {
  globalThis.cuSetUp = false
  const { root, host } = whatsNewHost(null)
  await host.load()
  const server = listen(host, 0)
  await new Promise(r => server.once('listening', r))
  const base = `http://127.0.0.1:${server.address().port}/v1/whats-new`
  try {
    // Node's fetch sends Host 127.0.0.1:<port>, like the window does.
    for (const headers of [{}, { Origin: 't3code://app' }]) {
      const view = await fetch(base, { headers })
      assert.equal(view.status, 200, JSON.stringify(headers))
      assert.equal(view.headers.get('access-control-allow-origin'), 't3code://app')
      assert.equal((await view.json()).entries.length, 1)
    }
    // markWhatsNewSeen: a "simple" POST without a body, text/plain, no preflight.
    const seen = await fetch(`${base}/seen`, { method: 'POST', headers: { 'Content-Type': 'text/plain' } })
    assert.equal(seen.status, 200)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'seen.json'), 'utf8')), { seen: '0.1.14-void.2' })
    assert.deepEqual((await (await fetch(base)).json()).entries, [])
    // The preflight a page would need for other requests is answered too.
    assert.equal((await fetch(`${base}/seen`, { method: 'OPTIONS', headers: { Origin: 't3code://app' } })).status, 204)
  } finally {
    server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

const T3_BODY = [
  '**v0.1.14** · 120 changes from 30 contributors',
  '',
  '- **Workflow subjects.** Link workflow runs to an issue.',
  '- **Copy file paths.** Copy a file’s full path.',
  '',
  '### Plus 110 more bug fixes and performance improvements.',
  '',
  '<details>',
  '<summary>Full changelog</summary>',
  '',
  "## What's Changed",
  '* fix(web): something by @someone in https://github.com/pingdotgg/t3code/pull/1',
  '</details>',
  '',
].join('\n')

test('notes: T3 Code\'s own notes word for word when the release moves to a new T3 Code', () => {
  const t3 = splitT3Notes(T3_BODY)
  assert.equal(t3.stats, '120 changes from 30 contributors')
  assert.deepEqual(t3.bullets, ['- **Workflow subjects.** Link workflow runs to an issue.', '- **Copy file paths.** Copy a file’s full path.'])
  assert.equal(t3.footer, '### Plus 110 more bug fixes and performance improvements.')

  const data = stamp({ next: [item('Ticks', 'computer-use')], released: [] }, '0.1.14-void.1', 'v0.1.14')
  const text = notes({ data, version: '0.1.14-void.1', upstream: 'v0.1.14', previousUpstream: 'v0.1.13', t3Body: T3_BODY })
  const lines = text.split('\n')
  assert.equal(lines[0], '**v0.1.14-void.1** · 1 change in Void Code · T3 Code v0.1.14: 120 changes from 30 contributors')
  assert.ok(text.includes('- **Ticks.** Ticks text'))
  for (const bullet of t3.bullets) assert.ok(text.includes(bullet))
  assert.ok(text.includes(t3.footer))
  assert.ok(text.includes("## What's Changed\n* fix(web): something by @someone in https://github.com/pingdotgg/t3code/pull/1\n\n</details>"))
  assert.ok(text.indexOf('- **Ticks.**') < text.indexOf('- **Workflow subjects.**'))
  assert.ok(text.trimEnd().endsWith('The installer is not signed.'))
})

test('notes: the same T3 Code says so and leaves its notes out', () => {
  const data = stamp({ next: [item('Ticks')], released: [] }, '0.1.13-void.10', 'v0.1.13')
  const text = notes({ data, version: '0.1.13-void.10', upstream: 'v0.1.13', previousUpstream: 'v0.1.13', t3Body: T3_BODY })
  assert.ok(text.startsWith('**v0.1.13-void.10** · 1 change in Void Code · based on T3 Code v0.1.13\n'))
  assert.ok(!text.includes('Workflow subjects'))
  assert.ok(text.trimEnd().endsWith('Unofficial, independent project. Not affiliated with, endorsed by, or maintained by T3 Tools, Inc. The installer is not signed.'))
  assert.ok(!text.includes('<details>'))
  // A new T3 Code alone: only T3 Code's notes.
  const t3only = notes({ data: stamp({ next: [], released: [] }, '0.1.14-void.1', 'v0.1.14'), version: '0.1.14-void.1', upstream: 'v0.1.14', previousUpstream: 'v0.1.13', t3Body: T3_BODY })
  assert.ok(t3only.startsWith('**v0.1.14-void.1** · T3 Code v0.1.14: 120 changes from 30 contributors\n'))
  assert.ok(!t3only.includes('### Void Code'))
})

test('notes: a changelog too long for GitHub ends early and links to the full one', () => {
  // T3 Code v0.1.14's notes alone were 124,999 characters; with ours GitHub refused the release.
  const long = Array.from({ length: 3000 }, (_, i) => `* fix(web): change number ${i} by @someone in https://github.com/pingdotgg/t3code/pull/${i}`)
  const body = T3_BODY.replace('* fix(web): something', `${long.join('\n')}\n* fix(web): something`)
  assert.ok(body.length > MAX_BODY)
  const data = stamp({ next: [item('Ticks')], released: [] }, '0.1.14-void.1', 'v0.1.14')
  const text = notes({ data, version: '0.1.14-void.1', upstream: 'v0.1.14', previousUpstream: 'v0.1.13', t3Body: body })
  assert.ok(text.length <= MAX_BODY, `${text.length}`)
  assert.ok(text.includes('- **Ticks.** Ticks text'))
  assert.ok(text.includes('- **Workflow subjects.**'))
  assert.ok(text.includes('change number 0 by'))
  assert.ok(!text.includes('change number 2999 by'))
  assert.ok(text.includes("Cut here to fit on GitHub; T3 Code's full notes are in [T3 Code v0.1.14](https://github.com/pingdotgg/t3code/releases/tag/v0.1.14).\n\n</details>"))
  assert.ok(text.trimEnd().endsWith('The installer is not signed.'))
  // Short notes stay word for word.
  assert.ok(!notes({ data, version: '0.1.14-void.1', upstream: 'v0.1.14', previousUpstream: 'v0.1.13', t3Body: T3_BODY }).includes('Cut here'))

  // v0.1.14 itself: no <details>, every change a bullet. Then the bullets end early.
  const bulletsOnly = `## What's Changed\n${long.join('\n')}\n`
  const short = notes({ data, version: '0.1.14-void.1', upstream: 'v0.1.14', previousUpstream: 'v0.1.13', t3Body: bulletsOnly })
  assert.ok(short.length <= MAX_BODY, `${short.length}`)
  assert.ok(short.includes('- **Ticks.** Ticks text'))
  assert.ok(short.includes('change number 0 by'))
  assert.ok(!short.includes('change number 2999 by'))
  assert.ok(short.includes("Cut here to fit on GitHub; T3 Code's full notes are in"))
  assert.ok(short.trimEnd().endsWith('The installer is not signed.'))
})

test('the texts in the repo are well formed', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../whats-new.json', import.meta.url), 'utf8'))
  for (const entry of [...data.next, ...data.released.flatMap(e => e.items)]) {
    assert.equal(typeof entry.title.en, 'string')
    assert.equal(typeof entry.title.de, 'string')
    if (entry.text) assert.equal(typeof entry.text.de, 'string')
    // The window looks the extension up by its id; a typo would quietly drop the switch.
    if (entry.extension) assert.ok(fs.existsSync(new URL(`../features/${entry.extension}/feature.json`, import.meta.url)), entry.extension)
    // A Windows path keeps its backslashes (lost when they are typed into JSON unescaped).
    for (const text of [entry.title, entry.text ?? {}].flatMap(Object.values)) assert.doesNotMatch(text, /\b[A-Z]:[A-Za-z]/, text)
  }
})

test('the release notes count the fixes taken over from T3 Code, in the first release that counts them and whenever there are more', () => {
  const data = stamp({ next: [item('A')], released: [] }, '0.1.16-void.12', 'v0.1.16')
  const first = more => notes({ data, version: '0.1.16-void.12', upstream: 'v0.1.16', previousUpstream: 'v0.1.16', ...more }).split('\n')[0]
  assert.equal(first({ backports: 237 }), '**v0.1.16-void.12** · 1 change in Void Code · based on T3 Code v0.1.16 · 237 fixes taken over from newer T3 Code so far')
  assert.match(first({ backports: 238, previousBackports: 237 }), / · 238 fixes taken over/)
  for (const same of [{}, { backports: 237, previousBackports: 237 }, { backports: 236, previousBackports: 237 }]) assert.doesNotMatch(first(same), /taken over/)
  const text = workflow()
  const count = "jq '[.patches[] | select(.kind != \"own\")] | length' void/backports/backports.json"
  assert.equal(text.split(count).length, 3, 'in the notes and in what the release remembers')
  assert.match(text, /jq '\.backports \/\/ 0' release\.json/)
  assert.match(text, /"released": "%s", "backports": %s \}/)
})

const workflow = () => fs.readFileSync(path.join(import.meta.dirname, '..', '..', '.github', 'workflows', 'release.yml'), 'utf8')

test('release run: the stable T3 Code before this one is looked up in all upstream releases, and its absence stops the run early', () => {
  const lines = workflow().split('\n')
  const lookup = lines.find(line => line.includes('previous="$(gh api'))
  assert.ok(lookup, 'the lookup of the previous stable release')
  // Nightlies push stable releases out of the newest 100 within weeks.
  assert.match(lookup, /gh api --paginate "repos\/\$UPSTREAM\/releases\?per_page=100"/)
  assert.ok(lines.some(line => /\[\[ -n "\$previous" \]\] \|\| \{.*exit 1; \}/.test(line)), 'an empty "previous" fails the check job')
})

test('release run: when void moved on meanwhile, the release entry goes into the current file and newer texts stay under next', async () => {
  const { settle } = await import('../../tools/whats-new.mjs')
  const before = { next: [item('Shipped A'), item('Shipped B')], released: [{ version: '0.1.13-void.11', upstream: 'v0.1.13', items: [item('Old')] }], current: '0.1.13-void.11', upstream: 'v0.1.13' }
  const ours = stamp(before, '0.1.14-void.1', 'v0.1.14')
  // Pushed to void during the run: a new text, and a typo fix in a text that already shipped.
  const theirs = { ...before, next: [item('Shipped A'), { ...item('Shipped B'), text: { en: 'fixed text' } }, item('New C')] }
  const settled = settle(theirs, ours, '0.1.14-void.1')
  assert.deepEqual(settled.next.map(i => i.title.en), ['New C'])
  assert.deepEqual(settled.released.map(e => e.version), ['0.1.14-void.1', '0.1.13-void.11'])
  assert.deepEqual(settled.released[0].items.map(i => i.title.en), ['Shipped A', 'Shipped B'])
  assert.equal(settled.current, '0.1.14-void.1')
  assert.equal(settled.upstream, 'v0.1.14')
  // Again on its own result (a further retry): the same.
  assert.deepEqual(settle(settled, ours, '0.1.14-void.1'), settled)
  assert.throws(() => settle(theirs, before, '0.1.14-void.1'), /not stamped/)
})

test('release run: a re-run finds the release already out and finishes, and the commit is never rebased over whats-new.json', () => {
  const text = workflow()
  assert.match(text, /gh release view "v\$VERSION"/)
  assert.match(text, /if \[\[ "\$state" == "published" \]\]/)
  assert.match(text, /gh release upload "v\$VERSION" -R "\$GITHUB_REPOSITORY" --clobber/)
  assert.doesNotMatch(text, /pull -q --rebase/)
  assert.match(text, /git reset -q --hard origin\/void/)
  assert.match(text, /whats-new\.mjs" settle void\/whats-new\.json "\$VERSION" "\$stamped"/)
})
