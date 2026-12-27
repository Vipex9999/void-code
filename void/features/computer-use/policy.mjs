// What the model may do in which app. Pure functions, no I/O, so the rules can be tested on their own.
//
// Every app gets one tier:
//   deny   never usable (Void Code itself, sign-in and UAC prompts, on-screen keyboards, password managers,
//          streaming, music, e-book and torrent apps)
//   read   only seen in screenshots (remote desktops and virtual machines, trading and crypto apps, other AI
//          agents): too risky to click in
//   click  seen, scrolled and left-clicked, nothing typed (terminals, code editors, Explorer, Task Manager):
//          typing there would run commands outside the agent's own, reviewed shell
//   full   everything else, browsers included (the user wants to be guided through websites; the approval card
//          warns that pages can carry false instructions, and the model never types passwords or pays)
// The check runs before every action, against the app in front and the app under the target point.
// Below: the buttons a batch never presses (delete, send, pay, publish), whatever the tier.

import { INVISIBLE } from './targets.mjs'

const set = list => new Set(list.map(s => s.toLowerCase()))

const DENY_EXE = set([
  'void code.exe', 't3code.exe', 'voidcomputer.exe',
  'osk.exe', 'tabtip.exe', 'textinputhost.exe', 'consent.exe', 'logonui.exe', 'credentialuibroker.exe', 'lockapp.exe',
  'spotify.exe', 'applemusic.exe', 'appletv.exe', 'itunes.exe', 'amazon music.exe', 'deezer.exe', 'tidal.exe',
  'netflix.exe', 'disneyplus.exe', 'primevideo.exe', 'kindle.exe', 'audible.exe',
  'qbittorrent.exe', 'utorrent.exe', 'bittorrent.exe', 'deluge.exe', 'transmission-qt.exe', 'tixati.exe', 'vuze.exe', 'frostwire.exe',
  '1password.exe', 'keepass.exe', 'keepassxc.exe', 'bitwarden.exe', 'dashlane.exe', 'lastpass.exe', 'enpass.exe', 'proton pass.exe', 'nordpass.exe',
])
// T3 Code next to Void Code, in any of its editions ("T3 Code (Beta).exe", "T3 Code (Nightly).exe"): its window can
// approve what its own agents want to do.
const T3_EXE = /^t3 code\b.*\.exe$/
const DENY_NAME = /\b(t3 code|netflix|disney\+|prime video|apple (music|tv)|spotify|deezer|tidal|kindle|audible|crunchyroll|torrent|1password|bitwarden|keepass|lastpass|dashlane|password manager|on-screen keyboard|bildschirmtastatur)\b/i

const BROWSER_EXE = set([
  'chrome.exe', 'msedge.exe', 'brave.exe', 'firefox.exe', 'opera.exe', 'vivaldi.exe', 'arc.exe', 'iexplore.exe',
  'waterfox.exe', 'librewolf.exe', 'zen.exe', 'thorium.exe', 'chromium.exe', 'floorp.exe', 'comet.exe', 'dia.exe', 'browser.exe',
])

const READ_EXE = set([
  // remote desktops and virtual machines
  'mstsc.exe', 'msrdc.exe', 'vmconnect.exe', 'virtualboxvm.exe', 'virtualbox.exe', 'vmware.exe', 'vmplayer.exe',
  'anydesk.exe', 'teamviewer.exe', 'parsecd.exe', 'rustdesk.exe', 'remotedesktopmanager.exe', 'windowssandboxclient.exe', 'remoting_desktop.exe',
  // trading and crypto
  'terminal64.exe', 'terminal.exe', 'tradingview.exe', 'binance.exe', 'exodus.exe', 'ledger live.exe', 'electrum.exe',
  'tws.exe', 'thinkorswim.exe', 'ninjatrader.exe', 'ctrader.exe', 'trezor suite.exe',
  // other AI agents
  'claude.exe', 'chatgpt.exe', 'codex.exe', 'perplexity.exe', 'opencode.exe', 'copilot.exe',
])
const READ_NAME = /\b(trading|trader|broker|crypto|wallet|remote desktop|teamviewer|anydesk|virtual ?box|vmware|virtual machine|hyper-v)\b/i

