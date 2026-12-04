// "New in Void Code" in the release run.
//
//   node tools/whats-new.mjs stamp <whats-new.json> <version> <upstream tag>
//     moves the texts under "next" to a "released" entry of this version (again for the same version: nothing new)
//     and writes "current" and "upstream". The build job stamps the copy that goes into the app; the publish job
//     stamps the one in the repo and commits it.
//
//   node tools/whats-new.mjs notes <whats-new.json> <version> <upstream tag> <previous upstream tag> <t3 notes.md>
//     prints the release notes, in T3 Code's own shape so its update window reads them too: a stats line, bullets,
//     "### Plus N more …", then the full changelog under <details>. Void Code's points come first. When this
//     release moves to another T3 Code version, T3 Code's notes follow word for word; otherwise a line says it is
//     the same T3 Code as before.
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const UPSTREAM = 'pingdotgg/t3code'
const DISCLAIMER = 'Unofficial fork. Not affiliated with, endorsed by, or maintained by T3 Tools, Inc. The installer is not signed.'

export function stamp(data, version, upstream) {
  const released = Array.isArray(data.released) ? [...data.released] : []
  const next = Array.isArray(data.next) ? data.next : []
  const index = released.findIndex(entry => entry?.version === version)
  if (index >= 0) released[index] = { ...released[index], upstream, items: [...(released[index].items ?? []), ...next] }
  else released.unshift({ version, upstream, items: next })
  return { ...data, next: [], released, current: version, upstream }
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

export function notes({ data, version, upstream, previousUpstream, t3Body }) {
  const entry = (data.released ?? []).find(e => e?.version === version)
  const ours = (entry?.items ?? []).filter(item => item?.title?.en)
  const moved = Boolean(previousUpstream) && previousUpstream !== upstream
  const t3 = moved ? splitT3Notes(t3Body) : null
  const link = `[T3 Code ${upstream}](https://github.com/${UPSTREAM}/releases/tag/${upstream})`
  const count = n => `${n} ${n === 1 ? 'change' : 'changes'} in Void Code`

  const stats = ours.length ? [count(ours.length)] : []
  if (moved) stats.push(t3?.stats ? `T3 Code ${upstream}: ${t3.stats}` : `now on T3 Code ${upstream}`)
  else stats.push(`same T3 Code ${upstream}`)
  const out = [`**v${version}** · ${stats.join(' · ')}`, '']

  if (ours.length) out.push('### Void Code', '', ...ours.map(itemLine), '')
  if (moved && t3) {
    if (t3.bullets.length) out.push(`### T3 Code ${upstream}`, '', ...t3.bullets, '')
    if (t3.footer) out.push(t3.footer, '')
    out.push('<details>', '<summary>Full changelog</summary>', '', t3.changelog || `See ${link}.`, '', '</details>', '')
  } else if (!ours.length) {
    out.push('- **Maintenance.** Void Code rebuilt on the same T3 Code version.', '')
  }
  out.push(`Void Code ${version}, based on ${link}.`, '', DISCLAIMER)
  return `${out.join('\n')}\n`
}

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [command, file, version, upstream, previousUpstream, t3File] = process.argv.slice(2)
  if (command === 'stamp' && file && version && upstream) {
    fs.writeFileSync(file, `${JSON.stringify(stamp(read(file), version, upstream), null, 2)}\n`)
  } else if (command === 'notes' && file && version && upstream) {
    const t3Body = t3File && fs.existsSync(t3File) ? fs.readFileSync(t3File, 'utf8') : ''
    process.stdout.write(notes({ data: read(file), version, upstream, previousUpstream, t3Body }))
  } else {
    console.error('usage: whats-new.mjs stamp <file> <version> <tag> | notes <file> <version> <tag> <previous tag> <t3 notes>')
    process.exit(2)
  }
}
