// Which words of T3 Code's texts Void Code renames, used by rename-texts.mjs (and its test).
// "T3 Code" becomes the brand name everywhere. Beyond that only a fixed list of phrases (a thread, the server,
// the data folder, …) changes, in English and in the German translation with its hyphenated forms
// ("T3-Thread", "T3-Home-Ordner"). Anything else that says T3 stays: T3 Connect, T3 Chat (a real subscription),
// t3.codes, the `t3` command, ~/.t3 and the licence notices.

const T3_CODE = /T3([  -])Code/g

// Agent feedback goes to T3's own servers (ingest.t3.codes), so that text stays honest about who reads it.
export const UPSTREAM_TEAM = { en: 'T3 Code team (upstream)', de: 'T3-Code-Team (upstream)' }

/** [pattern, replacement] in order; `n` is the brand name ("Void Code"), `h` its hyphenated form ("Void-Code"). */
export const phraseRules = (n, h = n.replace(/ /g, '-')) => [
  // Our data folder's variable and our command, where the desktop app says who else uses the folder (every language).
  [/\bT3CODE_HOME\b/g, 'VOIDCODE_HOME'],
  [/`t3 (serve|service uninstall)(?=\\?`)/g, '`void $1'],
  // English
  [/\bT3 home folder\b/g, `${n} data folder`],
  [/\bT3 home\b/g, `${n} data folder`],
  [/\bT3 [Ss]erver\b/g, `${n} server`],
  [/\bT3 process\b/g, `${n} process`],
  [/\bT3 system footprint\b/g, `${n} system footprint`],
  [/\bknown T3 operations\b/g, `known ${n} operations`],
  [/\bUse T3 desktop\b/g, `Use the ${n} desktop app`],
  [/\bT3 tool\b/g, `${n} tool`],
  [/\bT3 (threads?)\b/g, '$1'],
  [/\bT3 team\b/g, UPSTREAM_TEAM.en],
  [/\bT3 requests zero data retention\b/g, `${n} requests zero data retention`],
  [/\bT3 could not ask for approval here\b/g, `${n} could not ask for approval here`],
  // German: T3 Code's translators write the compounds with a hyphen. "Datenordner" is masculine, "Home" was neuter.
  [/\bT3-Home-Ordner\b/g, `${h}-Datenordner`],
  [/\bDieses T3-Home\b(?!-)/g, `Dieser ${h}-Datenordner`],
  [/\bdieses T3-Home\b(?!-)/g, `diesen ${h}-Datenordner`],
  [/\bdes T3-Home\b(?!-)/g, `des ${h}-Datenordners`],
  [/\bT3-Home\b(?!-)/g, `${h}-Datenordner`],
  [/\bT3-Server/g, `${h}-Server`],
  [/\bT3-Prozess/g, `${h}-Prozess`],
  [/\bSystembedarf von T3\b/g, `Systembedarf von ${n}`],
  [/\bT3-Vorgänge/g, `${h}-Vorgänge`],
  [/\bT3 Desktop für\b/g, `${h}-Desktop-App für`],
  [/\bT3-Tool/g, `${h}-Tool`],
  [/\bT3-(Threads?)\b/g, '$1'],
  [/\bT3-Team\b/g, UPSTREAM_TEAM.de],
  [/\bT3 fordert keine Datenspeicherung\b/g, `${n} fordert keine Datenspeicherung`],
]

/** The text with "T3 Code" and (unless phrases is false) the listed phrases renamed; `used` collects the rules that applied. */
export function renameText(text, name, used = new Set(), { phrases = true } = {}) {
  let s = text.replace(T3_CODE, (_, sep) => name.replace(' ', sep))
  if (!phrases) return s
  for (const [pattern, to] of phraseRules(name)) {
    const next = s.replace(pattern, to)
    if (next !== s) used.add(pattern.source)
    s = next
  }
  return s
}

/** One line of the renderer's source. Comments stay. A translator's context (context: "…") describes a text and is
 *  never shown, so there only "T3 Code" changes; the text itself, even on the same line, gets every rule. */
export function renameSourceLine(line, name, used = new Set()) {
  if (/^\s*(\/\/|\*|\/\*)/.test(line)) return line
  return line
    .split(/(\bcontext:\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`))/)
    .map((part, i) => renameText(part, name, used, { phrases: i % 2 === 0 }))
    .join('')
}

/** A T3 word that should be gone after renaming ("T3 Code" outside the upstream team, "T3 thread", "T3-Server", …). */
export function leftoverT3(text) {
  const rest = text.replaceAll(UPSTREAM_TEAM.en, '').replaceAll(UPSTREAM_TEAM.de, '')
  return /T3[  -]Code|\bT3[ -](?:[Tt]hreads?|[Hh]ome|[Ss]erver|[Tt]eam|[Pp]rocess|[Pp]rozess|[Tt]ool)\b/.test(rest)
}
