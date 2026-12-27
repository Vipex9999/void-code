// Which words of T3 Code's texts Void Code renames, used by rename-texts.mjs (and its test).
// "T3 Code" becomes the brand name everywhere. Beyond that only a fixed list of phrases (a thread, the server,
// the data folder, …) changes, in English and in the German translation with its hyphenated forms
// ("T3-Thread", "T3-Home-Ordner"). The command `t3` is `void` here, T3CODE_HOME is VOIDCODE_HOME. Anything else that
// says T3 stays: T3 Connect, T3 Chat (a real subscription), t3.codes, t3.json and the licence notices.

const T3_CODE = /T3([  -])Code/g

// Agent feedback goes to T3's own servers (ingest.t3.codes), so that text stays honest about who reads it.
export const UPSTREAM_TEAM = { en: 'T3 Code team (upstream)', de: 'T3-Code-Team (upstream)' }

// The data folder's variable in an English sentence ("a separate T3CODE_HOME"). In code it stays: void/identity-source.mjs
// renames who reads it, and some places clear T3 Code's on purpose.
const HOME_VARIABLE = /(?<=\b(?:separate|equivalent to|point|set) )T3CODE_HOME\b/g

/** [pattern, replacement] in order; `n` is the brand name ("Void Code"), `h` its hyphenated form ("Void-Code"). */
export const phraseRules = (n, h = n.replace(/ /g, '-')) => [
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
  // Every language: names nobody translates.
  [HOME_VARIABLE, 'VOIDCODE_HOME'],
  // What other apps list our server under. The original T3 Code may already be there as "t3" or "t3code".
  [/(--transport http) t3(?= )/g, '$1 voidcode'],
  [/\bhermes mcp login t3code\b/g, 'hermes mcp login voidcode'],
  [/\bt3code\b(?=.*\bmcp_servers\b)|(?<=\bmcp_servers\b.*)\bt3code\b/g, 'voidcode'],
]

// The command as a word of its own, not part of t3.json, t3@1.2.3, ~/.t3, t3-code or npx's package. Only German writes
// "t3-Befehl".
const COMMAND = /(?<![\w@./:~-]|\bnpx |-g )t3(?![\w@/:]|\.\w|-(?!Befehl))/g
// A computer that is set up with T3 Connect may run either app, so these name both commands.
const EITHER_COMMAND = /(?<!\/ )(\\*`)t3 (connect link|connect status|auth pairing create)\1/g
const EITHER_PAIR = /(?<!\/ )(?<![\w@./:`-])t3 pair(?!\w)/g

/**
 * Whether a text's `t3` is our command, judged by its English for every language. Not ours: the search words "t3 connect",
 * "t3 chat" and "t3 team", and texts about a server that runs T3 Code's own package (installing or restarting it).
 */
