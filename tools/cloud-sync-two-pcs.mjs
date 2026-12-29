// Two PCs and one cloud: starts two packaged Void Codes beside each other on Windows, each with its own home, data
// folder, database, services and agent, gives both the same cloud folder and syncs between them the way two people at
// two PCs would, with mouse and keyboard in the real windows. The database and the service are only read, to see that
// what the window shows is there. PC 1 speaks German, PC 2 English.
//   node tools/cloud-sync-two-pcs.mjs <exe> <seed statev2.sqlite> <out dir> [large]
// What it goes through: setting up and saving, with a look for readable text in the cloud and for the password in every
// file and log; the other PC with a wrong and the right password, folders for the projects, fetching, going on with the
// agent; there and back; a file that a program holds open on one PC while it is new on the other; both going on with the
// same thread; both syncing at the same moment, with a cloud that is late;
// the power going while it saves and while it fetches; a cloud that is away, a thread at work, one that is open, one
// that is deleted; disconnecting; another password, and what the other PC says to it; a forgotten one, set anew on a PC that
// has the key, and a new start that first fetches what only the cloud has, with another power cut; a second folder with
// the name of Cloud Sync; a WebDAV server in place of the folder.
// "large" instead measures 300 threads with 30,000 messages.
// Only on a throwaway machine of GitHub Actions. The agent is a stand-in (lib/fake-agent.mjs), and the cloud is a folder
// of this run: Cloud Sync itself refuses a test copy everything else (lib/bring.mjs has the rules for what must come out).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startFakeWebdav } from '../void/tests/fixtures/cloud-sync/fake-webdav.mjs'
import { CHOICE, NEW_PASSWORD, Pc, SETUP } from './lib/cloud-sync-pc.mjs'
import { mainWindow } from './lib/native-probes.mjs'
import { doubles, filesIn, makeFolder, noise, picture, readableIn, saidProblems, threadProblems } from './lib/two-pcs.mjs'
import { desktopShot, onlyOnGitHub, powershell, report, until, wait } from './lib/windows-app.mjs'
import { bringToFront, pickFromMenu, rightClick, windowsOf } from './lib/windows-desk.mjs'

onlyOnGitHub()
const [exe, seed, out] = process.argv.slice(2, 5).map(p => path.resolve(p))
const LARGE = process.argv[5] === 'large'
const { check, info, step, finish } = report(LARGE ? 'Cloud Sync with many threads' : 'Cloud Sync between two PCs', out)
// The runner's own name for its temporary folder is a short one (RUNNER~1), and Cloud Sync only lets a test copy into
// a cloud below that folder.
const work = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'void-two-pcs-'))
const cloud = path.join(work, 'Meine Cloud')
fs.mkdirSync(cloud)

const PASSWORD = 'Haubentaucher-tanzen-1887', FORGOTTEN = 'Haubentaucher-tanzen-1888', ANEW = 'Blaumeisen-singen-leise-42', CHANGED = 'Zilpzalp-zwitschert-zweimal-77', SERVER_PASSWORD = 'app-password-1'
const PASSWORDS = [PASSWORD, FORGOTTEN, ANEW, CHANGED, SERVER_PASSWORD]
const list = problems => problems.slice(0, 5).join(' | ') + (problems.length > 5 ? ` | and ${problems.length - 5} more` : '')
const good = (name, problems, detail = '') => check(name, problems.length === 0, list(problems) || detail)
/** Everything the page says about a run. */
const words = ({ headline, lines }) => [headline, ...lines.map(({ text }) => text)]
const seconds = since => Math.round((Date.now() - since) / 100) / 10

const make = (key, name, lang, port, services) => new Pc({ key, name, lang, port, services, exe, out, root: path.join(work, key), agent: path.join(work, `agent-${key}`), env: { OneDrive: cloud, TEMP: work, TMP: work } })
const one = make('pc1', 'Werkstatt-PC', 'de', 9600, 34860)
const two = make('pc2', 'Reise-Laptop', 'en', 9700, 35860)
const both = [one, two]

/** One part: what goes wrong in it fails it and leaves the others their turn. Whether it ran to its end. */
async function part(name, fn) {
  step(name)
  const since = Date.now()
  try {
    await fn()
    info(`${name}: ${seconds(since)} s`)
    return true
  } catch (error) {
    check(`${name}: ran to its end`, false, String(error?.stack ?? error).split('\n').slice(0, 4).join(' '))
    const file = `failed-${name.replace(/\W+/g, '-')}`
    desktopShot(path.join(out, `${file}.png`))
    for (const pc of both) {
      await pc.app?.shot(`${file}-${pc.key}.png`).catch(() => {})
      info(`${pc.name}: ${JSON.stringify(await pc.cloud('report').catch(String))?.slice(0, 1500)}`)
    }
  }
}

// ---- what somebody does on the page of Cloud Sync ----

/** From "Set up" to the step after the password. `way` chooses the cloud. */
async function connectCloud(pc, { button = 'Set up', way = () => pc.pickCloud('OneDrive'), password, isNew, name = pc.name }) {
  await pc.press(button)
  await way()
  await pc.press('Next', SETUP)
  await enterPassword(pc, { password, isNew, name })
}
async function enterPassword(pc, { password, isNew, name = pc.name }) {
  const first = isNew ? 'New password' : 'Your Cloud Sync password'
  await pc.see(`the field "${pc.t(first)}"`, `[...document.querySelectorAll('label')].some(l => l.textContent.trim() === ${JSON.stringify(pc.t(first))})`)
  await pc.fill(first, password)
  if (isNew) await pc.fill('Once more', password)
  await pc.fill('Name of this PC', name)
  await pc.press('Connect', SETUP)
}
/** The setup's last step on the PC that made the vault. */
async function saveFirst(pc) {
  const before = (await pc.cloud()).report?.endedAt ?? 0
  await pc.press('Save threads', SETUP, 120_000)
  return before
}
/** The setup's last step on a PC that has everything already. */
async function nothingToFetch(pc) {
  await pc.see('the last step', `Boolean(${pc.button('Done', SETUP)}) || Boolean(${SETUP}?.querySelector('[data-void-cloud-group]'))`, 120_000)
  const said = await pc.js(`${SETUP}.innerText.replace(/\\s+/g, ' ')`), done = await pc.js(`Boolean(${pc.button('Done', SETUP)})`)
  check(`the setup of ${pc.name} sees that everything is there already`, done, said.slice(0, 600))
  await pc.press(done ? 'Done' : 'Later', SETUP)
}
/** Where a project's threads are to go on: presses its list and picks an entry. */
async function pickFolder(pc, title, entry, stays = true) {
  // The page behind the window for fetching may have the same list.
  const box = `[...(${stays ? SETUP : 'document'}?.querySelectorAll('[role=combobox]') ?? [])].find(e => e.getAttribute('aria-label') === ${JSON.stringify(pc.t('Folder for {project}', { project: title }))})`
  await pc.click(`the folder of ${title}`, box)
  await pc.click(`"${entry}"`, `[...document.querySelectorAll('[role=option]')].find(e => e.getClientRects().length && e.textContent.trim() === ${JSON.stringify(entry)})`)
  // On the page a project may leave the list once it is told, in the window for fetching it stays.
  await pc.see(`"${entry}" to be chosen`, `${stays ? '' : `!${box} || `}${box}?.textContent.includes(${JSON.stringify(entry)}) && ![...document.querySelectorAll('[role=option]')].some(e => e.getClientRects().length)`)
}
/** Waits until a run has done some of its threads, but not all. */
const midway = (pc, some) => until(`${pc.name} to be in the middle of it`, async () => {
  const { running } = await pc.cloud()
  return running && ['save', 'fetch'].includes(running.phase) && running.done >= some && running.done < running.total && running
}, 120_000, 40)