const CLICK_EXE = set([
  // terminals
  'windowsterminal.exe', 'wt.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe', 'conhost.exe', 'openconsole.exe', 'alacritty.exe',
  'wezterm-gui.exe', 'mintty.exe', 'hyper.exe', 'tabby.exe', 'warp.exe', 'putty.exe', 'mobaxterm.exe', 'termius.exe',
  'git-bash.exe', 'bash.exe', 'wsl.exe', 'wslhost.exe', 'ubuntu.exe',
  // code editors
  'code.exe', 'code - insiders.exe', 'cursor.exe', 'windsurf.exe', 'devenv.exe', 'idea64.exe', 'idea.exe', 'pycharm64.exe',
  'webstorm64.exe', 'phpstorm64.exe', 'rider64.exe', 'clion64.exe', 'goland64.exe', 'rustrover64.exe', 'datagrip64.exe',
  'rubymine64.exe', 'studio64.exe', 'fleet.exe', 'zed.exe', 'sublime_text.exe', 'eclipse.exe', 'netbeans64.exe', 'trae.exe',
  'kiro.exe', 'positron.exe', 'antigravity.exe', 'unity.exe', 'godot.exe',
  // system tools
  'explorer.exe', 'taskmgr.exe', 'regedit.exe', 'mmc.exe', 'procexp64.exe', 'procexp.exe', 'resmon.exe', 'perfmon.exe',
])
// Console windows are terminals whatever program runs in them.
const CLICK_CLASS = set(['ConsoleWindowClass', 'CASCADIA_HOSTING_WINDOW_CLASS', 'PseudoConsoleWindow'])

export const TIERS = ['deny', 'read', 'click', 'full']

/** The tier of an app or window: { exe, name, description, cls }. */
export function tierOf(app) {
  const exe = String(app?.exe ?? '').toLowerCase()
  // Window titles are left out on purpose: they show content ("Netflix – Brave"), not the app.
  const names = [app?.name, app?.description].filter(Boolean).join(' ')
  if (DENY_EXE.has(exe) || T3_EXE.test(exe) || (names && DENY_NAME.test(names))) return 'deny'
  if (app?.cls && CLICK_CLASS.has(String(app.cls).toLowerCase())) return 'click'
  if (READ_EXE.has(exe)) return 'read'
  if (CLICK_EXE.has(exe)) return 'click'
  if (BROWSER_EXE.has(exe)) return 'full'
  if (names && READ_NAME.test(names)) return 'read'
  return 'full'
}

// Start menu entries that are a part of Windows rather than a file: their app id names the program.
const APP_ID_EXE = { 'microsoft.windows.explorer': 'explorer.exe', 'microsoft.windowsterminal_8wekyb3d8bbwe!app': 'windowsterminal.exe' }

/** The program behind a Start menu app id, when the id itself does not say it. */
export function exeForAppId(id) {
  return APP_ID_EXE[String(id ?? '').toLowerCase()] ?? null
}

/**
 * Why an app is risky to hand over, for the approval card: 'runs-anything' for apps that can open, change or delete
 * any file or run other programs (Explorer, terminals, editors, system tools), 'web' for browsers (pages can carry
 * false instructions). Null for everything else.
 */
export function riskOf(app) {
  const exe = String(app?.exe ?? '').toLowerCase()
  if (app?.cls && CLICK_CLASS.has(String(app.cls).toLowerCase())) return 'runs-anything'
  if (CLICK_EXE.has(exe)) return 'runs-anything'
  return BROWSER_EXE.has(exe) ? 'web' : null
}

/** What each action needs at least. */
export const NEEDS = {
  move: 'read', // pointer only
  click: 'click', // a plain left click (also double and triple)
  scroll: 'click',
  'click-other': 'full', // right, middle, or with held keys
  press: 'full', // mouse button down or up on its own
  drag: 'full',
  keys: 'full', // type, key, hold_key
}

export const allows = (tier, kind) => TIERS.indexOf(tier) >= TIERS.indexOf(NEEDS[kind] ?? 'full') && tier !== 'deny'

/** Plain words for the model when a tier blocks an action. */
export function tierHint(tier) {
  if (tier === 'deny') return 'This app can never be used with computer use.'
  if (tier === 'read') return 'This app is granted for viewing only (screenshots); remote desktops, trading apps and other AI agents are off limits for input.'
  if (tier === 'click') return 'This app is granted for viewing, scrolling and plain left clicks only. No typing, keys, right clicks or dragging; for shell commands use your own shell tool.'
  return ''
}

// ---- keys ----

// Every name the engine knows for a modifier (VoidComputer.cs, BuildKeys): one that is missing here gets past the rules below.
const MOD = {
  ctrl: 'ctrl', control: 'ctrl', ctl: 'ctrl', control_l: 'ctrl', ctrl_l: 'ctrl', shift: 'shift', shift_l: 'shift',
  alt: 'alt', option: 'alt', alt_l: 'alt', menu_alt: 'alt',
  super: 'win', win: 'win', windows: 'win', cmd: 'win', command: 'win', meta: 'win', super_l: 'win', meta_l: 'win',
}

