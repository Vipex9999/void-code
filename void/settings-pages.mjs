// Void Code's own settings pages: their labels and symbols, and the search entries. Read by settings-source.mjs, which
// writes them into T3 Code's settings files, and by add-texts.mjs, which gives each label and search term its German
// (void/i18n/de.json). Where a page stands in the menu is data too, for T3 Code's pages as well: VOID_AREAS in
// void/web/…/settings/void/voidSettingsPlaces.ts.

/**
 * One line per page of ours.
 * feature: the folder in void/features whose switch and settings the page holds (void/tests/settings-pages.test.mjs:
 *   every feature with a switch has exactly one page).
 * scoped: the page has T3 Code's choice of projects and environments; the others act on this computer only.
 */
export const VOID_PAGES = [
  { path: 'typography', label: 'Fonts', icon: 'TypeIcon' },
  { path: 'sidebar', label: 'Sidebar', icon: 'PanelLeftIcon' },
  { path: 'models', label: 'Model & permissions', icon: 'SlidersHorizontalIcon', scoped: true },
  { path: 'skills', label: 'Skills & plugins', icon: 'BookOpenIcon' },
  { path: 'computer-use', label: 'Computer Use', icon: 'MousePointerIcon', feature: 'computer-use' },
  { path: 'telegram', label: 'Telegram Remote', icon: 'SendIcon', feature: 'telegram' },
  { path: 'cloud-sync', label: 'Cloud Sync', icon: 'CloudIcon', feature: 'cloud-sync' },
  { path: 'token-optimizer', label: 'Token Optimizer', icon: 'GaugeIcon', feature: 'token-optimizer' },
  { path: 'void-about', label: 'About Void Code', icon: 'InfoIcon' },
]

// Whoever looks for all of Void Code's own features by the old word finds them one below the other.
const FEATURE_TERMS = 'extensions add-ons features'

/** The id is also the id of the section on the page, so a search hit jumps there and lights it up. */
export const VOID_SEARCH = [
  { id: 'skills', page: 'skills', title: 'Skills & plugins', terms: ['skills plugins library abilities discover install', FEATURE_TERMS] },
  { id: 'computer-use', page: 'computer-use', title: 'Computer Use', terms: ['screen mouse keyboard control apps', FEATURE_TERMS] },
  { id: 'telegram', page: 'telegram', title: 'Telegram Remote', terms: ['phone mobile bot messages remote quiet hours night notifications', FEATURE_TERMS] },
  { id: 'cloud-sync', page: 'cloud-sync', title: 'Cloud Sync', terms: ['sync synchronize second pc other computer laptop onedrive google drive dropbox icloud nextcloud webdav', 'backup back up save restore move threads chats', FEATURE_TERMS] },
  { id: 'token-optimizer', page: 'token-optimizer', title: 'Token Optimizer', terms: ['tokens context cache limits bar savings', FEATURE_TERMS] },
  { id: 'void-thread-card-limits', page: 'token-optimizer', title: 'Limits in the card beside the chat', terms: ['usage quota allowance 5 hour weekly remaining top right thread details panel'] },
  { id: 'void-thread-card-context', page: 'token-optimizer', title: 'Context window in the card beside the chat', terms: ['context tokens full top right thread details panel'] },
  { id: 'void-about', page: 'void-about', title: 'About Void Code', terms: ["version licenses source code what's new changes"] },
  { id: 'void-first-steps', page: 'void-about', title: 'First steps', terms: ['getting started guide tour help introduction beginner tutorial onboarding'] },
  { id: 'void-welcome', page: 'void-about', title: 'Welcome animation', terms: ['greeting intro page picture first start again'] },
]

// Settings → Projects & Git → Folders & worktrees → Project folders (void/folders-source.mjs writes these into the
// settings search).
export const VOID_FOLDER_SEARCH = [
  { id: 'void-projects-folder', title: 'Folder for new projects', terms: ['project folders location directory path new projects'] },
  { id: 'void-scratch-folder', title: 'Folder for threads without a project', terms: ['no project scratch folder location directory path'] },
  { id: 'void-move-folders', title: 'Move existing folders', terms: ['move relocate project folders data folder'] },
]

/** Settings → Chat → Usage display: what T3 Code's switch does, said for both positions (void/settings-source.mjs). */
export const USAGE_BARS_TEXT = 'Off: the bars show what is left of a limit. On: they show what is already used.'

/** Every text of ours that void/*-source.mjs write into T3 Code's settings files, for add-texts.mjs. */
export const voidSettingsTexts = () => [
  ...VOID_PAGES.map(page => page.label),
  ...VOID_SEARCH.flatMap(item => [item.title, ...item.terms]),
  ...VOID_FOLDER_SEARCH.flatMap(item => [item.title, ...item.terms]),
  USAGE_BARS_TEXT,
]
