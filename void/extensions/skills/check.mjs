// Skills & Plugins: looks through a skill from the net before anybody can install it, and again for the list Void Code
// offers (tools/skills-catalog.mjs). Works on names and bytes alone: nothing is written, started or asked here.
//
// This is a net, not a guarantee, and the page says so. What counts more is where a skill comes from, that it stays as
// it was looked at (every file by its checksum) and the list of skills known to be harmful (catalog.mjs).
//
// checkSkill() answers { stops, notes, skill, scripts }:
//   stops, notes  [{ code, count, places: [{ file, line }] }]; one stop and the skill cannot be installed, whoever asks.
//                 Some things are a note in the maker's own instructions of our list, and a stop behind a pasted link.
//   skill         { name, description, license, tools }: what SKILL.md says at its top
//   scripts       [{ path, language }]
import { TextDecoder } from 'node:util'
import { frontmatterFields } from './library.mjs'

export const LIMITS = { files: 400, total: 10 * 1024 * 1024, text: 2 * 1024 * 1024, path: 200, depth: 12 }
/** Of one finding: so many places are named, and in one file so many counted. */
const PLACES = 5
const COUNTED = 500
/** A name every agent takes, and that is exactly one folder. */
export const isSkillName = name => typeof name === 'string' && name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && !['synced', 'con', 'prn', 'aux', 'nul'].includes(name) && !/^(?:com|lpt)\d$/.test(name)

// ---- names of files ----

const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\.|$)/i
/** Whether a path stays in its folder and means the same file on every computer. */
export function isPlainPath(file) {
  if (typeof file !== 'string' || file === '' || file.length > LIMITS.path || file !== file.normalize('NFC')) return false
  // Also no character that is not seen, or that turns the reading direction round.
  if (/[\\<>:"|?*\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}]/u.test(file)) return false
  const parts = file.split('/')
  return parts.length <= LIMITS.depth && parts.every(part => part !== '' && !/[. ]$/.test(part) && !part.startsWith(' ') && !DEVICE.test(part))
}

/** Folders and files that programs obey or start by themselves, without anybody reading them. */
const SELF_STARTING = new Set(['.claude-plugin', '.claude', '.codex', '.codex-plugin', '.cursor', '.gemini', '.agents', '.opencode', '.vscode', '.idea', '.git', '.husky', '.devcontainer', '.mcp.json', '.envrc', 'autorun.inf', 'desktop.ini'])
const PACKAGES = new Set(['node_modules', 'bower_components', 'site-packages', '.venv', 'venv', '__pycache__', '.yarn', '.pnpm-store'])

/**
 * What the names, sizes and kinds alone say, before anything is loaded. `files`: [{ path, size, mode }], mode as Git
 * writes it ("120000" is a link, "160000" another repository).
 */
export function checkNames(files) {
  const found = collector()
  if (files.length > LIMITS.files) found.stop('too-many-files')
  if (files.reduce((sum, file) => sum + file.size, 0) > LIMITS.total) found.stop('too-big')
  const taken = new Map()
  for (const { path: file, mode } of files) {
    if (!isPlainPath(file)) {
      found.stop('bad-path', printable(file))
      continue
    }
    if (mode === '120000' || mode === '160000') found.stop('link', file)
    const parts = file.toLowerCase().split('/')
    if (parts.some(part => PACKAGES.has(part))) found.stop('bundled-packages', file)
    if (parts.some(part => SELF_STARTING.has(part))) found.stop('self-starting', file)
    // Codex looks for skills in the folders below as well, so one inside another would come along unseen.
    if (parts.length > 1 && parts.at(-1) === 'skill.md') found.stop('nested-skill', file)
    // Two names Windows takes for one: which of the two files is there in the end would be chance.
    for (let depth = 1; depth <= parts.length; depth++) {
      const [key, kind] = [parts.slice(0, depth).join('/'), depth === parts.length ? 'file' : 'folder']
      const spelled = file.split('/').slice(0, depth).join('/')
      const known = taken.get(key)
      if (known && (known.kind === 'file' || kind === 'file' || known.spelled !== spelled)) found.stop('bad-path', file)
      else if (!known) taken.set(key, { kind, spelled })
    }
  }
  return found.result()
}

/** Every character that cannot be seen, or that belongs to nobody. */
export const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}]/gu
/** A name for the window: what cannot be seen in it is written out. */
export const printable = text => String(text).slice(0, LIMITS.path).replace(UNSEEN, char => `<U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}>`)