/** "Ctrl+Shift+T" -> ["ctrl", "shift", "t"]: modifiers named one way, lower case. */
export function normalizeCombo(combo) {
  const text = String(combo ?? '').trim()
  if (text === '+') return ['+']
  return text.split('+').map(p => p.trim().toLowerCase()).filter(Boolean).map(p => MOD[p] ?? p)
}

/** Combos that act on Windows itself, not the app in front. They need their own grant. */
export function isSystemCombo(combo) {
  const keys = normalizeCombo(combo)
  const has = k => keys.includes(k)
  if (has('win')) return true
  if (has('alt') && (has('tab') || has('esc') || has('escape') || has('f4') || has('space'))) return true
  if (has('ctrl') && (has('esc') || has('escape')) && keys.length === 2) return true
  if (has('ctrl') && has('shift') && (has('esc') || has('escape'))) return true
  if (has('ctrl') && has('alt') && (has('delete') || has('del'))) return true
  return false
}

export const pressesEscape = combo => normalizeCombo(combo).some(k => k === 'esc' || k === 'escape')

const MODIFIERS = ['ctrl', 'shift', 'alt', 'win']

/** Only keys that do nothing by themselves, for holding them during a click. */
export const onlyModifiers = combo => normalizeCombo(combo).every(k => MODIFIERS.includes(k))

/** Tab together with other keys: they would go to whatever Tab leads to. */
export const leadsAndPresses = combo => {
  const main = normalizeCombo(combo).filter(k => !MODIFIERS.includes(k))
  return main.length > 1 && main.includes('tab')
}

const LEADS_ON = /^(tab|return|enter|kp_enter|esc|escape|backspace|delete|del|home|end|insert|ins|caps_?lock|(page_?|arrow_?)?(up|down|left|right)|prior|next|f\d{1,2}|shift)$/

/** Whether a combo can put something into a field: characters and pasting. Everything not known to be harmless does. */
export function entersText(combo) {
  const keys = normalizeCombo(combo)
  const has = k => keys.includes(k)
  const main = keys.filter(k => !MODIFIERS.includes(k))
  if (has('win')) return main.includes('v')
  if (has('ctrl') && !has('alt')) return main.includes('v')
  if (has('alt') && !has('ctrl')) return false
  if (has('shift') && main.some(k => k === 'insert' || k === 'ins')) return true
  return main.some(k => !LEADS_ON.test(k))
}

/** Whether a combo presses the button that has the keyboard. */
export const pressesFocused = combo => {
  const keys = normalizeCombo(combo)
  return !keys.some(k => ['ctrl', 'alt', 'win'].includes(k)) && keys.some(k => ['return', 'enter', 'kp_enter', 'space', ' '].includes(k))
}

// ---- buttons a batch stops before ----

// Words on buttons that delete, send, buy, pay or publish, in German and English. Whole words: "Send" but not "Sender",
// "Löschen" but not "Gelöscht". A word too many costs one more call, a word too few a mail that is gone.
const SENSITIVE = [
  // delete
  'delete', 'remove', 'erase', 'wipe', 'uninstall', 'discard', 'shred', 'move to (the )?(trash|bin|recycle bin)', 'empty (the )?(trash|bin|recycle bin)', 'factory reset', "don['’]?t save", 'do not save',
  'löschen', 'lösche', 'entfernen', 'entferne', 'deinstallieren', 'verwerfen', 'vernichten', '(in den )?papierkorb (verschieben|leeren)', 'in den papierkorb', 'zurücksetzen', 'nicht speichern',
  // send
  'send', 'submit', 'senden', 'sende', 'absenden', 'abschicken', 'verschicken', 'versenden', 'schicken', 'einreichen', 'übermitteln',
  // buy and pay
  'buy', 'purchase', 'pay', 'place (your |my |the )?order', 'order now', 'check ?out', 'subscribe', 'donate', 'bid', 'transfer', 'withdraw', 'send money', 'confirm (and pay|payment|order|purchase)',
  'kaufen', 'kauf', 'bestellen', 'bestellung (abschließen|aufgeben|absenden|bestätigen)', 'bezahlen', 'zahlen', 'zahlung', 'kostenpflichtig', 'zahlungspflichtig', 'zur kasse', 'abonnieren', 'abo abschließen', 'buchen', 'spenden', 'überweisen', 'überweisung', 'bieten', 'auszahlen',
  // publish
  'publish', 'post', 'tweet', 'go live', 'deploy', 'merge', 'veröffentlichen', 'veröffentliche', 'posten', 'freigeben', 'live schalten',
]
const SENSITIVE_NAME = new RegExp(`(?<![\\p{L}\\p{N}])(${SENSITIVE.join('|')})(?![\\p{L}\\p{N}])`, 'iu')
// "Order" and "Bestellung" are also what lists are sorted by: only alone on a button they place one.
const SENSITIVE_ALONE = /^(order|bestellung|yes, delete.*|ja, löschen.*)$/iu
// Something to press, whatever it says. The name of a field or a window is that of its content; anything else (rows, plain
// text, groups) can be a button of a web page, but then its text is short.
const PRESSED = new Set(['button', 'link', 'menuitem', 'image', 'custom', 'checkbox', 'radio', 'tab'])
const NEVER_PRESSED = new Set(['textbox', 'document', 'combobox', 'slider', 'spinbutton', 'window', 'titlebar', 'scrollbar', 'thumb', 'progressbar'])
const SHORT_NAME = 40

