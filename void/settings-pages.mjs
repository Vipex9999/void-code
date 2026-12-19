// The settings group "Void Code" (V7): its pages, their labels and sidebar icons, and the search entries. Read by
// apply-source.mjs, which writes them into T3 Code's settings files, and by add-texts.mjs, which gives each label and
// search term its German (void/i18n/de.json). Extension names are added to their search entry by apply-source.
export const VOID_GROUP = 'Void Code'

export const VOID_PAGES = [
  { path: 'extensions', label: 'Extensions', icon: 'PuzzleIcon' },
  { path: 'computer-use', label: 'Computer Use', icon: 'MousePointerIcon' },
  { path: 'telegram', label: 'Telegram Remote', icon: 'SendIcon' },
  { path: 'token-optimizer', label: 'Token Optimizer', icon: 'GaugeIcon' },
  { path: 'void-about', label: 'About Void Code', icon: 'InfoIcon' },
]

export const VOID_SEARCH = [
  { id: 'extensions', page: 'extensions', title: 'Extensions', terms: ['plugins add-ons features'] },
  { id: 'computer-use', page: 'computer-use', title: 'Computer Use', terms: ['screen mouse keyboard control apps'] },
  { id: 'telegram', page: 'telegram', title: 'Telegram Remote', terms: ['phone mobile bot messages remote'] },
  { id: 'token-optimizer', page: 'token-optimizer', title: 'Token Optimizer', terms: ['tokens context cache limits bar savings'] },
  { id: 'void-about', page: 'void-about', title: 'About Void Code', terms: ["version licenses source code what's new"] },
  { id: 'void-usage-data', page: 'void-about', title: 'Send usage data', terms: ['telemetry analytics privacy statistics'] },
]

/** Every text these hand to msg(), for add-texts.mjs. */
export const voidSettingsTexts = () => [
  VOID_GROUP,
  ...VOID_PAGES.map(page => page.label),
  ...VOID_SEARCH.flatMap(item => [item.title, ...item.terms]),
]
