// The inventory of Settings: which rows every page shows. The smoke test reads it while it walks through Settings and
// writes it to settings-rows.json; tools/compare-settings.mjs compares two of them. Counted are T3 Code's rows
// (SettingsRow), each keyboard shortcut and provider too, the providers without a title. What is built another way
// (accounts, themes) and folds other than "Advanced" are not in it.

// Both run in the window, so they use nothing from around them.
function openFoldsInPage(words) {
  const folds = [...document.querySelectorAll('[data-slot="collapsible-trigger"][aria-expanded="false"]')]
    .filter(fold => words.includes(fold.textContent.trim()))
  for (const fold of folds) fold.click()
  return folds.length
}

function readRowsInPage() {
  const text = element => (element?.textContent ?? '').replace(/\s+/g, ' ').trim()
  return {
    rows: [...document.querySelectorAll('[data-slot="settings-row"]')].map(row => text(row.querySelector('h3'))),
    sections: [...document.querySelectorAll('[data-settings-page-scroll] section h2')].map(text),
  }
}

/** Opens every closed "Advanced" fold of the page and says how many there were. */
export const OPEN_FOLDS = `(${openFoldsInPage})(${JSON.stringify(['Advanced', 'Erweitert'])})`

/** The titles of all rows and sections of the page, from top to bottom. */
export const READ_ROWS = `(${readRowsInPage})()`

/** Reads the page until two readings agree: a fold needs a moment to open, and some rows wait for the server. */
export async function settledRows(js, { pause = 400, tries = 10 } = {}) {
  let last = null
  for (let i = 0; i < tries; i++) {
    await new Promise(r => setTimeout(r, pause))
    const now = await js(READ_ROWS)
    if (now && JSON.stringify(now) === JSON.stringify(last)) break
    last = now ?? last
  }
  return last ?? { rows: [], sections: [] }
}