export const namesOurCommand = english =>
  !/(?<!`)\bt3 (?:connect|chat|team)\b/.test(english) && !/\brestart t3 with\b|\bStop t3 on\b|\bSkip the install\b/.test(english)

export const renameCommand = text => text
  .replace(EITHER_COMMAND, '$1void $2$1 / $1t3 $2$1')
  .replace(EITHER_PAIR, 'void pair / t3 pair')
  // The second half of such a pair stays; everything else is ours.
  .replace(COMMAND, (word, at, all) => /(?:void [\w ]+)\\*`? \/ \\*`?$/.test(all.slice(0, at)) ? word : 'void')

// A text handed to gt()/msg(): msg("…") and, since T3 Code 0.1.14, also the tagged form msg`… ${{ host }} …`, with or
// without a translator's context before it.
const TRANSLATED = /\b(?:msg|gt|m)(?:\(\s*\{\s*context:\s*"(?:[^"\\]|\\.)*"\s*,?\s*\}\s*\))?(?:\(\s*(?:"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*')|`(?:[^`\\]|\\.)*`)/g
export const mapTranslated = (source, fn) => source.replace(TRANSLATED, fn)

/** `t3` in the texts of a source file: inside gt()/msg(), and as <code>t3 …</code> in translated markup. */
export const renameCommandsInSource = source => {
  const texts = mapTranslated(source, text => namesOurCommand(text) ? renameCommand(text) : text)
  // The one page that installs T3 Code's package on another computer keeps its command.
  return /\bSkip the install\b/.test(source) ? texts : texts.replace(/(<code\b[^>]*>)t3(?=<| [a-z])/g, '$1void')
}

/** A catalog's text in any language. `english` is T3 Code's English for it, which decides what `t3` means there. */
export function renameTranslation(text, english, name, used = new Set()) {
  const s = renameText(text, name, used).replace(/\bT3CODE_HOME\b/g, 'VOIDCODE_HOME')
  return namesOurCommand(english) ? renameCommand(s) : s
}

// Languages other than English and German say "T3" where the phrases above name a thread, a server or a tool.
const REST_OF_T3 = /(?<![\w.])T3(?!\w|\.\w|[  -]?(?:Connect|Chat|Code|Tools)\b)/g
export const renameRestOfT3 = (text, english, name) =>
  text.replace(REST_OF_T3, english.includes('(upstream)') ? 'T3 Code' : name)

// The server's, the desktop app's and the packages' own texts, where nothing marks a text: notices, errors, the CLI's
// help and what agents are told. Beside the phrases, "T3" as the app's name ("T3 wakes you", "T3's headless browser")
// is Void Code; T3 Connect, T3 Chat, an account there and headers such as T3-Mode-Limit keep theirs.
const T3_AS_APP = /(?<![\w.$@/-]|\bNamespace )T3(?![\w:$({-]|\.\w| ?[:=]| (?:Connect|Chat|Code|Tools|account|accounts|relay|team|preview)\b)/g
export const renameOwnText = (line, name, used = new Set()) =>
  renameText(line, name, used)
    // The sign-in page writes the app's name in two parts.
    .replace(/<strong>T3<\/strong> Code\b/g, `<strong>${name.split(' ')[0]}</strong> Code`)
    .replace(T3_AS_APP, name)
    .replace(/~\/\.t3(?=[ )])/g, '~/.void')
    // Not the second half of "`void connect link` / `t3 connect link`".
    .replace(/(?<!\/ \\?)(\\?`)t3(?=[ `\\])/g, '$1void')
    .replace(/"t3 (?=[a-z.-])/g, '"void ')

/** The command in a sentence without backticks ("Could not install t3"), for files whose texts are about the command. */
export const renameCommandInProse = line =>
  line.replace(/(?<=[A-Za-z,;:(] )(?<!(?:npx|-g|const|let|of|=>) )t3(?= (?!releases?\b|v)[a-zA-Z]|[.,;"`] ?|\.$)/g, 'void')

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
  return /T3[  -]Code|\bT3[ -](?:[Tt]hreads?|[Hh]ome|[Ss]erver|[Tt]eam|[Pp]rocess|[Pp]rozess|[Tt]ool)\b|\bT3CODE_/.test(rest)
}

/** A `t3 …` command that should read `void …` after renaming (a plain text or the JSON of a catalog entry). */
export const leftoverCommand = (text, english = text) => namesOurCommand(english) && renameCommand(text) !== text

// ---- Ways through the settings. T3 Code's hints name its own pages ("Settings → Labs"); here a page is a tab in one of
// seven areas (VOID_AREAS in void/web/…/settings/void/voidSettingsPlaces.ts), in English and in German. The other
// languages keep theirs: the menu has no words of its own in them.

/** T3 Code's name for a page, in either language → the area and the tab. Its older names are in some hints still. */
const WAYS = {
  Settings: {
    'Labs': ['System', 'Experiments'],
    'Environments': ['Connections', 'Other computers'],
    'Connections': ['Connections', 'Other computers'],
    'Sharing & access': ['Connections', 'Sharing & access'],
    'Source control & issues': ['Projects & Git', 'Git & issues'],
    'Source control': ['Projects & Git', 'Git & issues'],
    'Worktrees': ['Projects & Git', 'Folders & worktrees'],
    'Storage': ['Projects & Git', 'Folders & worktrees'],
    'Providers': ['Agents', 'Providers'],
    'Integrations > Devices': ['Agents', 'Test devices'],
    'Voice': ['General', 'Voice'],
    'SnapShots': ['General', 'SnapShots'],
    'About': ['System', 'About Void Code'],
  },
  Einstellungen: {
    'Labs': ['System', 'Experimente'],
    'Umgebungen': ['Verbindungen', 'Andere Rechner'],
    'Verbindungen': ['Verbindungen', 'Andere Rechner'],
    'Freigabe & Zugriff': ['Verbindungen', 'Freigabe & Zugriff'],
    'Versionskontrolle & Issues': ['Projekte & Git', 'Git & Issues'],
    'Versionskontrolle': ['Projekte & Git', 'Git & Issues'],
    'Worktrees': ['Projekte & Git', 'Ordner & Worktrees'],
    'Anbieter': ['Agenten', 'Anbieter'],
    'Spracheingabe': ['Allgemein', 'Diktieren & Vorlesen'],
    'SnapShots': ['Allgemein', 'SnapShots'],
    'Info': ['System', 'Über Void Code'],
  },
}
const AREAS = ['General', 'Appearance', 'Chat', 'Agents', 'Projects & Git', 'Connections', 'System',
  'Allgemein', 'Aussehen', 'Agenten', 'Projekte & Git', 'Verbindungen']
const literal = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Longer names first ("Source control & issues" before "Source control").
const oneOf = names => [...names].sort((a, b) => b.length - a.length).map(literal).join('|')
const ARROW = String.raw`\s+(?:→|->|>)\s+`

// Another computer may run the original T3 Code: a hint about its settings names a page that is called the same in both,
// or both names. Every hint tells it by its own words: whole source files go through here too, not only single texts.
const LINKED = String.raw`(?<!'s )` // "in {computer}'s Settings → …"; in German "… → … von {computer}"
const THERE = [
  String.raw`\s+→\s+Authorized`, String.raw`\s+→\s+Autorisierte`, // "Create a link on {computer}: … → Authorized clients"
  String.raw` or run\b`, String.raw` oder führe\b`, // "On {computer}, check … or run `void connect status`"
  String.raw` and (?:approve|turn T3 Connect on)\b`, String.raw` und (?:genehmige|aktiviere T3 Connect)\b`,
  String.raw` or with\b`, String.raw` oder mit\b`, // "Create a pairing code on {computer}, in its … or with …"
  ', where it can be revoked', // "It shows up there under Authorized clients in …"
].join('|')

const LABS = {
  Settings: [/((?:'s|\bolder\b[^."]*? in its) Settings (?:→|>) Labs)(?! or\b)/g, '$1 or Experiments'],
  Einstellungen: [/(Einstellungen (?:→|>) Labs)(?= von\b)/g, '$1 oder Experimente'],
}
/** Hints that name a page without the word "Settings" before it. */
const SENTENCES = [
  [/\bin its Labs settings\b/g, 'in its settings under Labs or Experiments'],
  [/\bin den Labs-Einstellungen\b/g, 'in den Einstellungen unter Labs oder Experimente'],
  [/\b(boring sidebar|Turn it on) in Labs\b/g, '$1 under System → Experiments'],
  [/(Seitenleiste|Schalte es) unter Labs\b/g, '$1 unter System → Experimente'],
  [/\bOpen Labs\b/g, 'Open Experiments'],
  [/\bLabs öffnen\b/g, 'Experimente öffnen'],
  [/\bSwitch it on again in Environments\b/g, 'Switch it on again in Settings → Connections → Other computers'],
  [/\bSchalte ihn unter Umgebungen wieder ein\b/g, 'Schalte ihn unter Einstellungen → Verbindungen → Andere Rechner wieder ein'],
  [/\bAdd them under Environments first\b/g, 'Add them under Connections → Other computers first'],
  [/\bzuerst unter „Umgebungen“ hinzu/g, 'zuerst unter Verbindungen → Andere Rechner hinzu'],
  [/\bon the sidebar thread card in Appearance\b/g, 'on the sidebar thread card under Appearance → Sidebar'],
  [/\bin „Darstellung“ auf der Thread-Karte\b/g, 'unter Aussehen → Seitenleiste auf der Thread-Karte'],
  [/\badded in Devices\b/g, 'added under Agents → Test devices'],
  [/\bhinzugefügt unter Geräte\b/g, 'hinzugefügt unter Agenten → Testgeräte'],
  [/\bOpen Source Control settings\b/g, 'Open Settings → Projects & Git → Git & issues'],
  [/\bÖffne die Einstellungen zur Versionskontrolle\b/g, 'Öffne Einstellungen → Projekte & Git → Git & Issues'],
  [/\bin den Spracheingabe-Einstellungen\b/g, 'unter Einstellungen → Allgemein → Diktieren & Vorlesen'],
  [/\bin About(?= → Update track)/g, 'in System → About Void Code'],
  [/\bunter Info(?= → Update-Kanal)/g, 'unter System → Über Void Code'],
].map(([pattern, to]) => [new RegExp(pattern.source.replace(/ /g, String.raw`\s+`).replace(/^\\bÖ/, String.raw`(?<!\p{L})Ö`), 'gu'), to])

const GENERIC = Object.entries(WAYS).map(([settings, pages]) => {
  const tabs = oneOf(Object.values(pages).map(([, tab]) => tab))
  // Not the start of a way as it is now ("Settings → General → Voice"). Connections, T3 Code's old name for its page of
  // other computers, is an area here: whatever follows it.
  const now = String.raw`${ARROW}(?:${tabs})(?!\w)|(?<=Connections|Verbindungen)${ARROW}`
  return [
    new RegExp(String.raw`${LINKED}\b(${settings})(${ARROW})(${oneOf(Object.keys(pages))})(?!\w|${now}|${THERE}| (?:or Experiments|oder Experimente|von)\b)`, 'gu'),
    (_, word, arrow, page) => [word, ...pages[page]].join(arrow),
  ]
})

// A hint can also link a page by its name alone ("added in <Link …>Devices</Link>"). In a catalog that link is a node of
// its own, which says neither where it leads nor that it is a page: only the names T3 Code links that way are here.
const LINKED_PAGES = { Devices: 'Test devices', Geräte: 'Testgeräte' }
const LINK_IN_SOURCE = /(<Link to="\/settings\/devices"[^>]*>\s*)Devices(?=\s*<\/Link>)/g
/** One node of a catalog entry; a link to a page of the settings gets the name of its tab. */
export const renameLinkedPage = node =>
  node.t === 'Link' && typeof node.c === 'string' && Object.hasOwn(LINKED_PAGES, node.c) ? { ...node, c: LINKED_PAGES[node.c] } : node

/** The text, or a whole source file, with today's ways through the settings. */
export const renameWays = text =>
  [...Object.values(LABS), ...SENTENCES, ...GENERIC].reduce((s, [pattern, to]) => s.replace(pattern, to), text)

const isComment = (source, at) => /^\s*(?:\/\/|\*|\/\*)/.test(source.slice(source.lastIndexOf('\n', at) + 1, at))
/** The same for a source file, whose comments stay. */
export const renameWaysInSource = source =>
  [...Object.values(LABS), ...SENTENCES, ...GENERIC].reduce((s, [pattern, to]) =>
    s.replace(pattern, (...args) => {
      const [at, all] = args.slice(-2)
      if (isComment(all, at)) return args[0]
      return typeof to === 'function' ? to(...args) : to.replace('$1', () => args[1])
    }), source).replace(LINK_IN_SOURCE, '$1Test devices')

// A way that starts with none of the seven areas and is not one of the known ones about another computer or program.
const ANY_WAY = new RegExp(String.raw`(?<!'s )(?<!\b(?:System|Windows|Xcode)[ -])\b(?:Settings|Einstellungen)${ARROW}(?!(?:${oneOf(AREAS)})(?:${ARROW}|(?!\w))|MCP\b|(?:Labs|Verbindungen) (?:or|oder|von)\b|(?:Sharing & access|Freigabe & Zugriff)(?:${THERE}))\p{Lu}.{0,40}`, 'u')
/** What a text still says of a page as T3 Code calls it, or null. */
export const leftoverWay = text =>
  ANY_WAY.exec(text)?.[0] ?? /\b(?:in|under|unter|from|of) Labs\b(?! or| oder)/.exec(text)?.[0] ?? (renameWays(text) === text ? null : text)

// ---- German: T3 Code's translators call the reader "du", but some newer texts say "Sie". One app has one voice.
const DU = [
  [/^Lesen Sie (fertige Antworten .*) vor\./, 'Lass dir $1 vorlesen.'],
  [/\bWenn Sie den Schlüssel aktualisieren\b/g, 'Wenn du den Schlüssel aktualisierst'],
  [/\bAntworten, die Sie abspielen\b/g, 'Antworten, die du abspielst'],
  [/\bVerbinden Sie sich mit\b/g, 'Verbinde dich mit'],
  [/\bPrüfen Sie die\b/g, 'Prüfe die'],
  [/\bVersuchen Sie es erneut\b/g, 'Versuche es erneut'],
  [/\bFügen Sie (.+?) hinzu\b/g, 'Füge $1 hinzu'],
  [/\bDie Antwort Ihres Agenten\b/g, 'Die Antwort deines Agenten'],
]
export const renameFormalGerman = text => DU.reduce((s, [pattern, to]) => s.replace(pattern, to), text)
/** Whether a German text still calls the reader "Sie". At the start of a sentence the word may as well mean "they". */
export const leftoverFormal = text => /[^.!?:\s]\s+Sie\b|\bIhre[mnrs]\b|\bIhnen\b/.test(text)
