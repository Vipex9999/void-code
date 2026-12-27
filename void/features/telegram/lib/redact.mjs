// Hides secrets in text before it leaves the PC (plan 8.7). Everything the bot says passes here: agent text in the
// notifier and the service, titles, questions, tasks and quoted answers where render.mjs and cardimage.mjs write them.
//
// Three passes, each linear in the length of the text:
// 1. RULES: keys that are recognised by their own shape, and NAME=value with an English name.
// 2. Tables: a name in one cell and its value in the next one, or a name as the head of a column.
// 3. Names in running text, German and English, also set in bold or code: "**Passwort:** x", "Kennwort = x",
//    "Das Passwort lautet x", "PIN 4711", a value on the next line.
//
// It errs on the side of hiding: a false positive masks a word (and makes an approval deny-only), a false negative
// leaks a key. Ordinary sentences stay readable: a word after "Passwort" is only taken for one when something says so
// (a colon, "lautet", quotes) or when it looks like one (letters and digits mixed).

export const MASK = '••••'

const KEYWORDS = String.raw`password|passwd|pwd|passphrase|secret|token|api[_-]?key|apikey|access[_-]?key|(?:secret|private|signing|encryption)[_-]?key|client[_-]?secret|auth[_-]?token|credentials?`
/** Values next to a secret-looking name that are clearly not secrets (types, placeholders, env references). */
const BENIGN_VALUE = /^(?:string|number|boolean|bool|int|str|any|unknown|object|null|none|nil|undefined|true|false|required|optional|redacted|hidden|\*+|•+|x{3,}|\.{3}|…|<[^>]*>?|\$\{[^}]*\}?|\$[A-Za-z_]\w*|%[A-Za-z_]\w*%|process\.env\.[\w.]+|os\.environ\S*|env\.[\w.]+|\{\{[^}]*(?:\}\})?)$/i

