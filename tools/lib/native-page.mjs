// What tools/native-windows.mjs looks for and does inside Void Code's window: expressions that run in the page, so none
// of them uses anything from around it. Every name a user sees stands here in both languages.
const names = (...labels) => labels.map(label => `[aria-label=${JSON.stringify(label)}]`).join(', ')
const all = selector => `[...document.querySelectorAll(${JSON.stringify(selector)})]`

export const COMPOSER = `document.querySelector('[data-testid="composer-editor"]')`
export const TERMINAL_BUTTON = `document.querySelector(${JSON.stringify(names('Toggle terminal drawer', 'Terminalbereich umschalten'))})`
export const TERMINAL = `document.querySelector('[data-thread-terminal-drawer]')`
export const TERMINAL_INPUT = `${TERMINAL}?.querySelector('textarea')`
// The button names its shortcut in brackets.
export const TERMINAL_CLOSE = `${all('[data-thread-terminal-drawer] button[aria-label]')}.find(b => /^(Close Terminal|Terminal schließen)( \\(|$)/.test(b.getAttribute('aria-label')))`
export const TRAY_SWITCH = `document.querySelector(${JSON.stringify(names('Keep running in tray', 'Im Infobereich weiterlaufen').replaceAll('[aria-label', '[role=switch][aria-label'))})`
export const COPY_FILE = { de: 'Datei kopieren', en: 'Copy file' }
export const QUIT = { de: 'Void Code beenden', en: 'Quit Void Code' }

/** Whether something is there and shown. */
export const shown = element => `(e => Boolean(e && e.getClientRects().length))(${element})`
export const click = element => `(e => { e?.click(); return Boolean(e) })(${element})`
export const focus = element => `(e => { e?.focus(); return Boolean(e) && document.activeElement === e })(${element})`
/** The middle of an element in the window; null while it is missing or still scrolls into view. */
export const middleOf = element => `(e => {
  if (!e) return null
  e.scrollIntoView({ block: 'center' })
  const r = e.getClientRects()[0]
  return r && r.width > 0 && r.top >= 0 && r.bottom <= innerHeight ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null
})(${element})`

/** The links to files in the thread, a named one and a path in code alike: where each leads and what it says. */
const links = all('.chat-markdown a[data-markdown-copy]')
export const FILE_LINKS = `${links}.map(a => ({ href: a.getAttribute('href'), text: a.textContent.trim() }))`
/** The link whose text is this name. */
export const fileLink = text => `${links}.find(a => a.textContent.trim() === ${JSON.stringify(text)})`
/** What the file panel on the right shows: the path above the file. */
export const OPEN_FILE = `(document.querySelector('[data-file-breadcrumbs]')?.textContent ?? null)`

/** Whether the panel shows this text; the file itself stands in shadow roots. */
export const panelShows = text => `(function has(node) {
  if (!node) return false
  if ((node.textContent ?? '').includes(${JSON.stringify(text)})) return true
  return [...node.querySelectorAll('*')].some(e => e.shadowRoot && has(e.shadowRoot))
})(document.querySelector('[data-right-panel-surface-content]'))`

export const threadRow = title => `${all('li[data-thread-item]')}.find(e => e.textContent.includes(${JSON.stringify(title)}))`
export const openThread = title => `(e => { (e?.querySelector('a,button,[role=button]') ?? e)?.click(); return Boolean(e) })(${threadRow(title)})`
/** The model a new thread starts with, as the composer names it. */
export const MODEL_LABEL = `(document.querySelector('[data-chat-provider-model-picker-label]')?.innerText ?? null)`
/** Closes "New in Void Code", which a new version shows once over everything else. */
export const CLOSE_NEWS = `(b => { b?.click(); return Boolean(b) })([...document.querySelectorAll('[role=dialog] button')].find(b => ['Got it', 'Verstanden'].includes(b.textContent.trim())))`
export const SWITCH_ON = `(e => e ? e.getAttribute('aria-checked') === 'true' : null)(${TRAY_SWITCH})`