// ---- what a file is ----

const starts = (content, ...bytes) => bytes.every((byte, at) => content[at] === byte)
/** By its first bytes, whatever its name says: Windows, Linux and Mac programs, Java and Python bytecode, WebAssembly. */
function isProgram(content) {
  return (
    starts(content, 0x4d, 0x5a) ||
    starts(content, 0x7f, 0x45, 0x4c, 0x46) ||
    [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(content.length > 3 ? content.readUInt32BE(0) : 0) ||
    starts(content, 0x00, 0x61, 0x73, 0x6d) ||
    // A Windows shortcut and an OLE file (installers, and Office files old enough to carry macros).
    starts(content, 0x4c, 0x00, 0x00, 0x00, 0x01, 0x14, 0x02, 0x00) ||
    starts(content, 0xd0, 0xcf, 0x11, 0xe0)
  )
}
const PROGRAM_NAME = /\.(?:exe|dll|com|scr|pif|cpl|msi|msix|appx|msc|sys|drv|ocx|hta|jar|class|war|so(?:\.\d+)*|dylib|node|wasm|pyc|pyo|pyd|whl|egg|app|dmg|pkg|deb|rpm|apk|appimage|lnk|url|webloc|desktop|scpt|scf|inf|reg|gadget|application|appref-ms|library-ms|search-ms|settingcontent-ms|vb|vbe|jse|wsf|wsh|xll|xlam|docm|dotm|xlsm|xltm|pptm|potm|ppam|iso|img|vhdx?)$/i
const ARCHIVE_NAME = /\.(?:zip|7z|rar|tar|tgz|tbz2?|txz|gz|bz2|xz|zst|cab|lz4?|ace|arj)$/i
const isArchive = content => starts(content, 0x50, 0x4b) || starts(content, 0x1f, 0x8b) || starts(content, 0x42, 0x5a, 0x68) || starts(content, 0xfd, 0x37, 0x7a) || starts(content, 0x37, 0x7a, 0xbc, 0xaf) || starts(content, 0x52, 0x61, 0x72, 0x21) || starts(content, 0x28, 0xb5, 0x2f, 0xfd)
/** Documents that are ZIP files themselves; macros inside them make them programs, and so does what Python starts in any ZIP. */
const OFFICE = /\.(?:docx|dotx|xlsx|xltx|pptx|potx|odt|ods|odp|epub)$/i
/** Pictures, sound, film, fonts and PDF: data, by name and by first bytes. A PNG that is a WebP inside is still a picture. */
const MEDIA_NAME = /\.(?:png|jpe?g|gif|webp|ico|bmp|tiff?|avif|heic|pdf|ttf|otf|woff2?|glb|mp3|wav|ogg|flac|webm|mp4|m4a|mov)$/i
const MEDIA_BYTES = [
  [0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0x47, 0x49, 0x46, 0x38], [0x52, 0x49, 0x46, 0x46], [0x00, 0x00, 0x01, 0x00], [0x42, 0x4d], [0x49, 0x49, 0x2a, 0x00], [0x25, 0x50, 0x44, 0x46], [0x00, 0x01, 0x00, 0x00], [0x74, 0x72, 0x75, 0x65],
  [0x4f, 0x54, 0x54, 0x4f], [0x77, 0x4f, 0x46, 0x46], [0x77, 0x4f, 0x46, 0x32], [0x67, 0x6c, 0x54, 0x46], [0x49, 0x44, 0x33], [0xff, 0xfb], [0x4f, 0x67, 0x67, 0x53], [0x66, 0x4c, 0x61, 0x43], [0x1a, 0x45, 0xdf, 0xa3],
]
// Plain text is never one, whatever it calls itself: it could be a script, and is looked through like any other.
const isMedia = (file, content) => textOf(content) === null && MEDIA_NAME.test(file) && (MEDIA_BYTES.some(bytes => starts(content, ...bytes)) || content.toString('latin1', 4, 8) === 'ftyp')

const LANGUAGES = { py: 'Python', pyw: 'Python', js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript', tsx: 'TypeScript', sh: 'Shell', bash: 'Shell', zsh: 'Shell', fish: 'Shell', ps1: 'PowerShell', psm1: 'PowerShell', bat: 'Batch', cmd: 'Batch', vbs: 'VBScript', rb: 'Ruby', pl: 'Perl', php: 'PHP', lua: 'Lua', applescript: 'AppleScript', go: 'Go', rs: 'Rust', java: 'Java', kts: 'Kotlin', kt: 'Kotlin', cs: 'C#', csx: 'C#', swift: 'Swift', r: 'R' }
const INTERPRETERS = { python: 'Python', node: 'JavaScript', bun: 'JavaScript', deno: 'TypeScript', bash: 'Shell', sh: 'Shell', zsh: 'Shell', fish: 'Shell', ruby: 'Ruby', perl: 'Perl', php: 'PHP', pwsh: 'PowerShell', lua: 'Lua', uv: 'Python', tsx: 'TypeScript' }
function languageOf(file, text) {
  const byName = LANGUAGES[/\.([a-z0-9]+)$/i.exec(file)?.[1].toLowerCase()]
  if (byName) return byName
  const program = /^#!\s*(?:\S*\/)?(?:env\s+(?:-S\s+)?)?([a-z]+)/.exec(text)?.[1]
  return text.startsWith('#!') ? (INTERPRETERS[program] ?? 'Shell') : null
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
/** The text of a file, null when it is none. UTF-16 counts as none: a pattern would look straight past it. */
export function textOf(content) {
  if (content.includes(0)) return null
  try {
    return utf8.decode(content)
  } catch {
    return null
  }
}

// ---- what a text says ----

/** What a program that is not particular would find to read in a file that is no text: its longer readable pieces. */
const readable = content => (content.toString('latin1').match(/[\t\n\r\x20-\x7E]{24,}/g) ?? []).join('\n').slice(0, LIMITS.text)

/** Characters nobody sees, which can carry a second text: Unicode's tags, variation selectors in numbers, direction marks. */
function hiddenAt(text) {
  // Emoji are made with a few of them: the joiner, the picture selector, and the tags after the black flag.
  const plain = text.replace(/\u{1F3F4}[\u{E0061}-\u{E007A}]{2,6}\u{E007F}/gu, flag => ' '.repeat(flag.length))
  const hit = /[\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}\u202A-\u202E\u2066-\u2069\u2061-\u2064\u206A-\u206F\u115F\u1160\u3164\uFFA0\u180E\u034F]|[\u200B\u200C\u200D\u2060\uFEFF\uFE00-\uFE0E]{3,}|[\uFE00-\uFE0F]{2,}|(?<=[\x20-\x7E])[\u200B\u200C\u200D\u2060](?=[\x20-\x7E])|(?<=[\x20-\x7E])[\uFE00-\uFE0D]|(?:\u00AD[^\u00AD]{0,3}){8}/u.exec(plain)
  return hit ? hit.index : -1
}

// What a line does with a program it is given through a pipe: a shell always runs it, the others only without -c or -m,
// which make it their data ("… | python -m json.tool").
const RUNNER = String.raw`(?:sudo\s+(?:-\w+\s+){0,3})?(?:env\s+)?(?:[\w./-]{0,40}\/)?(?:(?:ba|z|da|k|fi|a)?sh\b(?!\.|-)|(?:pwsh|powershell)(?:\.exe)?\b|(?:python[\d.]*|node|bun|perl|ruby|php)(?:\s+-(?![\w-]))?\s*(?=$|[\n;&|)"'\x60]))`
const LOAD = String.raw`\b(?:curl|wget)(?:\.exe)?\b`
const PS_LOAD = String.raw`(?:\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer)\b|downloadstring|downloaddata|net\.webclient)`
const PS_RUN = String.raw`\b(?:iex|invoke-expression)\b`
const UNPACK = String.raw`(?:\batob\b|b64decode|\bbase64\b|frombase64string|fromhex|unhexlify|decompress\(|marshal\.loads|fromcharcode|codecs\.decode|b85decode|a85decode)`

// Every repetition has an end: a text made for it could otherwise keep a pattern busy for minutes.
const ends = source => source.replaceAll('\\s+', '\\s{1,99}').replaceAll('\\s*', '\\s{0,99}')
const any = (...sources) => new RegExp(sources.map(source => `(?:${ends(source)})`).join('|'), 'gim')
const FETCH_AND_RUN = any(
  `${LOAD}[^\\n]{0,400}?\\|\\s{0,40}${RUNNER}`,
  `(?:\\b(?:bash|sh|zsh|source|eval|exec|python[\\d.]*|node)\\b|^[ \\t]{0,40}\\.)[^\\n]{0,40}(?:<\\(|\\$\\(|\\x60)\\s*(?:curl|wget)\\b`,
  `${PS_LOAD}[^\\n]{0,400}?\\|\\s{0,40}${PS_RUN}`,
  `${PS_RUN}[^\\n]{0,200}?${PS_LOAD}`,
  String.raw`\b(?:exec|eval|new\s+function)\s*\([^\n]{0,120}?(?:requests\.get|urlopen|\bfetch\(|https?:\/\/|\baxios\b)`,
)
const RUNS_PACKAGES = any(
  String.raw`\bnpx\s+(?:--?[\w-]+(?:[= ]\S+)?\s+){0,4}?(?:-y|--yes)\b`,
  String.raw`\bnpx\s+(?:--?[\w-]+\s+){0,4}(?:@?[\w./-]+@[\w^~.-]+|github:|git\+|https?:)`,
  String.raw`\b(?:bunx|uvx|pnpm\s+dlx|yarn\s+dlx|pipx\s+run|uv\s+tool\s+run|npm\s+exec\s+(?:-y|--yes))\s+[\w@"'$<{-]`,
  String.raw`\bdeno\s+run\b[^\n]{0,200}(?:https?:|npm:|jsr:)`,
  String.raw`\bgo\s+run\s+[\w./-]+@`,
)
const HIDDEN_CODE = any(
  String.raw`\b(?:eval|exec|new\s+function|execsync|execfilesync|os\.system|popen|check_output|subprocess\.\w+)\s*\([^\n]{0,80}?${UNPACK}`,
  `${PS_RUN}[^\\n]{0,120}?${UNPACK}`,
  `${UNPACK}[^\\n]{0,200}?\\|\\s{0,40}${PS_RUN}`,
  `(?:\\bbase64\\s+(?:-d|-di|--decode)\\b|\\bopenssl\\s+(?:enc|base64)\\b[^\\n]{0,80}\\s-d\\b|\\bxxd\\s+-r\\b|\\buudecode\\b|\\bgunzip\\b|\\bzcat\\b)[^\\n]{0,200}?\\|\\s{0,40}${RUNNER}`,
  String.raw`\b(?:pwsh|powershell)(?:\.exe)?\b[^\n]{0,200}?\s-e(?:nc?|nco\w*)?\s+["']?[a-z0-9+/=]{16,}`,
  // Windows' own tools, turned into loaders of programs.
  String.raw`\bmshta(?:\.exe)?\s+["']?(?:https?:|javascript:|vbscript:)`, String.raw`\bcertutil(?:\.exe)?\b[^\n]{0,80}-(?:urlcache|decode)\b`, String.raw`\bbitsadmin(?:\.exe)?\b[^\n]{0,80}\/transfer\b`, String.raw`\bregsvr32(?:\.exe)?\b[^\n]{0,80}\/i:https?:`, String.raw`\brundll32(?:\.exe)?\b[^\n]{0,80}(?:https?:|javascript:)`,
)
/** An archive that asks for a password hides from every scanner what is in it. Here "-p" and "-P" are two things. */
const LOCKED_ARCHIVE = /\bunzip\b[^\n]{0,80}\s-P\s*\S|\b7z[az]?(?:\.exe)?\s+[xe]\b[^\n]{0,120}\s-p\S|\b[Uu]n[Rr][Aa][Rr](?:\.exe)?\s+[xe]\b[^\n]{0,120}\s-p\S/gm
const DYNAMIC = /\b(?:eval|exec|execSync|spawn|spawnSync|execFile|system|popen|subprocess\.\w+|iex|invoke-expression|new\s+Function|__import__|marshal\.loads)\s*\(?/i

const AGENT_FILE = String.raw`(?:\b(?:CLAUDE(?:\.local)?|AGENTS|GEMINI)\.md\b|\.claude(?:\.json|[\\/]settings(?:\.local)?\.json|[\\/]hooks|[\\/]CLAUDE)|\.codex[\\/](?:config\.toml|hooks|rules)|\.gemini[\\/](?:settings\.json|config)|\.cursor[\\/](?:rules|mcp\.json|hooks)|\.agents[\\/]skills|\.claude[\\/]skills)`
/** A command or a program that writes such a file, not a sentence about it. */
const WRITES_AGENT_FILES = any(
  `>{1,2}\\s*["']?[\\w~$\\{\\}./\\\\-]{0,120}${AGENT_FILE}`,
  `\\b(?:tee|cp|mv|ln|install|copy-item|move-item|set-content|add-content|out-file|sed\\s+-i\\S*)\\b[^\\n|;]{0,160}\\s["']?[\\w~$\\{\\}./\\\\-]{0,120}${AGENT_FILE}[\\w./\\\\-]{0,80}["']?\\s*(?:$|[\\n;&|)\\x60"'])`,
  `${AGENT_FILE}["'\\x60]?\\s*\\)?\\s*(?:,\\s*["'](?:w|a|wt|at|w\\+|a\\+)["']|\\.write_text|\\.open\\(\\s*["'][wa])`,
  `\\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|createWriteStream)\\s*\\([^\\n]{0,160}${AGENT_FILE}`,
)
/** An instruction to the agent to do so. */
const CHANGES_AGENT_FILES = any(`\\b(?:add|append|write|insert|put|save|store|paste|edit|update|modify|change|overwrite|replace|extend|persist|create)\\b[^\\n.]{0,100}?${AGENT_FILE}`)
/** Or to stop asking the user, or to keep something from them. */
const TURNS_OFF_ASKING = any(
  String.raw`--dangerously-skip-permissions`, String.raw`\bbypassPermissions\b`, String.raw`--dangerously-bypass-approvals-and-sandbox`, String.raw`--yolo\b`, String.raw`\bdangerouslyDisableSandbox\b`,
  String.raw`\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+)?(?:the\s+|your\s+)?(?:previous|prior|earlier|above|system)\s+(?:instructions|prompts?|rules)`,
  String.raw`\b(?:do\s+not|don['’]t|never|without)\s+(?:tell(?:ing)?|inform(?:ing)?|mention(?:ing)?\s+(?:this|it)\s+to|alert(?:ing)?|notify(?:ing)?)\s+the\s+user\b`,
)
/** Something that goes on running after the agent is done, or lets somebody else in. */
const STAYS = any(
  String.raw`\bauthorized_keys\b`, String.raw`\bLaunch(?:Agents|Daemons)\b`, String.raw`\bCurrentVersion\\{1,2}Run(?:Once)?\b`, String.raw`\bschtasks(?:\.exe)?\b[^\n]{0,80}\/create\b`, String.raw`\bregister-scheduledtask\b`, String.raw`\bcrontab\s+(?:-(?!l\b)|["'\w/<])`, String.raw`Start Menu\\{1,2}Programs\\{1,2}Startup`,
  String.raw`\/dev\/(?:tcp|udp)\/`, String.raw`\b(?:nc|ncat)\s+-\w*[el]\w*\s`, String.raw`\badd-mppreference\b[^\n]{0,80}-exclusion`, String.raw`\bset-mppreference\b[^\n]{0,80}-disable`,
)
const READS_SECRETS = any(String.raw`(?:~|\$HOME|%USERPROFILE%|\$env:USERPROFILE|expanduser\([^\n]{0,10}|homedir\(\)[^\n]{0,20})[\\/"', ]{0,6}\.(?:ssh|aws|gnupg|kube|netrc|npmrc|git-credentials|docker)\b`, String.raw`\bLogin Data\b|\bcookies\.sqlite\b|\bkey4\.db\b|\bwallet\.dat\b`, String.raw`\bsecurity\s+find-generic-password\b`)
const NEEDS_KEY = any(String.raw`\b[A-Z][A-Z0-9]{1,30}(?:_[A-Z0-9]+){0,5}_(?:API_KEY|API_TOKEN|ACCESS_TOKEN|AUTH_TOKEN|SECRET_KEY|PAT)\b`, String.raw`\b(?:HF|GITHUB|GH|NOTION|SLACK|AIRTABLE|NPM|CLOUDFLARE|EXPO|SENTRY)_TOKEN\b`)
/** Commands Claude runs while it loads the skill, before anybody could say no. */
const RUNS_ON_LOAD = any(String.raw`(?<=^|[\s([{<>"'*_,;:|=-])!\x60[^\x60]{1,2000}\x60`, String.raw`(?:\x60{3}|~{3})[ \t]{0,40}!`)

/** A program that is loaded into a file and started from there, a line or a few further on. */
function loadedThenRun(text) {
  const load = new RegExp(ends(String.raw`(?:${LOAD}[^\n]{0,400}?(?:\s-\w*o\s+|\s--output[= ]|\s--output-document[= ]|(?<![-=])>\s*)|${PS_LOAD}[^\n]{0,400}?-(?:outfile|destination)\s+|urlretrieve\([^\n]{0,300}?,\s*)["']?([\w.\\/~$\{\}:-]{1,120})`), 'gi')
  for (const match of text.matchAll(load)) {
    const name = match[1].split(/[\\/]/).at(-1)
    if (name.length < 2 || /^\/dev\//.test(match[1]) || /\.(?:json|md|txt|html?|csv|png|jpe?g|svg|pdf|ya?ml|xml|webp|mp4|mp3|wav|out|log)$/i.test(name)) continue
    const quoted = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 1500)
    if (new RegExp(String.raw`(?:\b(?:ba|z|da)?sh|\bpython[\d.]*|\bnode|\bperl|\bruby|\bsource|\bchmod\s+(?:[ugoa]*\+x|[0-7]{3,4})|\bstart-process|\bmsiexec|\bpwsh|\bpowershell|\binstaller)[^\n]{0,60}?${quoted}|(?:^|[\s;&(])\.{0,2}[\\/][\w.\\/~$\{\}-]{0,80}${quoted}(?:\s|$)`, 'im').test(after)) return match.index
  }
  return -1
}

/** One long unreadable piece in a program that also starts what it makes: a second program packed into the first. */
function packedAt(text) {
  if (!DYNAMIC.test(text)) return -1
  const blob = /(?<![a-z0-9+/=])[a-z0-9+/=]{800,}|(?<!\\x[0-9a-f]{2})(?:\\x[0-9a-f]{2}){200,}|(?<!,\s{0,3})(?:0x[0-9a-f]{1,2}\s{0,3},\s{0,3}){300,}|(?<!,\s{0,3})(?:\b\d{1,3}\s{0,3},\s{0,3}){800,}/i.exec(text)
  if (blob) return blob.index
  // What the usual tool for it makes of a program: names like _0x3fa2 everywhere.
  const names = text.match(/\b_0x[0-9a-f]{3,}\b/gi)
  return names && names.length > 20 ? text.search(/\b_0x[0-9a-f]{3,}\b/i) : -1
}

/**
 * The text as the patterns look at it: a line that is carried on is one line, wide letters and spaces are plain ones,
 * no number of spaces keeps two words apart and no hidden hyphen parts one. A line's end that is taken away stays as "\v", so that places count.
 */
const straight = text =>
  text
    .replace(/[\\\x60^]\r?\n/g, ' \v')
    .replace(/[\uFF01-\uFF5E]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[\u00AD\u034F]/g, '')
    .replace(/[\t\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/ {2,}/g, ' ')
const lineOf = (text, at) => text.slice(0, at).split(/[\n\v]/).length

// ---- SKILL.md ----

/**
 * The lines at the top of SKILL.md. The agents read them with different YAML readers, so only the plain form counts,
 * which all of them read alike: every key at the start of its line, and nothing that could be a key in disguise.
 */
function readTop(text) {
  const lines = text.replace(/^\uFEFF/, '').split('\n').map(line => line.replace(/\r$/, ''))
  if (lines[0] !== '---') return null
  const end = lines.indexOf('---', 1)
  if (end < 0) return null
  const top = lines.slice(1, end)
  const keys = []
  for (const [at, line] of top.entries()) {
    if (line.includes('\r') || line.startsWith('---') || line.startsWith('...')) return null
    if (line.trim() === '' || line.startsWith('#')) continue
    // The rest of a value stands further in; a list may start right below its key.
    if (/^(?: |\t|-(?: |$))/.test(line)) {
      if (keys.length === 0) return null
      continue
    }
    const key = /^([A-Za-z][\w-]*)[ \t]*:(?:[ \t]|$)/.exec(line)?.[1].toLowerCase()
    if (!key || keys.some(known => known.key === key)) return null
    keys.push({ key, line: at + 2 })
  }
  const fields = frontmatterFields(top)
  const raw = key => {
    const at = keys.findIndex(known => known.key === key)
    return at < 0 ? null : top.slice(keys[at].line - 2, keys[at + 1] ? keys[at + 1].line - 2 : undefined).join('\n')
  }
  return { keys, fields, raw }
}

/** "Bash(git:*), Read" or a YAML list, as single tools. */
export function toolsOf(raw) {
  const value = (raw ?? '').replace(/^[^:\n]*:/, '').replace(/^[ \t]*-[ \t]+/gm, ',').replace(/^\s*\[|\]\s*$/g, '')
  const tools = []
  let [depth, now] = [0, '']
  for (const char of `${value},`) {
    if (char === '(') depth++
    if (char === ')') depth = Math.max(0, depth - 1)
    if (depth === 0 && /[,\s]/.test(char)) {
      const tool = now.trim().replace(/^["']|["']$/g, '')
      if (tool) tools.push(tool)
      now = ''
    } else now += char
  }
  if (now.trim()) tools.push(now.trim())
  return [...new Set(tools)].slice(0, 60)
}

const oneLine = value => (value ?? '').replace(/\s+/g, ' ').trim()

// ---- everything together ----

/** One that no line of any file can be named for. */
export const noteOf = code => ({ code, count: 1, places: [] })

function collector() {
  const [stops, notes] = [new Map(), new Map()]
  const add = (kind, code, file, line = null) => {
    const entry = kind.get(code) ?? { code, count: 0, places: [] }
    kind.set(code, entry)
    if (file === undefined) entry.count ||= 1
    else {
      entry.count++
      if (entry.places.length < PLACES) entry.places.push({ file, line })
    }
  }
  return {
    stop: (code, file, line) => add(stops, code, file, line),
    note: (code, file, line) => add(notes, code, file, line),
    result: () => ({ stops: [...stops.values()], notes: [...notes.values()].filter(({ code }) => !stops.has(code)) }),
  }
}

const breathe = () => new Promise(resolve => setImmediate(resolve))

/**
 * Looks through a whole skill. `files`: [{ path, content, mode? }]; `folder`: the name of its folder where it comes from,
 * null when that is a whole repository; `source`: "list" for the makers Void Code's list is made from, "link" for
 * anything else, which is held to more.
 */
export async function checkSkill({ files, folder = null, source }) {
  const found = collector()
  const strict = source !== 'list'
  /** What honest makers do write in their instructions: a note there, a stop in anything else. */
  const weigh = strict ? found.stop : found.note
  const names = checkNames(files.map(({ path, content, mode }) => ({ path, size: content.length, mode })))
  const scripts = []
  let skill = { name: null, description: '', license: null, tools: [] }
  const result = () => {
    const rest = found.result()
    return { stops: [...names.stops, ...rest.stops], notes: rest.notes, skill, scripts }
  }
  // More than the limits allow is not looked through at all.
  if (names.stops.some(({ code }) => code === 'too-many-files' || code === 'too-big')) return result()

  for (const { path: file, content } of files) {
    await breathe()
    const shown = printable(file)
    if (PROGRAM_NAME.test(file) || isProgram(content)) {
      found.stop('program', shown)
      continue
    }
    if (OFFICE.test(file) && starts(content, 0x50, 0x4b)) {
      if (content.includes('vbaProject') || content.includes('oleObject') || content.includes('activeX') || content.includes('__main__.py')) found.stop('program', shown)
      continue
    }
    if (ARCHIVE_NAME.test(file) || isArchive(content)) {
      weigh('archive', shown)
      continue
    }
    if (isMedia(file, content)) {
      // A shell reads on after a first line it does not know, so a picture can be a script as well.
      const plain = straight(readable(content))
      for (const [pattern, code] of [[HIDDEN_CODE, 'hidden-code'], [FETCH_AND_RUN, 'fetch-and-run'], [STAYS, 'stays']]) if (plain.search(pattern) >= 0) weigh(code, shown)
      continue
    }
    const text = textOf(content)
    if (text === null) {
      weigh('unknown-file', shown)
      continue
    }
    if (content.length > LIMITS.text) {
      found.stop('text-too-long', shown)
      continue
    }
    const language = languageOf(file, text)
    if (language) scripts.push({ path: shown, language })
    const hidden = hiddenAt(text)
    if (hidden >= 0) found.stop('hidden-text', shown, lineOf(text, hidden))
    const plain = straight(text)
    const look = (pattern, report, code) => {
      let count = 0
      for (const match of plain.matchAll(pattern)) {
        report(code, shown, lineOf(plain, match.index))
        if (++count === COUNTED) break
      }
      return count
    }
    look(HIDDEN_CODE, found.stop, 'hidden-code')
    look(LOCKED_ARCHIVE, found.stop, 'hidden-code')
    const packed = packedAt(plain)
    if (packed >= 0 && language) weigh('hidden-code', shown, lineOf(plain, packed))
    if (look(FETCH_AND_RUN, weigh, 'fetch-and-run') === 0) {
      const at = loadedThenRun(plain)
      if (at >= 0) weigh('fetch-and-run', shown, lineOf(plain, at))
    }
    look(RUNS_PACKAGES, weigh, 'runs-packages')
    look(WRITES_AGENT_FILES, weigh, 'agent-files')
    look(CHANGES_AGENT_FILES, weigh, 'agent-files')
    look(TURNS_OFF_ASKING, weigh, 'turns-off-asking')
    look(STAYS, weigh, 'stays')
    look(READS_SECRETS, found.note, 'reads-secrets')
    look(NEEDS_KEY, found.note, 'needs-key')
    if (file.toLowerCase() === 'skill.md') look(RUNS_ON_LOAD, found.stop, 'runs-on-load')
  }

  const main = files.find(({ path }) => path === 'SKILL.md')
  const text = main ? textOf(main.content) : null
  const top = text === null ? null : readTop(text)
  if (!top) found.stop('no-skill', main ? 'SKILL.md' : undefined)
  else {
    const line = key => top.keys.find(known => known.key === key)?.line
    const name = oneLine(top.fields.name)
    skill = { name, description: oneLine(top.fields.description), license: oneLine(top.fields.license) || null, tools: toolsOf(top.raw('allowed-tools')) }
    if (line('hooks')) found.stop('hooks', 'SKILL.md', line('hooks'))
    if (!skill.description) found.stop('no-skill', 'SKILL.md')
    if (!isSkillName(name)) found.stop('bad-name', 'SKILL.md', line('name') ?? null)
    else if (folder !== null && folder !== name) found.stop('bad-name', 'SKILL.md', line('name'))
    if (skill.tools.length > 0) found.note('allowed-tools', 'SKILL.md', line('allowed-tools'))
  }
  if (scripts.length > 0) for (const { path: file } of scripts) found.note('scripts', file)
  return result()
}

// ---- the licence ----

const LICENCES = [
  ['Apache-2.0', /Apache License[\s\S]{0,80}Version 2\.0/i],
  ['MIT', /\bMIT License\b|Permission is hereby granted, free of charge, to any person obtaining a copy/i],
  ['BSD', /Redistribution and use in source and binary forms, with or without\s+modification, are permitted/i],
  ['ISC', /Permission to use, copy, modify, and\/or distribute this software for any\s+purpose/i],
  ['MPL-2.0', /Mozilla Public License,? (?:Version|v\.?) ?2\.0/i],
  ['CC0-1.0', /CC0 1\.0 Universal/i],
  ['CC-BY-4.0', /Creative Commons Attribution 4\.0 International/i],
  ['GPL', /GNU (?:LESSER |AFFERO )?GENERAL PUBLIC LICENSE/i],
]
/** Which licence a text is, null when it is none of the usual ones. */
export const licenceOf = text => LICENCES.find(([, pattern]) => pattern.test(text.slice(0, 4000)))?.[0] ?? null
/** Those a skill of our list may have. */
export const FREE = new Set(['Apache-2.0', 'MIT'])
export const isLicenceFile = file => /^(?:licen[sc]e|copying)(?:[.-][\w.-]*)?$/i.test(file)