/** A button (role, name) that deletes, sends, buys, pays or publishes: a batch ends before it. */
export function isSensitive(element) {
  const role = String(element?.role ?? '')
  const name = String(element?.name ?? '').normalize('NFKC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim()
  if (!name || NEVER_PRESSED.has(role) || (!PRESSED.has(role) && name.length > SHORT_NAME)) return false
  return SENSITIVE_NAME.test(name) || SENSITIVE_ALONE.test(name)
}

// ---- screenshots ----

export const MAX_EDGE = 1568
export const MAX_TILES = 1568
const TILE = 28

/** The size a screenshot is scaled to: long side at most 1568 px and at most 1568 tiles of 28×28 px. */
export function screenshotSize(width, height) {
  let scale = Math.min(1, MAX_EDGE / Math.max(width, height), Math.sqrt((MAX_TILES * TILE * TILE) / (width * height)))
  let w = Math.max(1, Math.floor(width * scale))
  let h = Math.max(1, Math.floor(height * scale))
  while (Math.ceil(w / TILE) * Math.ceil(h / TILE) > MAX_TILES && w > TILE) {
    w -= 1
    h = Math.max(1, Math.floor((w * height) / width))
  }
  return { width: w, height: h }
}

// ---- matching app names ----

const norm = s => String(s ?? '').toLowerCase().replace(/\.exe$/, '').replace(/[^a-z0-9äöüß+]+/g, ' ').trim()

/** How well a name the model wrote matches an app: 3 exact, 2 starts with, 1 contains, 0 not at all. */
export function nameScore(wanted, app) {
  const w = norm(wanted)
  if (!w) return 0
  let best = 0
  for (const candidate of [app?.name, app?.alias, app?.description, app?.exe]) {
    const c = norm(candidate)
    if (!c) continue
    if (c === w) return 3
    if (c.startsWith(w) || w.startsWith(c)) best = Math.max(best, 2)
    else if (c.includes(w) || (w.length > 3 && w.includes(c) && c.length > 3)) best = Math.max(best, 1)
  }
  return best
}

/**
 * A second, language-independent name from a Start menu app id: "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App"
 * gives "Notepad" (the German Start menu calls it "Editor"), "C:\…\notepad++.exe" gives "notepad++".
 */
export function appAlias(id) {
  const text = String(id ?? '')
  if (/\.exe$/i.test(text)) return text.split(/[\\/]/).pop().replace(/\.exe$/i, '')
  const pkg = text.split('!')[0].split('_')[0]
  if (!pkg.includes('.')) return null
  return pkg.split('.').pop().replace(/^Windows(?=[A-Z])/, '') || null
}

// ---- windows that are part of Windows itself ----

const SHELL_CLASSES = set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'NotifyIconOverflowWindow', 'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow', 'TopLevelWindowForOverflowXamlIsland'])

/** The desktop, the taskbar and system popups: never hidden. Clicks there need Explorer granted. */
export const isShellWindow = w => SHELL_CLASSES.has(String(w?.cls ?? w?.class ?? '').toLowerCase())

// Browsers and apps made with their technology say what is in a page only some time after somebody asked first.
const LATE_CLASSES = /^(Chrome_WidgetWin_\d+|MozillaWindowClass|MozillaDialogClass)$/i
export const namesPartsLate = w => LATE_CLASSES.test(String(w?.class ?? ''))

/** Void Code's own overlay windows carry this title; they are never hidden and never block a click. */
export const OVERLAY_TITLE = 'Void Code Computer Use'