/** Holds a file open as a program does that shows it: others may read it, but not replace it. Returns how to let go. */
async function holdOpen(file) {
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$f = [IO.File]::Open($env:VOID_HELD, 'Open', 'Read', 'Read'); 'held'; [void][Console]::In.ReadLine(); $f.Close()"], { env: { ...process.env, VOID_HELD: file }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  let said = ''
  holder.stdout.on('data', chunk => { said += chunk })
  await until(`${path.basename(file)} to be held open`, () => said.includes('held'), 60_000, 100)
  return () => new Promise(resolve => {
    holder.once('close', resolve)
    holder.stdin.end('\n')
  })
}

const compare = (name, ids) => good(name, threadProblems(one.threads(), two.threads(), ids))
const noDoubles = pc => good(`nothing is there twice on ${pc.name}`, doubles(pc.threads()))

// ---- what is on the two PCs before ----

const say = (...texts) => texts.map(text => (typeof text === 'string' ? { text } : text))
const talk = (count, about, length = 0) => Array.from({ length: count }, (_, i) => ({ text: `${i % 2 ? 'Antwort' : 'Frage'} ${i + 1} zu ${about}${length ? `\n\n${noise(length)}` : ''}` }))

async function prepareLarge() {
  const folder = makeFolder(path.join(one.home, 'Projekte', 'Großer Bestand'))
  const threads = Array.from({ length: 300 }, (_, i) => ({ id: crypto.randomUUID(), project: 'p-large', title: `Bestand ${String(i + 1).padStart(3, '0')}`, minute: i, messages: talk(100, `Thread ${i + 1}`, 400) }))
  await one.prepare(seed, { projects: [{ id: 'p-large', title: 'Großer Bestand', folder }], threads })
  await two.prepare(seed, { projects: [{ id: 'p-own', title: 'Eigenes', folder: makeFolder(path.join(two.home, 'Eigenes')) }], threads: [{ id: crypto.randomUUID(), project: 'p-own', title: 'Nur hier', messages: talk(4, 'Nur hier') }] })
}

const LONG = 'Langer Umbau am Zaunkönignest', PICTURE = 'Bild vom Eisvogel', TALK = 'Kohlmeisenkasten bauen', FREE = 'Frei wie ein Mauersegler', SHOP = 'Werkstatt für Rotkehlchen', FORKED = 'Zwei Wege zum Pirol', GONE = 'Bald gelöschter Wiedehopf', BUSY = 'Fleißiger Buntspecht', ALONE = 'Einsamer Steinkauz', OPEN = 'Offener Wendehals'
/** Stands in a message, a title, a project, a folder and a file: none of it may be readable in the cloud. */
const SECRETS = ['Zaunkönignest', 'Eisvogel', 'Kohlmeisenkasten', 'Mauersegler', 'Rotkehlchen', 'Pirol', 'Wiedehopf', 'Buntspecht', 'Steinkauz', 'Wendehals', 'Grüße aus Köln', 'Werkstatt', 'Alleinprojekt', 'Turmfalke', 'Notiz für später', 'example.invalid', 'Reise-Laptop', 'Stapel 07', 'user_message', 'statev2']
const ids = {}

async function prepareUsual() {
  const id = title => (ids[title] ??= crypto.randomUUID())
  const inHome = (pc, ...names) => path.join(pc.home, 'Projekte', ...names)
  const free = path.join(one.voidHome, 'scratch', 'mauersegler-1')
  fs.mkdirSync(free, { recursive: true })
  fs.writeFileSync(path.join(free, 'Notiz für später.txt'), 'Der Turmfalke brütet im Kirchturm.\n')
  const shot = { id: `${id(PICTURE)}-${crypto.randomUUID()}`, name: 'Eisvogel.png' }
  const image = picture([20, 120, 200])
  const thread = (title, project, minute, messages, more = {}) => ({ id: id(title), project, title, minute, messages, ...more })
  await one.prepare(seed, {
    projects: [
      { id: 'p1-koeln', title: 'Grüße aus Köln', folder: makeFolder(inHome(one, 'Grüße aus Köln'), { git: 'https://git.example.invalid/ada/gruesse.git' }) },
      { id: 'p1-shop', title: 'Werkstatt', folder: makeFolder(inHome(one, 'Werkstatt')) },
      { id: 'p1-alone', title: 'Alleinprojekt', folder: makeFolder(inHome(one, 'Alleinprojekt')) },
      { id: 'p1-free', title: 'No project', folder: path.join(one.voidHome, 'scratch') },
    ],
    threads: [
      thread(LONG, 'p1-koeln', 190, talk(600, 'dem Zaunkönignest', 60)),
      thread(PICTURE, 'p1-koeln', 191, say({ text: 'Was ist auf dem Bild? Ein Eisvogel?', attachments: [{ type: 'image', id: shot.id, name: shot.name, mimeType: 'image/png', sizeBytes: image.length }] }, 'Ja, ein Eisvogel.')),
      thread(TALK, 'p1-koeln', 199, say('Der Kohlmeisenkasten braucht ein Loch von 32 mm.', 'Gut, 32 mm.')),
      thread(FREE, 'p1-free', 192, say('Merke dir den Turmfalken.', 'Gemerkt.'), { folder: free }),
      thread(SHOP, 'p1-shop', 193, talk(8, 'der Werkstatt für Rotkehlchen')),
      thread(FORKED, 'p1-koeln', 198, say('Zwei Wege führen zum Pirol.', 'Welchen nehmen wir?')),
      thread(GONE, 'p1-koeln', 194, talk(4, 'dem Wiedehopf')),
      thread(BUSY, 'p1-koeln', 197, talk(4, 'dem Buntspecht')),
      thread(OPEN, 'p1-koeln', 196, talk(4, 'dem Wendehals')),
      thread(ALONE, 'p1-alone', 195, talk(6, 'dem Steinkauz')),
      ...Array.from({ length: 60 }, (_, i) => thread(`Stapel ${String(i + 1).padStart(2, '0')}`, 'p1-koeln', i, talk(12, `Stapel ${i + 1}`, 24_000))),
    ],
    attachments: { [`${shot.id}.png`]: image },
  })
  ids.attachment = shot.id
  makeFolder(path.join(two.voidHome, 'projects', 'Werkstatt'))
  await two.prepare(seed, {
    projects: [
      { id: 'p2-koeln', title: 'Gruesse', folder: makeFolder(inHome(two, 'gruesse'), { git: 'git@git.example.invalid:ada/gruesse.git' }) },
      { id: 'p2-own', title: 'Nur Laptop', folder: makeFolder(inHome(two, 'Nur Laptop')) },
    ],
    threads: [thread('Unterwegs notiert', 'p2-own', 90, talk(6, 'unterwegs'))],
  })
  ids.first = Object.values(ids).filter(value => value !== shot.id && value !== ids['Unterwegs notiert'])
}

