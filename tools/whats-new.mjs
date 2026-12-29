// "New in Void Code" in the release run.
//
//   node tools/whats-new.mjs stamp <whats-new.json> <version> <upstream tag>
//     moves the texts under "next" to a "released" entry of this version (again for the same version: nothing new)
//     and writes "current" and "upstream". The build job stamps the copy that goes into the app; the publish job
//     stamps the one in the repo and commits it.
//
//   node tools/whats-new.mjs settle <whats-new.json> <version> <stamped whats-new.json>
//     when void moved on during the run: puts this release's entry from the stamped file into the repo's current file;
//     texts added under "next" meanwhile stay there.
//
//   node tools/whats-new.mjs notes <whats-new.json> <version> <upstream tag> <previous upstream tag> <t3 notes.md>
//                                  [<fixes taken over> <fixes in the last release>]
//     prints the release notes, in T3 Code's own shape so its update window reads them too: a stats line, bullets,
//     "### Plus N more …", then the full changelog under <details>. Void Code's points come first. When this
//     release moves to another T3 Code version, T3 Code's notes follow word for word; otherwise the first
//     line names the T3 Code it is based on.
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const UPSTREAM = 'pingdotgg/t3code'
// GitHub's limit for a release text is 125,000 characters; a little room stays free.
export const MAX_BODY = 124000
const DISCLAIMER = 'Unofficial, independent project. Not affiliated with, endorsed by, or maintained by T3 Tools, Inc. The installer is not signed.'

export function stamp(data, version, upstream) {
  const released = Array.isArray(data.released) ? [...data.released] : []
  const next = Array.isArray(data.next) ? data.next : []
  const index = released.findIndex(entry => entry?.version === version)
  if (index >= 0) released[index] = { ...released[index], upstream, items: [...(released[index].items ?? []), ...next] }
  else released.unshift({ version, upstream, items: next })
  return { ...data, next: [], released, current: version, upstream }
}

/**
 * When void moved on during the release run: the repo's current file (`theirs`) gets this release's entry from the
 * stamped file of the run (`ours`). Texts under "next" that this release shipped leave "next"; texts added meanwhile
 * stay there for the next release. A text counts as shipped by its English title.
 */
export function settle(theirs, ours, version) {
  const entry = (ours.released ?? []).find(e => e?.version === version)
  if (!entry) throw new Error(`${version} is not stamped in the run's whats-new.json`)
  const key = item => item?.title?.en ?? JSON.stringify(item)
  const shipped = new Set((entry.items ?? []).map(key))
  const next = (Array.isArray(theirs.next) ? theirs.next : []).filter(item => !shipped.has(key(item)))
  const released = (Array.isArray(theirs.released) ? theirs.released : []).filter(e => e?.version !== version)
  return { ...theirs, next, released: [entry, ...released], current: ours.current ?? version, upstream: ours.upstream ?? entry.upstream }
}