/** [pattern, replacement(match, groups)] — a replacement equal to the match is not a redaction. */
const RULES = [
  [/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/g, () => MASK],
  // credentials in URLs: keep scheme and user, hide the password
  [/(:\/\/[^\s:/@]*:)([^\s@/]+)(@)/g, (m, g) => `${g[0]}${MASK}${g[2]}`],
  [/\b(Bearer|Basic)(\s+)([A-Za-z0-9._~+/-]{16,}=*)/g, (m, g) => `${g[0]}${g[1]}${MASK}`],
  [/(?<!\d)\d{5,12}:[A-Za-z0-9_-]{30,}/g, () => MASK], // Telegram bot token
  [/\bsk-(?:ant-(?:api\d{2}-)?|proj-|live-|test-)?[A-Za-z0-9_-]{20,}/g, () => MASK],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/g, () => MASK],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/g, () => MASK],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}/g, () => MASK],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, () => MASK],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, () => MASK],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, () => MASK],
  [/\bAIza[0-9A-Za-z_-]{35}/g, () => MASK],
  [/\bya29\.[0-9A-Za-z_-]{20,}/g, () => MASK],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, () => MASK], // JWT
  [/\bnpm_[A-Za-z0-9]{36}\b/g, () => MASK],
  [/\bhf_[A-Za-z0-9]{30,}\b/g, () => MASK],
  [/\b(?:whsec_|shp(?:at|ca|pa|ss)_|gsk_|sbp_|dop_v1_|hvs\.|xai-|pplx-)[A-Za-z0-9_-]{20,}/g, () => MASK],
  [/(?<!\d)(?:\d{6}-){7}\d{6}(?!\d)/g, () => MASK], // BitLocker recovery key
  [/(\bauthorization["']?\s*[:=]\s*["']?(?:(?:Bearer|Basic|Digest|Token)\s+)?)([^\s"',;]{6,})/gi, (m, g) => (looksSecret(g[1]) ? `${g[0]}${MASK}` : m)],
  // <password>x</password>
  [
    new RegExp(String.raw`(<([\w:.-]{0,30}?(?:${KEYWORDS}|passwort|kennwort))(?:\s[^<>]{0,80})?>)([^<>]{3,200})(?=</\2>)`, 'gi'),
    (m, g) => (isHarmless(g[2].trim(), 'word') ? m : `${g[0]}${MASK}`),
  ],
  // NAME=value / "name": "value" where the name says secret. What stands before the name does not matter.
  [
    new RegExp(String.raw`((?:${KEYWORDS})\b["']?\s*[:=]\s*)(["']?)([^\s"'\x60,;)}\]]{3,})(\2)`, 'gi'),
    (m, g) => (BENIGN_VALUE.test(g[2]) ? m : `${g[0]}${g[1]}${MASK}${g[3]}`),
  ],
  // On a command line: --password hunter2, --api-key "…", curl -u name:password
  [
    /((?<=^|[\s"'`(])--?(?:[a-z]+-){0,3}(?:passwor[dt]|passwd|pwd|pass|passphrase|token|secret|api-?key|access-?key|pin)(?:[ \t]+|=))(["']?)([^\s"'`-][^\s"'`]{2,})(\2)/gim,
    (m, g) => {
      const v = trimEnd(g[2])
      return isPlaceholder(v) || FLAG_PROSE.has(v.toLowerCase()) ? m : `${g[0]}${g[1]}${MASK}${g[2].slice(v.length)}${g[3]}`
    },
  ],
  [/(\bsshpass[ \t]+-p[ \t]*["']?)([^\s"']{3,})/g, (m, g) => (isPlaceholder(g[1]) ? m : `${g[0]}${MASK}`)],
  [/(\b(?:mysql(?:dump|admin)?|mariadb)\b[^\n|;]{0,200}?[ \t]-p["']?)([^\s"']{3,})/g, (m, g) => (isPlaceholder(g[1]) ? m : `${g[0]}${MASK}`)],
  [/(\bcurl\b[^\n|;]{0,300}?[ \t](?:-u|--user)[ =]["']?[^\s:"']{1,80}:)([^\s"']{3,})/g, (m, g) => (isPlaceholder(g[1]) ? m : `${g[0]}${MASK}`)],
  // DB_PASS=x, "Pass: hunter2". The word alone is as often a test that passed, so there only what looks like one.
  [
    /((?<![\p{L}\p{N}])(?:[a-z\d]{1,20}([_-])){0,3}pass["'`*_~]{0,3}[ \t]*[:=](?!=)[ \t]*[*_~]{0,3}["'`„]?)([^\s"'`“”,;)}\]|]{3,})/giu,
    (m, g) => {
      const v = trimEnd(g[2])
      return isHarmless(v, 'word') || !(looksSecret(v) || (g[1] === '_' && /\S=["']?$/.test(g[0]))) ? m : `${g[0]}${MASK}${g[2].slice(v.length)}`
    },
  ],
  // "Login: admin / hunter2", "Login mit admin/hunter2"
  [
    /((?<![\p{L}\p{N}_-])(?:login|zugang|anmeldung|account|konto|user|benutzer(?:name)?)[*_`~]{0,3}(?:[ \t]*[:=][*_~]{0,3}|[ \t]+(?:mit|with|als|as)(?=[ \t]))[ \t]*["'`]?[^\s/|:"'`]{2,60}["'`]?[ \t]*[/:][ \t]*["'`]?)([^\s"'`|,;)]{4,})/giu,
    (m, g) => {
      const v = trimEnd(g[1])
      return isHarmless(v, 'word') || !looksSecret(v) ? m : `${g[0]}${MASK}${g[1].slice(v.length)}`
    },
  ],
]

// ---- words --------------------------------------------------------------------------------------------------------

const words = s => new Set(s.split(/\s+/).filter(Boolean))
/** What a password field can be, rather than hold: never taken for a password, even standing alone. */
const STATES = words(`
  leer fehlt fehlend falsch richtig korrekt gültig ungültig abgelaufen vergessen geändert unverändert zurückgesetzt gesetzt
  gelöscht entfernt erneuert neu alt ja nein kein keine keiner keins pflicht pflichtfeld nötig erforderlich notwendig
  unbekannt verborgen versteckt sichtbar unsichtbar geschwärzt ausgeblendet maskiert verschlüsselt gehasht gespeichert
  fertig erledigt offen behoben gebaut getestet geprüft geplant angelegt eingebaut umgesetzt gewählt frei beliebig sicher
  unsicher schwach stark hoch niedrig gering mittel gleich identisch text zahl siehe
  empty missing wrong correct valid invalid expired forgotten changed unchanged reset set unset removed deleted new old
  yes no not mandatory needed encrypted hashed stored masked done open fixed built tested planned weak strong
  same other anders text varchar char uuid date datetime timestamp integer bigint float double decimal json jsonb blob enum array
  boolean n/a tbd todo ok okay see
`)
/** Words a sentence goes on with: the first word after the colon is one of these, then more follows. */
const SENTENCE = words(`
  der die das den dem des ein eine einen einem einer eines es er sie wir ich du ihr man wer was wie wo wann warum
  jetzt nun nur noch schon auch bitte und oder aber wenn falls weil dass damit ob ist sind war wird werden wurde wurden
  muss müssen kann können soll sollte sollen darf dürfen hat haben bleibt steht liegt kommt geht gibt
  nach mit ohne vom von im in ins am an auf aus für über unter vor zum zur bei beim bis ab seit durch gegen um
  mindestens maximal höchstens min max neue neuer neues neuen alte alter altes alten nicht nie immer mehr weniger beide alle
  jeder jede jedes dieser diese dieses drei vier fünf sechs zwei zehn
  feld felder eingabe formular seite dialog prüfung regeln länge anzeige reset link button knopf stärke wechsel
  verwaltung manager hash hashing abfrage änderung zurücksetzen ändern prüfen anzeigen vergessen-link
  the a an it its this that these those we you they i is are was were be been will would must should can could may
  please only now also and or but if when because with without from in on at to for of by as at least most
  field input form page dialog check rules length change changed show hide
`)
const FLAG_PROSE = words(`
  flag flags option options argument arguments parameter parameters schalter switch and und oder für for wird werden is
  ist are setzen set nutzen use benutzen angeben fehlt missing statt instead ohne with mit wenn when nicht not from via
  übergeben weglassen entfernt removed hinzugefügt added
`)
const FILLERS = String.raw`(?:jetzt|nun|aktuell|derzeit|momentan|neuerdings|weiterhin|also|nämlich|ab sofort|wie folgt|folgendermaßen|now|currently|as follows)`
const ALGORITHM = /^(?:sha-?\d+|md5|bcrypt|scrypt|argon2\w*|pbkdf2\w*|base-?(?:32|64)\w*|utf-?\d+|o?auth-?\d.*|2fa.*|mfa.*|e2e.*|iso-?\d+|rfc-?\d+|ipv\d|aes-?\d*.*|rsa-?\d*|ed25519|v?\d+(?:\.\d+)+\S*|v\d+|h\d|web\d|win\d+|node\d+|es\d+|k\d)$/i
const FILE = /^[\w@~./\\:-]*\.(?:[cm]?[jt]sx?|json[c5]?|md|txt|env|ya?ml|toml|ini|css|scss|html?|vue|svelte|py|rs|go|java|kt|cs|cpp|[ch]|sh|ps1|sql|csv|xml|log|png|jpe?g|svg|webp|pdf|lock|zip|exe|msi|apk|aab|dll)$/i

const U_ = String.raw`(?:ü|u\u0308|ue)`
const O_ = String.raw`(?:ö|o\u0308|oe)`
/** The names, by what their value looks like. Longest first inside a group. */
const NAMES = {
  phrase: String.raw`passphrase|pass[ _-]?phrase|passwortsatz|mnemonic|(?:seed|recovery|wiederherstellungs|backup)[ _-]?(?:phrase|w${O_}rter|words)`,
  login: String.raw`(?:zugangs|anmelde|login|einlogg)[ _-]?daten|login[ _-]?(?:data|credentials)|credentials?`,
  code: String.raw`(?:pin|puk|tan|otp|totp|cvv|cvc)(?:[ _-]?(?:code|nummer|nr|number))?|(?:einmal|best${'(?:ä|a\\u0308|ae)'}tigungs|sicherheits|freischalt|zugangs|entsperr|verifizierungs|2fa|mfa|verification|security|one[ -]?time|unlock|access|login)[ _-]?(?:code|pin|passcode)|passcode`,
  word: String.raw`pass(?:wort(?:es|e|s)?|w${O_}rter[n]?|words?|wd)|pwd|pw|kenn(?:wort(?:es|e|s)?|w${O_}rter[n]?)|losungswort|geheimwort`,
  key: String.raw`(?:api|app|zugangs|zugriffs|geheim|geheime[rn]?|privat|private[rn]?|sicherheits|signatur|signier|verschl${U_}sselungs|entschl${U_}sselungs|wiederherstellungs|lizenz|produkt|aktivierungs|bitlocker|wlan|wifi|wpa\d?|master|ssh|server|client)[ _-]?schl${U_}ssels?|(?:api|access|secret|private|signing|encryption|license|licence|recovery|activation|account|wlan|wifi|wpa\d?|master|service)[ _-]?keys?|(?:client[_-]?)?secrets?|(?:auth[_-]?)?token`,
}
const KINDS = Object.keys(NAMES)
const ANY_NAME = KINDS.map(k => `(?<${k}>${NAMES[k]})`).join('|')
/** "_neu", "-prod", "2": still the same name. */
const SUFFIX = String.raw`(?:[_-]?(?:neu|new|alt|old|prod|dev|test|staging|live|admin|root|user|db|hash|wert|value)|[_-]?\d{1,2})?(?![\p{L}\p{M}\p{N}]|[-_][\p{L}\p{N}]|\.\p{L})`
const NAME_RE = new RegExp(`(?:${ANY_NAME})${SUFFIX}`, 'giu')
const ANY_NAME_RE = new RegExp(NAME_RE.source, 'iu')
const NAME_CELL = new RegExp(String.raw`^(?:[\p{L}\p{M}\p{N}_./&+-]{1,24}[ _./&+-]+){0,3}[\p{L}\p{M}]{0,24}?[_./-]?(?:${ANY_NAME})${SUFFIX}(?: (?:für|fuer|for|von|of|zum|zur|to) .{1,40})?$`, 'iu')
/** Short names that also are the end or the start of ordinary words ("Spin", "Tanne"). */
const NEEDS_START = /^(?:pw|pin|puk|tan|otp|totp|cvv|cvc|app|api|ssh)/i

const kindOf = groups => KINDS.find(k => groups?.[k] !== undefined) ?? 'word'

// ---- values ------------------------------------------------------------------------------------------------------

const TRAIL = /[.,;:)\]}>*_~'’‘|…\\]+$/
function trimEnd(v) {
  return v.replace(TRAIL, '')
}

function isPlaceholder(v) {
  return BENIGN_VALUE.test(v) || /^(?:%\w|\{[\w.$]*\}|\[[^\]]*\]|n?(?:var)?char\(\w*\)|(?:deine?|ihre?|my|your|dein|mein)[_-]\S+|\*{2,}\S{0,4}|_{3,}|\?+|-+|–|—)$/i.test(v)
}

const lower = v => v.toLowerCase().normalize('NFC')
/** No secret whatever stands before it. */
function isHarmless(v, kind) {
  if (!/[\p{L}\p{N}]/u.test(v) || isPlaceholder(v) || STATES.has(lower(v)) || FILE.test(v)) return true
  // "token: string, id: 3", "password: string;" – what counts is the word up to the punctuation.
  const first = v.split(/[,;)}\]|]/)[0]
  if (first && first !== v && (BENIGN_VALUE.test(first) || STATES.has(lower(first)))) return true
  if (/^(?:https?:)?\/\/\S+$/i.test(v)) return true
  if (/^[A-Za-z_$][A-Za-z_$.]*\(.*$/.test(v) || /^[[({]+['"`]/.test(v)) return true // code: getPassword(), ['a', 'b']
  if (/\s/.test(v) && ANY_NAME_RE.test(v)) return true // "New password": "Neues Passwort"
  if (kind === 'key') {
    if (/^[A-Za-z_$]+(?:\.[A-Za-z_$]+)+$/.test(v)) return true // deps.secrets
    if (/^[\d.,_ ]+[kKmM%]?$/.test(v)) return true // so many tokens
    if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(v)) return true // the name of a variable
  }
  return false
}

/** Looks like a password without anything saying it is one: letters and digits mixed, or a sign inside a word. */
function looksSecret(v, min = 6) {
  if (v.length < min || !/\p{L}/u.test(v) || ALGORITHM.test(v) || FILE.test(v)) return false
  if (/^\d+[-–]?\p{L}+$/u.test(v) || /[\\/(){}<>[\]]/.test(v) || /^[#@.]/.test(v)) return false // 300px, 12-stellig, paths, code
  if (/^[^\s@]+@[^\s@]+\.\p{L}{2,}$/u.test(v)) return false
  if (/^\p{L}+[-:=]\d{1,3}$/u.test(v)) return false // Schritt-3, min=8
  return /\d/.test(v) || /\p{L}[!$%^&+=~§?*#@]+[\p{L}\p{N}]/u.test(v) || /[\p{L}][!$%§#&*]+$/u.test(v)
}

const CLOSE = { '"': '"', "'": "'", '`': '`', '„': '“”"', '“': '”“', '”': '”', '»': '«', '«': '»', '‚': '‘’', '‘': '’', '›': '‹', '‹': '›' }
const SKIP = /(?:[ \t]|\*+|~~|__(?=\S)|<\/?[a-z]\w{0,9}(?: [^<>\n]{0,80})?>)*/iy
const LONE = /[ \t*_~.,;:!)"'“”»«`]*(?:\r?\n|$)/y

/** Matches a sticky pattern at a place. */
function at(re, text, i) {
  re.lastIndex = i
  return re.exec(text)
}

/** The value that starts at i on this line: a quoted text or one word. null when there is none. */
function valueAt(text, i, inTable) {
  let p = i + (at(SKIP, text, i)?.[0].length ?? 0)
  const close = CLOSE[text[p]]
  if (close) {
    const line = /^[^\r\n]*/.exec(text.slice(p + 1, p + 300))[0]
    const end = line.search(new RegExp(`[${close}]`))
    if (end >= 0) {
      const inner = line.slice(0, end)
      // `"Passwort: " + value`: the quote ends the name here, it does not open a value.
      if (!inner.trim() || /^\s|\s$/.test(inner)) return null
      return { start: p + 1, end: p + 1 + end, text: inner, quoted: true }
    }
    p++
  }
  let e = p
  while (e < text.length && e - p < 400) {
    const c = text[e]
    if (/[\s"`„“”»«]/.test(c) || (inTable && c === '|')) break
    if (c === '<' && /^<\/?[a-z]\w{0,9}\b[^<>\n]{0,80}>/i.test(text.slice(e, e + 100))) break
    // "password=abc,user=bob", "?token=abc&user=x": the next name starts here.
    if (e > p && /[,;&]/.test(c) && /^[,;&][\w."'-]{1,40}[=:]/.test(text.slice(e, e + 44))) break
    e++
  }
  const raw = text.slice(p, e)
  const v = trimEnd(raw)
  return v ? { start: p, end: p + v.length, text: v, quoted: false, after: e } : null
}

const CODE_VALUE = /(?:\d(?:[ -]?\d){2,11}|(?=[a-z]*\d)[a-z\d]{4,12})(?![\p{L}\p{N}]|[.,]\d|\s*(?:px|ms|%|€|stell|zeichen|digits?\b|characters?\b|mal\b))/iuy

/**
 * How a name goes on to its value. `sure` modes take any word that is not harmless, the others only what is quoted or
 * looks like a secret.
 */
const REST = String.raw`[^\n:=|.!?]{0,50}?`
const JOINS = [
  // Passwort: x / Kennwort = x / Passwort (neu): x / <td>Passwort</td><td>x</td>
  { re: /[ \t]*(?::=|[:：]|=(?![=>]))/y, sure: true },
  { re: /[ \t]*<\/t[dh]>\s*<t[dh][^<>\n]{0,80}>/iy, sure: true },
  { re: new RegExp(String.raw`[ \t]+(?:${FILLERS}[ \t]+)?(?:laute(?:t|n|te)|heißt|heisst)(?![\p{L}])(?:[ \t]+${FILLERS}){0,2}[ \t]*:?`, 'iuy'), sure: true },
  // Passwort für den Admin: x / Password for admin = x
  { re: new RegExp(String.raw`[ \t]+(?:für|fuer|for|von|vom|zum|zur|of|des|der)[ \t]${REST}(?::|=(?![=>])|\blaute(?:t|n)\b:?)`, 'iuy'), sure: true, far: true },
  { re: new RegExp(String.raw`(?:[ \t]${REST})?[ \t](?:ist|is|sind|are)(?:[ \t]+${FILLERS}){0,2}[ \t]*:`, 'iuy'), sure: true, far: true },
  { re: new RegExp(String.raw`(?:[ \t]${REST})?[ \t](?:ist|is|war|was|sind|are)\b(?:[ \t]+${FILLERS}){0,2}`, 'iuy'), quotes: true },
  { re: /[ \t]*(?:={2,3}|=>|->|→|⇒)|[ \t]+\|(?=[ \t])/y },
  { re: /[ \t]+[-–—][ \t]/y },
  // Passwort auf x geändert / password changed to x
  { re: /[ \t][^\n:=|.!?]{0,40}?(?:(?<=[ \t])(?:auf|zu|to|in|mit|with|als|as))(?=[ \t])/iuy },
  // Passwort geändert: x / password updated: x
  { re: new RegExp(String.raw`[ \t]${REST}:`, 'iuy') },
  { re: /[ \t]+/y },
]
const CLOSERS = /(?:["'`*~“”»«‹›]|_{1,2}(?![\p{L}\p{N}])|<\/?(?!t[dh]\b)[a-z]\w{0,9}>){0,8}/iuy
const PAREN = /[ \t]+\([^()\n]{0,40}\)/y
const NEXT_LINE = /[ \t*_~]*\r?\n(?:[ \t>]*\r?\n)?(?:[ \t]*(?:`{3,}|~{3,})[^\n`]{0,20}\n)?[ \t>]*(?:[-*+•][ \t]+)?/y

/** The ranges [start, end) to hide after a name that ends at i, on the line that begins at `from`. */
function rangesAfter(text, i, name, kind, { from, inTable }) {
  let p = i + (at(CLOSERS, text, i)?.[0].length ?? 0)
  const paren = at(PAREN, text, p)
  if (paren) {
    // "Passwort (x)": the brackets hold the value itself, or a remark before it.
    const inside = take(text, p + paren[0].indexOf('(') + 1, kind, {}, inTable)
    if (inside.length) return inside
  }
  if (paren) p += paren[0].length + (at(CLOSERS, text, p + paren[0].length)?.[0].length ?? 0)
  if (text[p] === undefined) return []

  // A heading "Passwort" over its value.
  if (text[p] === '\n' || text[p] === '\r') {
    const start = i - name.length
    if (start - from > 60 || !/^[\s#>*_\-•"'`]*[\p{L} -]{0,20}$/u.test(text.slice(from, start))) return []
    return nextLine(text, p, kind, false)
  }
  for (const join of JOINS) {
    const m = at(join.re, text, p)
    if (!m) continue
    const q = p + m[0].length
    const skipped = q + (at(SKIP, text, q)?.[0].length ?? 0)
    if (text[skipped] === '\n' || text[skipped] === '\r') return join.sure ? nextLine(text, skipped, kind, true) : []
    const found = take(text, q, kind, join, inTable, PLURAL.test(name))
    if (found.length) return found
    if (join.sure && !join.far) return []
  }
  return []
}

/** The value stands alone on the line below. */
function nextLine(text, p, kind, sure) {
  const m = at(NEXT_LINE, text, p)
  if (!m) return []
  const v = valueAt(text, p + m[0].length, false)
  if (!v || !at(LONE, text, v.end)) return []
  const code = /`/.test(m[0]) || text[v.start - 1] === '`'
  if (kind === 'code') return /^\d[\d -]{2,14}$/.test(v.text) ? [[v.start, v.end]] : []
  if (v.text.length < 3 || isHarmless(v.text, kind) || SENTENCE.has(lower(v.text))) return []
  return sure || code || looksSecret(v.text) ? [[v.start, v.end]] : []
}

function take(text, i, kind, join, inTable, plural) {
  if (kind === 'code') {
    const p = i + (at(SKIP, text, i)?.[0].length ?? 0) + (CLOSE[text[i + (at(SKIP, text, i)?.[0].length ?? 0)]] ? 1 : 0)
    const m = at(CODE_VALUE, text, p)
    if (!m) return []
    // Without a colon only what is written like a code: four digits or more ("PIN 4711", not "PIN 13").
    return join.sure || /^\d(?:[ -]?\d){3,}$/.test(m[0]) ? [[p, p + m[0].length]] : []
  }
  let v = valueAt(text, i, inTable)
  if (!v) return []
  if (kind === 'login') return logins(text, v, inTable)
  if (!join.sure) {
    if (v.text.length < 3 || isHarmless(v.text, kind)) return []
    if (v.quoted && kind === 'key' && /\s/.test(v.text)) return []
    if (v.quoted ? join.quotes || looksSecret(v.text) || (kind !== 'key' && !/[\\/]/.test(v.text) && /[ \t](?:auf|to)$/iu.test(text.slice(Math.max(0, i - 10), i))) || /(?:mit|with)(?:[ \t]\p{L}{1,12}){0,2}[ \t]$/iu.test(text.slice(Math.max(0, i - 80), i).replace(/\S+[ \t]*$/, '')) : looksSecret(v.text)) return [[v.start, v.end]]
    return []
  }
  if (kind === 'phrase' && !v.quoted && !SENTENCE.has(lower(v.text)) && !at(LONE, text, v.end)) {
    // Several words: all of them, up to the end of the line.
    const line = trimEnd(/^[^\r\n|]*/.exec(text.slice(v.start, v.start + 600))[0].trimEnd())
    if (/^•+$/.test(line)) return []
    if (/^[\p{L}\p{M}\p{N}•]+(?:[ -][\p{L}\p{M}\p{N}!$%&?#*]+){2,}$/u.test(line)) return [[v.start, v.start + line.length]]
  }
  // The first word, or after words a sentence begins with, one of the next that looks like a secret.
  for (let n = 0; n < 4 && v; n++) {
    const alone = !!at(LONE, text, v.end)
    const word = lower(v.text)
    if (n === 0 && v.text.length >= 3 && !isHarmless(v.text, kind) && !(SENTENCE.has(word) && !alone)) {
      if (isProse(v, kind, alone, join.far)) break
      if (!join.far || alone || v.quoted || looksSecret(v.text, 4)) return more(text, v, inTable, plural)
    } else if (n > 0 && !isHarmless(v.text, kind) && looksSecret(v.text)) return [[v.start, v.end]]
    if (alone || /[.!?]/.test(text[v.end] ?? '')) break
    v = valueAt(text, v.after ?? v.end + 1, inTable)
  }
  return []
}

/** "Token: Prüfung mit getMe": what follows a key's name is a sentence, not a key. */
function isProse(v, kind, alone, far) {
  if (v.quoted && v.text.split(/\s+/).length > 4 && v.text.split(/\s+/).some(w => SENTENCE.has(lower(w)))) return true
  if (kind !== 'key') return false
  if (v.quoted && /\s/.test(v.text)) return true
  if (far && !looksSecret(v.text)) return true
  return !alone && !v.quoted && v.text.length < 24 && /^\p{L}?[\p{Ll}\p{M}]+(?:-\p{L}?[\p{Ll}\p{M}]+)*$/u.test(v.text)
}

const PLURAL = /(?:rtern?|words|daten|data|credentials|keys|secrets)$/i

/** What still belongs to a hidden value: "max / hunter2", "Sommer 2024!", after a plural "eins, zwei". */
function more(text, v, inTable, plural) {
  const out = [[v.start, v.end]]
  let i = v.after ?? v.end
  for (let n = 0; n < 4 && !v.quoted; n++) {
    const end = out.at(-1)[1]
    const slash = at(plural ? /[ \t]*[/,][ \t]*/y : /[ \t]*\/[ \t]*/y, text, end)
    const next = valueAt(text, slash ? end + slash[0].length : i, inTable)
    if (!next || next.text.length < 2 || next.quoted) break
    if (!(slash && next.text.length > 2) && !looksSecret(next.text) && !/^\d{2,}[!?#$%&*]*$/.test(next.text)) break
    out.push([next.start, next.end])
    i = next.after ?? next.end
  }
  return out
}

/** "Zugangsdaten: max / hunter2", "credentials: max:hunter2": both; in a sentence only what looks like a secret. */
function logins(text, v, inTable) {
  const line = (inTable ? /^[^\r\n|]*/ : /^[^\r\n]*/).exec(text.slice(v.start, v.start + 300))[0]
  const pair = /^([^\s/,:|]{2,60})(\s*[/,:|]\s*|\s+)([^\s/,|]{3,120})\W*$/.exec(line)
  if (pair && !isHarmless(pair[1], 'word') && !isHarmless(pair[3], 'word') && !SENTENCE.has(lower(pair[1])) && (pair[2].trim() || looksSecret(pair[3]))) {
    return [[v.start, v.start + trimEnd(line).length]]
  }
  const out = []
  for (const m of line.matchAll(/[^\s"'`„“”|]+/g)) {
    const w = trimEnd(m[0])
    if (!isHarmless(w, 'word') && looksSecret(w)) out.push([v.start + m.index, v.start + m.index + w.length])
  }
  return out
}

function hideNamed(text) {
  let out = ''
  let last = 0
  let count = 0
  let from = 0 // where the line of the name begins
  let nl = text.indexOf('\n')
  let bar = -1 // that line, when it is a row of a table
  for (const m of text.matchAll(NAME_RE)) {
    const end = m.index + m[0].length
    while (nl >= 0 && nl < m.index) {
      from = nl + 1
      nl = text.indexOf('\n', from)
    }
    if (end < last) continue
    const before = text[m.index - 1] ?? ''
    if (NEEDS_START.test(m[0]) && /[\p{L}\p{N}]/u.test(before)) continue
    if (/^[ \t>]*\|/.test(text.slice(from, from + 40))) bar = from
    for (const [a, b] of rangesAfter(text, end, m[0], kindOf(m.groups), { from, inTable: bar === from })) {
      if (a < last || b <= a || /^•+$/.test(text.slice(a, b))) continue
      out += text.slice(last, a) + MASK
      last = b
      count++
    }
  }
  return { text: count ? out + text.slice(last) : text, count }
}

// ---- tables ------------------------------------------------------------------------------------------------------

const RULE_ROW = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/

/** A cell without its Markdown: "**Passwort:**" → "Passwort". */
function cellText(cell) {
  return cell.replace(/<\/?[a-z]\w{0,9}(?: [^<>]{0,80})?>/gi, '').replace(/^[\s*_~`"'„“»«]+|[\s*_~`"'“”»«:]+$/g, '').replace(/\s*\([^()]{0,40}\)$/, '').replace(/[\s*_~`:]+$/, '')
}

/** The kind of secret a cell names, or null. */
function cellKind(cell) {
  const s = cellText(cell).replace(/^[^\p{L}\p{N}]+/u, '') // "🔑 Passwort"
  if (!s || s.length > 90 || /^\s*'/.test(cell)) return null
  const m = NAME_CELL.exec(s)
  if (!m) return null
  const kind = kindOf(m.groups)
  const name = m.groups[kind]
  if (kind === 'code' || /^pw$/i.test(name)) {
    const at = s.toLowerCase().indexOf(name.toLowerCase())
    if (at > 0 && NEEDS_START.test(name) && /[\p{L}\p{N}]/u.test(s[at - 1])) return null
  }
  return kind
}

/** The cell with its secret hidden, or the same cell. `strict`: only what looks like a secret by itself. */
function hideCell(cell, kind, strict = false) {
  const s = cellText(cell)
  if (!s || isHarmless(s, kind)) return cell
  const whole = () => `${/^\s*/.exec(cell)[0]}${MASK}${/\s*$/.exec(cell)[0]}`
  if (kind === 'code') return /^\d[\d -]{2,14}$/.test(s) || (/\d/.test(s) && /^[a-z\d-]{4,12}$/i.test(s) && !strict) ? whole() : cell
  if (!/\s/.test(s)) return (strict ? looksSecret(s) : s.length >= 3) ? whole() : cell
  if (strict) return cell
  if (kind === 'phrase' || /^\s*`[^`]+`\s*$/.test(cell)) return whole()
  if (kind === 'login' && /^\S+\s*[/,:]\s*\S+$/.test(s)) return whole()
  return cell.replace(/[^\s"'`„“”]+/g, w => {
    const v = trimEnd(w)
    return !isHarmless(v, kind) && looksSecret(v) ? MASK + w.slice(v.length) : w
  })
}

/** Splits a row at its bars; a masked one (\|) belongs to the cell. */
const cellsOf = line => line.split(/(?<!\\)\|/)

function hideTables(text) {
  if (!text.includes('|')) return { text, count: 0 }
  const lines = text.split('\n')
  let count = 0
  for (let i = 0; i < lines.length; i++) {
    if (!isRow(lines[i])) continue
    let end = i
    while (end + 1 < lines.length && isRow(lines[end + 1])) end++
    if (lines.slice(i, end + 1).some(line => ANY_NAME_RE.test(line))) count += hideTable(lines, i, end)
    i = end
  }
  return { text: count ? lines.join('\n') : text, count }
}

const isRow = line => line.length < 20_000 && /(?<!\\)\|/.test(line)

function hideTable(lines, from, to) {
  let count = 0
  // Bars alone make no table: `'token' | 'none'` is code, `a || b` a command.
  if (!lines.slice(from, to + 1).some(line => RULE_ROW.test(line) || /^[ \t>]*\|.*\|\s*$/.test(line))) return 0
  const rows = []
  for (let i = from; i <= to; i++) rows.push({ i, rule: RULE_ROW.test(lines[i]), cells: cellsOf(lines[i]) })
  const headed = rows.length > 1 && rows[1].rule
  const write = (row, c, cell) => {
    if (cell === row.cells[c]) return
    row.cells[c] = cell
    row.changed = true
    count++
  }
  // The kinds first: hiding a cell must not change what its neighbours are.
  for (const row of rows) row.kinds = row.rule ? [] : row.cells.map(cellKind)
  const head = rows[0].kinds
  const valueColumn = headed ? rows[0].cells.findIndex(x => /^(?:wert|value|inhalt)$/i.test(cellText(x))) : -1
  const lastCell = rows[0].cells.findLastIndex(x => cellText(x))
  rows.forEach((row, r) => {
    if (row.rule) return
    row.kinds.forEach((kind, c) => {
      if (!kind) return
      let n = c + 1
      while (n < row.cells.length && !cellText(row.cells[n])) n++
      if (n >= row.cells.length) return
      // In a head row the neighbour is the next head, unless it looks like a secret itself.
      if (r === 0 && headed) {
        if (row.kinds[n]) return
        write(row, n, hideCell(row.cells[n], kind, true))
      } else {
        // "Name | Beschreibung | Wert": the value stands below its head, else beside the name. The other cells of the
        // row are hidden only when they look like a secret.
        const place = valueColumn > c ? valueColumn : n
        for (let k = n; k < row.cells.length; k++) if (!row.kinds[k]) write(row, k, hideCell(row.cells[k], kind, k !== place))
      }
      // Its value stood beside it, so this name heads no column.
      if (r === 0 && row.cells[n].includes(MASK)) head[c] = null
    })
    // "Token" over a column is as often a count or the name of a design token, so there only what looks like one.
    if (r > 0) head.forEach((kind, c) => {
      if (kind && c < row.cells.length && !row.kinds[c]) write(row, c, hideCell(row.cells[c], kind, kind === 'key' || (!headed && c < lastCell)))
    })
  })
  for (const row of rows) if (row.changed) lines[row.i] = row.cells.join('|')
  return count
}

// ---- public ------------------------------------------------------------------------------------------------------

/**
 * Hides secrets in agent text before it leaves the PC (plan 8.7). Errs on the side of hiding: a false positive only
 * masks a word (and makes an approval card deny-only), a false negative leaks a key.
 * @param {unknown} input
 * @returns {{ text: string, redacted: boolean }}
 */
export function redactSecrets(input) {
  const text = typeof input === 'string' ? input : input === null || input === undefined ? '' : String(input)
  const shown = hide(text)
  // "Pass\u00adwort: x" reads as "Passwort: x" on the phone. The signs themselves stay: an approval warns of them.
  const bare = text.replace(UNSEEN, '')
  if (bare === text) return { text: shown.text, redacted: shown.redacted }
  const seen = hide(bare)
  return seen.count > shown.count ? { text: seen.text, redacted: true } : { text: shown.text, redacted: shown.redacted }
}

const UNSEEN = /[\u00ad\u200b\u200c\u2060\ufeff]|(?<=\p{L})\u200d(?=\p{L})/gu

function hide(text) {
  let out = text
  let count = 0
  for (const [re, replace] of RULES) {
    out = out.replace(re, (...args) => {
      const match = args[0]
      const groups = args.slice(1, -2)
      const r = replace(match, groups)
      if (r !== match) count++
      return r
    })
  }
  for (const pass of [hideTables, hideNamed]) {
    const r = pass(out)
    out = r.text
    count += r.count
  }
  return { text: out, redacted: count > 0, count }
}

/** redactSecrets() that never throws: when it fails there is no text, and it counts as redacted. */
export function safeRedact(value) {
  try {
    return redactSecrets(value)
  } catch {
    return { text: '', redacted: true }
  }
}

/** Short text that is shown as it is (a title, a task, a quoted answer), secrets hidden; '' when that fails. */
export function publicText(value) {
  return value === null || value === undefined || value === '' ? '' : safeRedact(value).text
}

/**
 * A name for a picture (a file, a folder, a limit), or null when it holds a secret or nothing at all: a row that reads
 * "••••" helps nobody, so it is left out.
 */
export function safeLabel(value) {
  const { text, redacted } = safeRedact(value)
  return (!redacted && text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()) || null
}

/**
 * What a closed card may say was answered. The answer to "Wie lautet das Passwort?" is the password, and nothing in
 * it says so: it is left out, unless it is one of the answers the card offered.
 * @param {{ header?: string, question?: string, options?: { label?: string, value?: string }[] }[]|unknown} questions
 * @param {unknown} answer
 * @returns {string|null}
 */
export function shownAnswer(questions, answer) {
  if (answer === null || answer === undefined || answer === '') return null
  const list = (Array.isArray(questions) ? questions : []).filter(Boolean)
  const asks = list.some(q => [q.header, q.question].some(text => {
    for (const m of String(text ?? '').slice(0, 4000).matchAll(NAME_RE)) {
      if (NEEDS_START.test(m[0]) && /[\p{L}\p{N}]/u.test(String(text)[m.index - 1] ?? '')) continue
      // "Wie viele Token?" asks for a number.
      if (!/^(?:tokens?|secrets?)$/i.test(m[0]) || String(answer).split(/[\s,]+/).some(w => looksSecret(w))) return true
    }
    return false
  }))
  const offered = list.flatMap(q => (Array.isArray(q.options) ? q.options : []).flatMap(o => [o?.label, o?.value])).filter(Boolean).map(String)
  return asks && !offered.includes(String(answer)) ? null : publicText(answer) || null
}