// ---- the parts ----

async function usual() {
  await prepareUsual()
  await part('both start', async () => {
    for (const pc of both) await pc.open()
    check('two Void Codes run beside each other, each with its own services', one.ports.base !== two.ports.base && (await one.cloud().catch(() => null)) === null, `${one.ports.base}, ${two.ports.base}`)
  })

  let setupAt = 0
  const saved = await part('PC 1 sets up and saves, and the power goes', async () => {
    const answer = await one.say(TALK, 'Schreibe auf: Turmfalke und Kohlmeisenkasten zuerst')
    check('the agent of PC 1 works in the project with umlauts in its path', answer.includes('Turmfalke'), answer.slice(0, 200))
    await one.toPage()
    await one.shot('1-switched-off.png')
    await one.turnOn()
    await one.press('Set up')
    await one.see('the clouds', `${SETUP}?.innerText.includes('OneDrive')`)
    await one.shot('1-setup-cloud.png')
    await one.pickCloud('OneDrive')
    await one.press('Next', SETUP)
    await enterPassword(one, { password: PASSWORD, isNew: true })
    await one.see('the last step', `Boolean(${one.button('Save threads', SETUP)})`)
    await one.shot('1-setup-save.png')
    setupAt = Date.now()
    await saveFirst(one)
    await midway(one, 5)
    await one.shot('1-saving.png')
    await one.press('Pause')
    await until('the pause', async () => (await one.cloud()).running?.paused, 20_000, 100)
    await one.powerOff()
    await one.open()
    await one.toPage()
    await one.see('the interrupted sync', `['paused', 'interrupted'].includes(document.querySelector('[data-void-cloud-status]')?.dataset.voidCloudStatus)`)
    const status = await one.status()
    check('after the start the page says that it stopped, and offers to go on', /Angehalten|unterbrochen/.test(status.text) && status.text.includes('Weiter'), status.text)
    await one.shot('1-after-power-cut.png')
    const said = await one.run('Continue')
    check('"Continue" ends the save', said.end === 'done', `${said.headline} ${said.seconds} s, ${seconds(setupAt)} s with the restart`)
    good('and nothing is left behind', said.lines.map(({ text }) => text))
    const all = Object.keys(one.threads()).length
    check('the report counts what was saved before the power went, too', said.headline === `${all} Threads gesichert.`, `${said.headline} Of ${all}`)
    await one.shot('1-saved.png')
    noDoubles(one)
  })

  if (!saved) return info('everything else needs these threads in the cloud')

  await part('nothing readable in the cloud', async () => {
    const files = filesIn(cloud)
    check('the cloud holds the threads', files.length > 60 && files.reduce((sum, file) => sum + fs.statSync(file).size, 0) > 10_000_000, `${files.length} files, ${Math.round(files.reduce((sum, file) => sum + fs.statSync(file).size, 0) / 1e6)} MB`)
    good('no title, text, project, folder, file name or password stands readable in it', readableIn(files, [...SECRETS, ...PASSWORDS]).map(({ word, file }) => `${word} in ${path.relative(cloud, file)}`))
  })

  await part('PC 2 with a wrong password', async () => {
    await two.toPage()
    await two.turnOn()
    await connectCloud(two, { password: FORGOTTEN, isNew: false })
    await two.see('the refusal', `${SETUP}?.querySelector('input[type=password][aria-invalid=true]') !== null`)
    const said = await two.js(`${SETUP}.innerText`)
    check('a wrong password is refused in clear words', said.includes('The password does not fit this cloud.') || /password.*(fit|right|match)/i.test(said), said.replace(/\s+/g, ' ').slice(0, 400))
    check('and nothing is connected', (await two.cloud()).connected === false)
    await two.shot('2-wrong-password.png')
  })

  const fetched = await part('PC 2 fetches, and the power goes', async () => {
    await two.fill('Your Cloud Sync password', PASSWORD)
    await two.press('Connect', SETUP)
    await two.see('the threads to choose from', `${CHOICE}?.querySelectorAll('[data-void-cloud-group]').length >= 4 || ${SETUP}?.querySelectorAll('[data-void-cloud-group]').length >= 4`)
    const groups = await two.js(`[...document.querySelectorAll('[data-void-cloud-group]')].map(e => ({ text: e.innerText.replace(/\\s+/g, ' '), folder: e.querySelector('[role=combobox]')?.title ?? null }))`)
    const group = title => groups.find(({ text }) => text.includes(title))
    info(`the choice: ${JSON.stringify(groups).slice(0, 1500)}`)
    check('the project with the same git address is found under its other name', Boolean(group('Grüße aus Köln')?.folder?.endsWith('gruesse')), JSON.stringify(group('Grüße aus Köln')))
    check('so is the folder with the same name', Boolean(group('Werkstatt')?.folder?.endsWith('Werkstatt')), JSON.stringify(group('Werkstatt')))
    await pickFolder(two, 'Alleinprojekt', 'Without a project')
    await two.shot('2-choose-threads.png')
    const since = Date.now()
    await two.press('Fetch threads', SETUP)
    await midway(two, 5)
    await two.shot('2-fetching.png')
    const before = two.threads()
    await two.powerOff()
    const cut = Object.keys(two.threads()).length
    check('the power went in the middle of it', cut < ids.first.length, `${Object.keys(before).length} threads before, ${cut} after, of ${ids.first.length + 1}`)
    await two.open()
    await two.toPage()
    const first = await two.status()
    const state = await until('the run to go on by itself', async () => { const now = await two.cloud(); return (now.running || now.report?.endedAt > since) && now }, 60_000, 100)
    check('after the start it goes on by itself, and the page shows it', ['running', 'done', 'starting'].includes(first.kind) || Boolean(state.running), JSON.stringify(first))
    const said = await two.ended(since)
    check('all threads are fetched', said.end === 'done', `${said.headline} ${JSON.stringify(said.lines).slice(0, 300)}; ${seconds(since)} s with the restart`)
    check('the report counts what was there before the power went, too', said.headline.startsWith(`${ids.first.length} threads new on this PC.`), `${said.headline} Of ${ids.first.length}`)
    compare('every thread of PC 1 is on PC 2 with the same messages in the same order', ids.first)
    noDoubles(two)
    check('the threads of PC 2 are still there', Object.values(two.threads()).some(({ title }) => title === 'Unterwegs notiert'))
    const there = two.threads()
    check('each project went where it belongs', there[ids[TALK]]?.project === 'Gruesse' && there[ids[SHOP]]?.project === 'Werkstatt' && !['Alleinprojekt'].includes(there[ids[ALONE]]?.project), JSON.stringify([TALK, SHOP, ALONE, FREE].map(title => there[ids[title]]?.project)))
    const files = filesIn(there[ids[FREE]]?.worktree ?? path.join(work, 'nowhere'))
    check('the file of the thread without a project came along', files.some(file => path.basename(file) === 'Notiz für später.txt' && fs.readFileSync(file, 'utf8').includes('Turmfalke')), files.join(', '))
    await two.shot('2-fetched.png')
  })

  if (!fetched) return info('everything else needs these threads on both PCs')

  await part('the fetched threads in the window of PC 2', async () => {
    for (const title of [SHOP, FREE, TALK]) {
      await two.show(title)
      const wanted = one.threads()[ids[title]].said
      const got = await until(`all of "${title}"`, async () => { const now = await two.shownMessages(); return now.length >= wanted.length && now }, 30_000).catch(() => two.shownMessages())
      const text = said => said.replace(/\s+/g, ' ')
      good(`"${title}" shows the same messages in the same order`, saidProblems(wanted.map(one => ({ ...one, text: '', attachments: [] })), got.map(one => ({ ...one, text: '', attachments: [] }))).concat(wanted.filter(({ text: said }, i) => !text(got[i]?.text ?? '').includes(text(said))).map(({ text: said }) => `not shown: ${said}`)))
    }
    await two.show(LONG)
    const wanted = one.threads()[ids[LONG]].said.map(({ id }) => id)
    // Only the part one sees is in the page.
    await two.see('the end of the long thread', `[...document.querySelectorAll('[data-message-id]')].at(-1)?.dataset.messageId === ${JSON.stringify(wanted.at(-1))}`)
    // The question above stays in view beside them, so it may stand out of its order.
    const got = (await two.shownMessages()).map(({ id }) => wanted.indexOf(id))
    check('the long thread shows its end in order', got.slice(-6).join() === [6, 5, 4, 3, 2, 1].map(back => wanted.length - back).join(), `${got.join(', ')} of ${wanted.length}`)
    await two.show(PICTURE)
    const img = `[...document.querySelectorAll('[data-message-id] img')].find(e => e.naturalWidth === 32)`
    check('the picture is there', await two.see('the picture', `Boolean(${img})`, 30_000).catch(() => false))
    const pictures = `[...document.querySelectorAll('img')].filter(e => e.naturalWidth === 32 && e.getClientRects().length).length`
    const small = await two.js(pictures)
    await two.click('the picture', img)
    check('and opens', await two.see('the picture, opened', `${pictures} > ${small}`, 15_000).catch(() => false))
    await two.shot('2-picture.png')
    await two.hit('Escape', 'Escape', 27)
  })

  await part('PC 2 goes on with a fetched thread', async () => {
    const told = await two.say(TALK, 'Und jetzt das Dach vom Kohlmeisenkasten')
    check('the agent of PC 2 gets the message with what was said before', told.includes('32 mm') && told.includes('Turmfalke'), told.slice(0, 700))
    await two.shot('2-goes-on.png')
    const free = await two.say(FREE, 'Was steht in der Notiz?')
    check('and so in the thread without a project', free.includes('Gemerkt'), free.slice(0, 500))
  })

  await part('there and back', async () => {
    const saved = await two.sync()
    check('PC 2 syncs', saved.end === 'done', `${saved.headline} ${saved.seconds} s`)
    const fetched = await one.sync()
    check('PC 1 gets it', fetched.end === 'done' && one.threads()[ids[TALK]].said.some(({ text }) => text.includes('Und jetzt das Dach')), `${fetched.headline} ${fetched.seconds} s`)
    // A project PC 1 has never seen: its thread waits until one says where it goes on.
    check('a project PC 1 does not know waits for its folder', words(fetched).some(text => text.includes('Unterwegs notiert') && text.includes('braucht noch einen Ordner')), list(words(fetched)))
    await one.shot('1-folder-missing.png')
    await pickFolder(one, 'Nur Laptop', 'Ohne Projekt', false)
    const now = await one.run()
    check('and comes when it is said', now.end === 'done' && Object.values(one.threads()).some(({ title, said }) => title === 'Unterwegs notiert' && said.length === 6), list(words(now)))
    compare('both have the same')
    await one.say(TALK, 'Das Dach ist fertig')
    const again = await one.sync()
    const back = await two.sync()
    check('and back once more', again.end === 'done' && back.end === 'done', `${again.headline} / ${back.headline}`)
    compare('still the same on both')
    for (const pc of both) noDoubles(pc)
    const idle = await one.run()
    check('without news there is nothing to do', idle.headline === 'Alles ist schon auf dem neuesten Stand.', idle.headline)
  })

  await part('a file that is in use on PC 2 never sends its old version back', async () => {
    const file = (pc, name) => path.join(pc.threads()[ids[FREE]].worktree, ...name.split('/')), names = ['out/r.txt', 'z.txt']
    const write = text => {
      for (const name of names) {
        fs.mkdirSync(path.dirname(file(one, name)), { recursive: true })
        fs.writeFileSync(file(one, name), `${name} ${text}\n`)
      }
    }
    const has = pc => names.map(name => { try { return fs.readFileSync(file(pc, name), 'utf8').trim() } catch (error) { return `${name} ${error.code}` } }).join(', ')
    const first = 'out/r.txt alt, z.txt alt', second = 'out/r.txt neu, z.txt neu'
    write('alt')
    await one.say(FREE, 'Zwei Dateien liegen bereit')
    await one.sync()
    await two.sync()
    check('PC 2 has the files of the thread without a project', has(two) === first, has(two))
    write('neu')
    await one.say(FREE, 'Beide Dateien sind neu')
    await one.sync()
    const letGo = await holdOpen(file(two, names[0]))
    try {
      const said = await two.sync()
      check('PC 2 names the file it could not replace, and what to do', words(said).some(text => text.includes(FREE) && text.includes('r.txt') && text.includes('Close programs')), list(words(said)))
      check('the other one came all the same', has(two) === 'out/r.txt alt, z.txt neu', has(two))
      await two.shot('2-file-in-use.png')
      await two.say(FREE, 'Hier geht es trotzdem weiter')
      await two.sync()
      await one.sync()
      check('PC 1 gets the messages and keeps its new files', has(one) === second && one.threads()[ids[FREE]].said.some(({ text }) => text === 'Hier geht es trotzdem weiter'), has(one))
      const copies = filesIn(one.threads()[ids[FREE]].worktree).filter(name => name.includes('.void-backup'))
      check('and no copy lies beside them', copies.length === 0, copies.join(', '))
    } finally {
      await letGo()
    }
    const then = await two.sync()
    check('with the program closed the file comes with the next sync', has(two) === second && !words(then).some(text => text.includes('r.txt')), `${has(two)}; ${list(words(then))}`)
    compare('and the thread is the same', [ids[FREE]])
  })

  await part('a thread that is open waits until it is closed', async () => {
    await one.say(OPEN, 'Der Wendehals dreht den Kopf')
    await one.sync()
    await two.show(OPEN)
    await two.toPage({ leave: false })
    const said = await two.run()
    check('the page says that the thread is open', words(said).some(text => text.includes(OPEN) && text.includes('is open')), list(words(said)))
    const then = await two.sync()
    check('closed, it comes', then.end === 'done' && two.threads()[ids[OPEN]].said.some(({ text }) => text === 'Der Wendehals dreht den Kopf'), list(words(then)))
    compare('and is the same', [ids[OPEN]])
  })

  await part('both go on with the same thread', async () => {
    await Promise.all([one.say(FORKED, 'Wir nehmen den linken Weg'), two.say(FORKED, 'Wir nehmen den rechten Weg')])
    await one.sync()
    await two.sync()
    const told = await two.report()
    check('PC 2 says that both went on and where the other version is', told.includes('Both PCs went on with') && told.includes(FORKED), told.replace(/\s+/g, ' '))
    await two.shot('2-both-went-on.png')
    await one.sync()
    const here = await one.report()
    await one.shot('1-both-went-on.png')
    check('PC 1 says so as well, and where the other version is', here.includes('auf beiden PCs weitergeführt') && here.includes(FORKED), here.replace(/\s+/g, ' '))
    for (const pc of both) {
      const versions = Object.values(pc.threads()).filter(({ title }) => title.startsWith(FORKED))
      const has = text => versions.filter(({ said }) => said.some(one => one.text === text)).length
      check(`nothing is lost on ${pc.name}, and the copy says where it is from`, versions.length === 2 && has('Wir nehmen den linken Weg') === 1 && has('Wir nehmen den rechten Weg') === 1 && has('Zwei Wege führen zum Pirol.') === 2, JSON.stringify(versions.map(({ title, said }) => [title, said.map(({ text }) => text)])))
    }
    const copies = both.map(pc => Object.values(pc.threads()).map(({ title }) => title).filter(title => title.startsWith(FORKED) && title !== FORKED))
    check('the copy names the PC', copies.every(([title]) => /\((vom|from) (Werkstatt-PC|Reise-Laptop), /.test(title ?? '')), JSON.stringify(copies))
    await two.show(copies[1][0] ?? FORKED)
    await two.shot('2-the-copy.png')
    for (const pc of both) await pc.sync()
    compare('both have the same two threads')
    for (const pc of both) noDoubles(pc)
    check('and no third one comes with the next sync', both.every(pc => Object.values(pc.threads()).filter(({ title }) => title.startsWith(FORKED)).length === 2))
  })

  await part('both sync at the same moment, and the cloud is not done yet', async () => {
    // What the program of a cloud leaves behind when it is not sure which file counts.
    const beside = filesIn(cloud).filter(file => /vault\.json$|\.vcm$/.test(file)).map(file => file.replace(/(\.\w+)$/, '-Reise-Laptop$1'))
    for (const file of beside) fs.copyFileSync(file.replace(/-Reise-Laptop(\.\w+)$/, '$1'), file)
    await Promise.all([one.say(SHOP, 'Zur selben Zeit in der Werkstatt'), two.say(LONG, 'Zur selben Zeit unterwegs')])
    await Promise.all([one.toPage(), two.toPage()])
    const same = await Promise.all([one.run(), two.run()])
    check('both get through', same.every(({ end }) => end === 'done'), same.map(({ headline }) => headline).join(' / '))
    for (const pc of both) await pc.sync()
    await one.sync()
    compare('and have the same then')
    for (const pc of both) noDoubles(pc)

    const before = new Set(filesIn(cloud)), old = two.threads()
    await one.say(TALK, 'Noch auf dem Weg durch die Wolken')
    await one.sync()
    const late = filesIn(cloud).filter(file => file.endsWith('.vcb') && !before.has(file)), aside = path.join(work, 'late')
    fs.mkdirSync(aside)
    for (const file of late) fs.renameSync(file, path.join(aside, path.basename(file)))
    const said = await two.sync()
    check('PC 2 says that the thread has not arrived yet', late.length > 0 && said.end === 'done' && words(said).some(text => text.includes(TALK) && text.includes('not fully arrived')), list(words(said)))
    good('and leaves it as it was', threadProblems(old, two.threads()))
    await two.shot('2-not-arrived-yet.png')
    for (const file of late) fs.renameSync(path.join(aside, path.basename(file)), file)
    const then = await two.sync()
    check('with the rest it comes', then.end === 'done' && two.threads()[ids[TALK]].said.some(({ text }) => text === 'Noch auf dem Weg durch die Wolken'), list(words(then)))
    compare('and nothing is missing')
    for (const file of beside) fs.rmSync(file)
  })

  await part('the cloud is away', async () => {
    await one.say(SHOP, 'Rotkehlchen im Winter')
    await one.toPage()
    const away = `${cloud} (weg)`
    fs.renameSync(cloud, away)
    let said
    try {
      said = await one.run()
      check('the page says that the cloud cannot be reached', said.end === 'failed' && (await one.status()).text.includes('nicht erreichbar'), JSON.stringify([said, await one.status()]))
      await one.shot('1-cloud-away.png')
      check('and makes no new cloud in its place', !fs.existsSync(cloud))
    } finally {
      if (fs.existsSync(cloud)) fs.renameSync(cloud, `${cloud} (falsch)`)
      fs.renameSync(away, cloud)
    }
    const buttons = await one.js(`[...document.querySelectorAll('[data-void-cloud-status] button')].map(b => b.textContent.trim())`)
    said = await one.run(buttons.includes(one.t('Continue')) ? 'Continue' : 'Try again')
    check('back again, it goes on', said.end === 'done', said.headline)
    await two.sync()
    compare('and nothing is missing')
  })

  await part('a thread at work, and one that is deleted', async () => {
    await one.show(BUSY)
    await one.write('Klopfe weiter [[wait:late]]')
    await until('the agent to be at work', () => one.js(`Boolean(document.querySelector('button[aria-label="Stop generation"], button[aria-label="Generierung stoppen"]'))`), 30_000).catch(() => info('no button to stop the agent was found'))
    await wait(2000)
    const said = await one.sync()
    check('a thread at work waits, and the page says so', said.end === 'done' && words(said).some(text => text.includes(BUSY) && text.includes('arbeitet noch')), list(words(said)))
    fs.writeFileSync(path.join(one.agent, 'go-late'), '')
    await one.answered('Klopfe weiter [[wait:late]]')

    await one.js(`location.hash = '#/'`)
    const row = `[...document.querySelectorAll('li[data-thread-item]')].find(e => e.textContent.includes(${JSON.stringify(GONE)}))`
    await one.js(`${row}?.scrollIntoView({ block: 'center' })`)
    await wait(500)
    const at = await one.js(`(r => ({ x: r.left + r.width / 3, y: r.top + r.height / 2, scale: devicePixelRatio }))(${row}.getBoundingClientRect())`)
    const pid = one.child.pid, window = mainWindow(windowsOf(pid))
    bringToFront(pid, window.handle)
    await wait(500)
    const known = windowsOf(pid).filter(w => w.visible).map(w => w.handle)
    rightClick(window.handle, at.x * at.scale, at.y * at.scale)
    const menu = pickFromMenu(pid, known, one.t('Delete…'))
    if (!check('the menu of a thread has "Löschen…"', menu.clicked === one.t('Delete…'), JSON.stringify(menu))) desktopShot(path.join(out, 'no-thread-menu.png'))
    await one.agree()
    await until('the thread to be deleted', () => !one.threads()[ids[GONE]], 20_000)

    const now = await one.sync()
    check('the thread that was at work follows', now.end === 'done' && !words(now).some(text => text.includes(BUSY)), list(words(now)))
    const there = await two.sync()
    check('it arrives on PC 2', there.end === 'done' && two.threads()[ids[BUSY]].said.at(-1).text === 'Done with: Klopfe weiter [[wait:late]]', list(words(there)))
    check('the deleted thread stays on PC 2', two.threads()[ids[GONE]]?.said.length === 4)
    await one.sync()
    check('and does not come back on PC 1', !one.threads()[ids[GONE]])
    compare('everything else is the same', Object.keys(two.threads()).filter(id => id !== ids[GONE]))
  })

  await part('disconnect and connect again', async () => {
    const before = two.threads()
    await two.toPage()
    await two.press('Disconnect')
    await two.agree()
    await two.see('the end of the connection', `document.querySelector('[data-void-cloud-status]')?.dataset.voidCloudStatus === 'not_connected'`)
    good('all threads stay on PC 2', threadProblems(before, two.threads()))
    await connectCloud(two, { password: PASSWORD, isNew: false })
    await nothingToFetch(two)
    const said = await two.run()
    check('it syncs again', said.end === 'done', said.headline)
    good('and nothing has changed', threadProblems(before, two.threads()))
    noDoubles(two)
  })

  await part('another password', async () => {
    const before = two.threads()
    await one.toPage()
    await one.shot('1-your-cloud.png')
    await one.press('Change password…')
    await one.fill('New password', CHANGED)
    await one.fill('Once more', CHANGED)
    await one.shot('1-change-password.png')
    await one.press('Change password', NEW_PASSWORD)
    await one.see('the password to be changed', `!${NEW_PASSWORD}`)
    const mine = await one.run()
    check('PC 1 goes on', mine.end === 'done', list(words(mine)))
    const said = await two.sync()
    check('PC 2 goes on without entering anything, and says what has happened', said.end === 'done' && words(said).some(text => text.includes('changed on another PC. This PC stays connected.')), list(words(said)))
    await two.shot('2-password-changed.png')
    const next = await two.run()
    check('and says it once', !words(next).some(text => text.includes('password')), list(words(next)))
    await two.press('Disconnect')
    await two.agree()
    await two.see('the end of the connection', `document.querySelector('[data-void-cloud-status]')?.dataset.voidCloudStatus === 'not_connected'`)
    await connectCloud(two, { password: PASSWORD, isNew: false })
    await two.see('the refusal', `Boolean(${SETUP}?.querySelector('input[type=password][aria-invalid=true]'))`)
    const refused = await two.js(`${SETUP}.innerText.replace(/\\s+/g, ' ')`)
    check('connected again, the old one is refused, with the reason', refused.includes('was changed before'), refused.slice(0, 600))
    await two.shot('2-old-password.png')
    await two.fill('Your Cloud Sync password', CHANGED)
    await two.press('Connect', SETUP)
    await nothingToFetch(two)
    good('nothing has changed', threadProblems(before, two.threads()))

    // Forgotten on a PC that has the key.
    await one.toPage()
    await one.press('Change')
    await one.pickCloud('OneDrive')
    await one.press('Next', SETUP)
    await one.press('Set a new password…', SETUP)
    await one.shot('1-set-a-new-password.png')
    await enterPassword(one, { password: PASSWORD, isNew: true })
    await one.see('the last step', `Boolean(${one.button('Done', SETUP)}) || Boolean(${SETUP}?.querySelector('[data-void-cloud-group]'))`, 120_000)
    await one.press((await one.js(`Boolean(${one.button('Done', SETUP)})`)) ? 'Done' : 'Later', SETUP)
    const again = [await one.run(), await two.sync()]
    check('a PC that has the key sets another one without the old one', again.every(({ end }) => end === 'done') && words(again[1]).some(text => text.includes('changed on another PC')), again.map(said => list(words(said))).join(' / '))
  })

  await part('a forgotten password', async () => {
    // PC 1 has not seen this yet when it wants to start anew.
    await two.say(SHOP, 'Rotkehlchen nur in den Wolken')
    await two.sync()
    const old = filesIn(cloud).filter(file => !file.endsWith('vault.json'))
    await one.toPage()
    await connectCloud(one, { button: 'Change', password: FORGOTTEN, isNew: false })
    await one.see('the refusal', `Boolean(${SETUP}?.querySelector('input[type=password][aria-invalid=true]'))`)
    await one.shot('1-forgotten.png')
    await one.press('Start anew…', SETUP)
    const only = title => `[...(${SETUP}?.querySelectorAll('[data-void-cloud-only]') ?? [])].some(e => e.textContent.includes(${JSON.stringify(title)}))`
    await one.see('what only the cloud has', only(SHOP), 120_000)
    const red = one.button('Start anew', SETUP)
    check('before a new start the page says what only the cloud has, and the red button waits', (await one.js(only(GONE))) && (await one.js(`${red}.disabled`)), await one.js(`${SETUP}.innerText.replace(/\\s+/g, ' ')`))
    await one.shot('1-start-anew.png')
    await one.press('Fetch them first', SETUP)
    await one.press('Fetch threads', SETUP, 120_000)
    await one.see('the look after it', `${only(GONE)} && !${only(SHOP)}`, 120_000)
    check('it is fetched first', one.threads()[ids[SHOP]].said.some(({ text }) => text === 'Rotkehlchen nur in den Wolken'))
    await one.shot('1-start-anew-fetched.png')
    await one.click('the tick', `${SETUP}?.querySelector('[role=checkbox]')`)
    await one.press('Start anew', SETUP)
    await enterPassword(one, { password: ANEW, isNew: true })
    await one.see('the last step', `Boolean(${one.button('Save threads', SETUP)})`, 120_000)
    const before = await saveFirst(one)
    // This time in the middle of it, with whatever is just on its way.
    await midway(one, 5)
    await one.powerOff()
    await one.open()
    await one.toPage()
    const said = await one.ended(before)
    check('PC 1 starts anew and saves everything, also when the power goes meanwhile', said.end === 'done', `${said.headline} ${said.seconds} s`)
    good('what the forgotten password kept is gone from the cloud', old.filter(file => fs.existsSync(file)).map(file => path.relative(cloud, file)), `${old.length} files`)
    good('still nothing readable in the cloud', readableIn(filesIn(cloud), [...SECRETS, ...PASSWORDS]).map(({ word, file }) => `${word} in ${path.relative(cloud, file)}`))
    await two.toPage()
    const refused = await two.run()
    const status = await two.status()
    check('PC 2 says that it has to connect once more', refused.end === 'failed' && status.text.includes(two.t('Connect again')) && status.text.includes('new password'), JSON.stringify(status))
    await two.shot('2-other-vault.png')
    await connectCloud(two, { button: 'Connect again', password: ANEW, isNew: false })
    await nothingToFetch(two)
    await two.say(SHOP, 'Rotkehlchen im Sommer')
    const again = await two.sync()
    const back = await one.sync()
    check('and then goes on', again.end === 'done' && back.end === 'done' && one.threads()[ids[SHOP]].said.some(({ text }) => text === 'Rotkehlchen im Sommer'), `${again.headline} / ${back.headline}`)
    compare('nothing is lost and nothing is new', Object.keys(two.threads()).filter(id => id !== ids[GONE]))
    for (const pc of both) noDoubles(pc)
  })

  await part('two folders in the cloud', async () => {
    const twin = path.join(cloud, 'Void Code (1)')
    fs.mkdirSync(twin)
    fs.copyFileSync(path.join(cloud, 'Void Code', 'vault.json'), path.join(twin, 'vault.json'))
    const said = await two.sync()
    const status = await two.status()
    const notice = await two.js(`document.querySelector('[data-void-cloud-twins]')?.innerText.replace(/\\s+/g, ' ') ?? ''`)
    check('the page says that there is a second folder, and what to do', said.end === 'done' && status.text.includes('two folders') && notice.includes('“Void Code (1)”') && notice.includes('create a new, empty folder'), JSON.stringify([status.text, notice.slice(0, 300)]))
    await two.shot('2-two-folders.png')
    await one.sync()
    await one.shot('1-two-folders.png')
    await fs.promises.rm(twin, { recursive: true })
    for (const pc of both) await pc.sync()
    check('without it that is gone', !(await one.js(`Boolean(document.querySelector('[data-void-cloud-twins]'))`)) && !(await two.js(`Boolean(document.querySelector('[data-void-cloud-twins]'))`)))
  })

  await part('a WebDAV server', async () => {
    const server = await startFakeWebdav()
    try {
      const way = pc => async () => {
        await pc.pickCloud(pc.t('Another server'))
        await pc.fill('Address', server.address)
        await pc.fill('User name', 'ada')
        await pc.fill('Password of the server', SERVER_PASSWORD)
      }
      const connect = async (pc, isNew) => {
        await pc.toPage()
        await pc.press('Change')
        await way(pc)()
        await pc.press('Next', SETUP)
        // The address is this computer, without https. Void Code asks first.
        await pc.agree()
        await enterPassword(pc, { password: PASSWORD, isNew })
      }
      await connect(one, true)
      await one.see('the last step', `Boolean(${one.button('Save threads', SETUP)})`, 120_000)
      const saved = await one.ended(await saveFirst(one))
      check('PC 1 saves to the server', saved.end === 'done', `${saved.headline} ${saved.seconds} s`)
      await connect(two, false)
      await nothingToFetch(two)
      await two.say(TALK, 'Der Kohlmeisenkasten hängt')
      const there = await two.sync()
      const back = await one.sync()
      check('and gets what PC 2 wrote', there.end === 'done' && back.end === 'done' && one.threads()[ids[TALK]].said.some(({ text }) => text === 'Der Kohlmeisenkasten hängt'), `${there.headline} ${there.seconds} s / ${back.headline} ${back.seconds} s`)
      compare('the same on both', Object.keys(two.threads()).filter(id => id !== ids[GONE]))
      for (const pc of both) noDoubles(pc)
      const kept = [...server.tree].filter(([, bytes]) => bytes !== null)
      check('the server holds the threads', kept.length > 60, `${kept.length} files`)
      good('and nothing readable', readableIn(kept.map(([name]) => name), [...SECRETS, ...PASSWORDS], { read: name => server.tree.get(name) }).map(({ word, file }) => `${word} in ${file}`))
      await one.shot('1-webdav.png')
    } finally {
      await server.close()
    }
  })

  await part('no password in any file or log', async () => {
    for (const pc of both) await pc.powerOff()
    const files = both.flatMap(pc => [...filesIn(pc.root), ...filesIn(pc.agent), pc.log])
    good('no password stands in any file of the two PCs', readableIn(files, PASSWORDS).map(({ word, file }) => `${PASSWORDS.indexOf(word) + 1}. password in ${path.relative(work, file)}`), `${files.length} files`)
    const logs = files.filter(file => /\.(log|ndjson|jsonl|txt)(\.\d+)?$/i.test(file) && both.some(pc => file.startsWith(path.join(pc.voidHome, 'void')) || file === pc.log))
    good('no title or text stands in the logs of the services', readableIn(logs.filter(file => !file.includes('scratch')), SECRETS.filter(word => !['user_message', 'statev2', 'Werkstatt', 'Grüße aus Köln', 'Alleinprojekt', 'Reise-Laptop'].includes(word))).map(({ word, file }) => `${word} in ${path.relative(work, file)}`), logs.map(file => path.basename(file)).join(', '))
  })
}

/** Longest time the window did not paint, and how long a click takes until the page answers, while a sync runs. */
async function watched(pc, run) {
  await pc.js(`(() => {
    const seen = window.voidGaps = { longest: 0, over100: 0, last: performance.now(), on: true }
    const tick = now => { const gap = now - seen.last; seen.last = now; if (gap > seen.longest) seen.longest = gap; if (gap > 100) seen.over100++; if (seen.on) requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  })()`)
  let over = false
  const clicks = []
  let memory = 0
  const inside = (async () => {
    while (!over) {
      // Goes on working meanwhile: opens a thread and writes into the field, over and over.
      const since = Date.now()
      await pc.js(`location.hash = '#/'`)
      await pc.see('the start screen', `location.hash.startsWith('#/draft/') && Boolean(document.querySelector('[data-testid="composer-editor"]'))`)
      await pc.click('the field for a message', `document.querySelector('[data-testid="composer-editor"]')`)
      await pc.app.cdp('Input.insertText', { text: 'x' })
      clicks.push(Date.now() - since)
      memory = Math.max(memory, serverMemory(pc))
      await wait(300)
    }
  })()
  try {
    const result = await run()
    over = true
    await inside
    const gaps = await pc.js(`(() => { window.voidGaps.on = false; return window.voidGaps })()`)
    clicks.sort((a, b) => a - b)
    return { ...result, longest: Math.round(gaps.longest), over100: gaps.over100, clicks: clicks.length, middle: clicks[Math.floor(clicks.length / 2)], slowest: clicks.at(-1), memory }
  } finally {
    over = true
  }
}
/** What the largest process of the app needs, in MB. */
const serverMemory = pc => Number(powershell(`$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, WorkingSetSize; $in = @(${pc.child.pid}); do { $n = $in.Count; $in = @($in + ($all | Where-Object { $in -contains $_.ParentProcessId } | ForEach-Object ProcessId) | Select-Object -Unique) } while ($in.Count -gt $n); [math]::Round((($all | Where-Object { $in -contains $_.ProcessId } | Measure-Object WorkingSetSize -Maximum).Maximum) / 1MB)`))
const told = ({ headline, seconds, bytes, longest, over100, clicks, middle, slowest, memory }) => `${headline} ${seconds} s, ${Math.round((bytes ?? 0) / 1e6)} MB; longest time without a new picture ${longest} ms (${over100} over 100 ms); ${clicks} times to the start screen and into the field, in the middle ${middle} ms, at most ${slowest} ms; largest process ${memory} MB`

async function large() {
  await prepareLarge()
  await part('300 threads', async () => {
    for (const pc of both) await pc.open()
    info(`at rest the largest process needs ${serverMemory(one)} MB`)
    await one.toPage()
    await one.turnOn()
    await connectCloud(one, { password: PASSWORD, isNew: true })
    let since = Date.now()
    await one.see('the last step', `Boolean(${one.button('Save threads', SETUP)})`, 300_000)
    info(`looking through the threads: ${seconds(since)} s`)
    const started = await saveFirst(one)
    const saved = await watched(one, () => one.ended(started, 900_000))
    check('300 threads with 30,000 messages are saved', saved.end === 'done', told(saved))
    check('the window can be used meanwhile', saved.clicks > 1 && saved.slowest < 5000 && saved.longest < 2000, told(saved))
    const files = filesIn(cloud)
    info(`the cloud: ${files.length} files, ${Math.round(files.reduce((sum, file) => sum + fs.statSync(file).size, 0) / 1e6)} MB`)
    await two.toPage()
    await two.turnOn()
    await connectCloud(two, { password: PASSWORD, isNew: false })
    since = Date.now()
    await two.see('the threads to choose from', `${SETUP}?.querySelectorAll('[data-void-cloud-group]').length === 1`, 300_000)
    info(`looking at the cloud: ${seconds(since)} s`)
    await pickFolder(two, 'Großer Bestand', 'Without a project')
    await two.shot('large-choice.png')
    const before = (await two.cloud()).report?.endedAt ?? 0
    await two.press('Fetch threads', SETUP)
    const fetched = await watched(two, () => two.ended(before, 1_800_000))
    check('300 threads are fetched', fetched.end === 'done', told(fetched))
    check('the window can be used meanwhile, too', fetched.clicks > 1 && fetched.slowest < 5000 && fetched.longest < 2000, told(fetched))
    compare('they are the same on both PCs', Object.keys(one.threads()))
    noDoubles(two)
    await two.toPage()
    await two.shot('large-fetched.png')
    const idle = await two.run()
    info(`PC 2 saves its own thread, with 300 there already: ${idle.headline} ${idle.seconds} s`)
    const nothing = await two.run()
    check('a sync without news is short', nothing.seconds < 30, `${nothing.headline} ${nothing.seconds} s`)
  })
}

try {
  if (LARGE) await large()
  else await usual()
} catch (error) {
  check('the test ran to its end', false, String(error?.stack ?? error))
} finally {
  for (const pc of both) {
    await pc.powerOff().catch(error => info(error.message))
    // What a failure needs. Nothing in there is anybody's.
    for (const [what, from] of [['host.log', path.join(pc.voidHome, 'void', 'host.log')], ['logs', path.join(pc.userdata, 'logs')]]) {
      try {
        if (fs.existsSync(from)) fs.cpSync(from, path.join(out, pc.key, what), { recursive: true })
      } catch (error) {
        info(`${what} of ${pc.name}: ${error.message}`)
      }
    }
  }
  await finish()
  // A part that was cut short may still wait for something.
  setTimeout(() => process.exit(), 1000).unref()
}