/** T3 Code's notes split into stats ("401 changes from 52 contributors"), highlight bullets, footer and changelog. */
export function splitT3Notes(body) {
  const text = String(body ?? '').replace(/\r\n/g, '\n')
  const cut = text.search(/<details>/i)
  const head = cut >= 0 ? text.slice(0, cut) : text
  const details = cut >= 0 ? text.slice(cut) : ''
  let stats = null
  let footer = null
  const bullets = []
  for (const line of head.split('\n')) {
    const plain = line.trim().replace(/\*\*([^*]+)\*\*/g, '$1')
    if (stats === null && /^v\S+ · /.test(plain)) stats = plain.slice(plain.indexOf(' · ') + 3)
    else if (/^### Plus \d+ more /.test(plain)) footer = line.trim()
    else if (/^[-*] /.test(line.trim())) bullets.push(line.trim())
  }
  const changelog = details
    .replace(/^<details>\s*/i, '')
    .replace(/^<summary>[^<]*<\/summary>\s*/i, '')
    .replace(/\s*<\/details>\s*$/i, '')
    .trim()
  return { stats, bullets, footer, changelog }
}

const itemLine = item => {
  const title = String(item?.title?.en ?? '').trim().replace(/\.$/, '')
  const text = String(item?.text?.en ?? '').trim()
  return text ? `- **${title}.** ${text}` : `- **${title}.**`
}

export function notes({ data, version, upstream, previousUpstream, t3Body, backports = 0, previousBackports = 0 }) {
  const entry = (data.released ?? []).find(e => e?.version === version)
  const ours = (entry?.items ?? []).filter(item => item?.title?.en)
  const moved = Boolean(previousUpstream) && previousUpstream !== upstream
  const t3 = moved ? splitT3Notes(t3Body) : null
  const link = `[T3 Code ${upstream}](https://github.com/${UPSTREAM}/releases/tag/${upstream})`
  const count = n => `${n} ${n === 1 ? 'change' : 'changes'} in Void Code`

  const stats = ours.length ? [count(ours.length)] : []
  if (moved) stats.push(t3?.stats ? `T3 Code ${upstream}: ${t3.stats}` : `now on T3 Code ${upstream}`)
  else stats.push(`based on T3 Code ${upstream}`)
  // All of them, not the new ones: a release that did not count yet would make the difference wrong.
  if (backports > previousBackports) stats.push(`${backports} ${backports === 1 ? 'fix' : 'fixes'} taken over from newer T3 Code so far`)
  const render = (bullets, changelog) => {
    const out = [`**v${version}** · ${stats.join(' · ')}`, '']
    if (ours.length) out.push('### Void Code', '', ...ours.map(itemLine), '')
    if (moved && t3) {
      if (bullets.length) out.push(`### T3 Code ${upstream}`, '', ...bullets, '')
      if (t3.footer) out.push(t3.footer, '')
      out.push('<details>', '<summary>Full changelog</summary>', '', changelog || `See ${link}.`, '', '</details>', '')
    } else if (!ours.length) {
      out.push('- **Maintenance.** Void Code rebuilt on the same T3 Code version.', '')
    }
    out.push(`Void Code ${version}, based on ${link}.`, '', DISCLAIMER)
    return `${out.join('\n')}\n`
  }

  const text = render(t3?.bullets ?? [], t3?.changelog)
  if (text.length <= MAX_BODY) return text
  // GitHub refuses a release text over 125,000 characters, and T3 Code's own notes alone can come close (v0.1.14:
  // 124,999, every change as a bullet). Then the changelog, and if that is not enough the bullets, end early at a
  // whole line and point to T3 Code's full notes. Void Code's own points always stay.
  const cutNote = `… Cut here to fit on GitHub; T3 Code's full notes are in ${link}.`
  const fit = (lines, room) => {
    const kept = []
    let size = 0
    for (const line of lines) {
      if (size + line.length + 1 > room) break
      kept.push(line)
      size += line.length + 1
    }
    return kept
  }
  const changelog = t3.changelog.split('\n').filter(Boolean)
  const withoutChangelog = render(t3.bullets, cutNote)
  if (withoutChangelog.length <= MAX_BODY) {
    const kept = fit(changelog, MAX_BODY - withoutChangelog.length - 2)
    return render(t3.bullets, kept.length ? `${kept.join('\n')}\n\n${cutNote}` : cutNote)
  }
  const bare = render(['', cutNote], `See ${link}.`)
  return render([...fit(t3.bullets, MAX_BODY - bare.length), '', cutNote], `See ${link}.`)
}

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [command, file, version, upstream, previousUpstream, t3File, ...counts] = process.argv.slice(2)
  if (command === 'stamp' && file && version && upstream) {
    fs.writeFileSync(file, `${JSON.stringify(stamp(read(file), version, upstream), null, 2)}\n`)
  } else if (command === 'settle' && file && version && upstream) {
    // settle <whats-new.json from the repo> <version> <the run's stamped whats-new.json>
    fs.writeFileSync(file, `${JSON.stringify(settle(read(file), read(upstream), version), null, 2)}\n`)
  } else if (command === 'notes' && file && version && upstream) {
    const t3Body = t3File && fs.existsSync(t3File) ? fs.readFileSync(t3File, 'utf8') : ''
    process.stdout.write(notes({ data: read(file), version, upstream, previousUpstream, t3Body, backports: Number(counts[0]) || 0, previousBackports: Number(counts[1]) || 0 }))
  } else {
    console.error('usage: whats-new.mjs stamp <file> <version> <tag> | settle <file> <version> <stamped file> | notes <file> <version> <tag> <previous tag> <t3 notes> [<fixes> <fixes before>]')
    process.exit(2)
  }
}
