// What the window of the move says (move.cjs). It runs instead of the app, so the app's own translations are not there.
const TEXTS = {
  en: {
    title: 'Void Code',
    heading: 'Moving your data',
    intro: 'Void Code now has its own folder. Your projects, threads and settings are being moved there. This happens only once.',
    steps: {
      wait: 'Waiting for the earlier version to close', backup: 'Making a safety copy', home: 'Moving the data folder', profile: 'Moving sign-ins and window settings',
      database: 'Updating projects and threads', files: 'Updating settings', git: 'Checking worktrees', registrations: 'Updating connected tools',
      claude: 'Updating conversation folders', commit: 'Finishing', cleanup: 'Removing the earlier version', rollback: 'Putting everything back',
    },
    ask: 'Move your threads and settings to Void Code?',
    askDetail: from => `The folder ${from} is used by Void Code and T3 Code together. Void Code now has its own folder.\n\nMove to Void Code: projects, threads and settings come along, and T3 Code starts empty.\n\nStart empty: the folder stays as it is for T3 Code, and Void Code begins without projects and threads.`,
    askCustomDetail: from => `The folder ${from} is used by Void Code and T3 Code together.\n\nMove to Void Code: Void Code goes on with this folder.\n\nStart empty: the folder stays with T3 Code, and Void Code begins in a folder of its own.`,
    move: 'Move to Void Code',
    empty: 'Start empty, leave it to T3 Code',
    customTitle: 'Your data folder stays',
    custom: from => `Void Code goes on with your own data folder ${from}. The setting for it is now named VOIDCODE_HOME; T3CODE_HOME no longer applies to Void Code and was left as it is. If you also use T3 Code, change or remove T3CODE_HOME first, otherwise it opens this same folder.`,
    ok: 'OK',
    failed: 'Your data could not be moved yet',
    failedDetail: reason => `${reason}\n\nNothing is lost: everything is back in its old place. Void Code starts with the earlier folder now and tries again at its next start.`,
    stuckDetail: reason => `${reason}\n\nNothing is lost, but not everything could be put back. Void Code starts with the folder your data is in now and goes on with it at its next start.`,
    halfDetail: reason => `${reason}\n\nNothing is lost, but the move stopped halfway. Void Code does not open the data like this, so that no thread or worktree gets mixed up. Close programs that use the folder, then try again.`,
    reasons: {
      busy: pid => `Another program is still using the data${pid ? ` (process ${pid})` : ''}. Please close T3 Code, open terminals and editors that work in the folder.`,
      space: size => `There is too little free space on the drive. About ${size} more is needed for the safety copy.`,
      interrupted: () => 'The move was interrupted several times.',
      other: () => 'Something unexpected went wrong. The details are in the log.',
    },
    log: file => `Log: ${file}`,
    again: 'Try again',
    start: 'Start Void Code',
    quit: 'Close',
  },
  de: {
    title: 'Void Code',
    heading: 'Deine Daten ziehen um',
    intro: 'Void Code hat jetzt einen eigenen Ordner. Deine Projekte, Threads und Einstellungen werden dorthin verschoben. Das passiert nur einmal.',
    steps: {
      wait: 'Warten, bis die frühere Version beendet ist', backup: 'Sicherheitskopie anlegen', home: 'Datenordner verschieben', profile: 'Anmeldungen und Fenstereinstellungen verschieben',
      database: 'Projekte und Threads anpassen', files: 'Einstellungen anpassen', git: 'Worktrees prüfen', registrations: 'Verbundene Werkzeuge anpassen',
      claude: 'Gesprächsordner anpassen', commit: 'Abschließen', cleanup: 'Frühere Version entfernen', rollback: 'Alles zurücklegen',
    },
    ask: 'Sollen deine Threads und Einstellungen zu Void Code umziehen?',
    askDetail: from => `Der Ordner ${from} wird von Void Code und T3 Code gemeinsam benutzt. Void Code hat jetzt einen eigenen Ordner.\n\nZu Void Code umziehen: Projekte, Threads und Einstellungen kommen mit, T3 Code beginnt leer.\n\nLeer beginnen: Der Ordner bleibt für T3 Code, wie er ist, und Void Code beginnt ohne Projekte und Threads.`,
    askCustomDetail: from => `Der Ordner ${from} wird von Void Code und T3 Code gemeinsam benutzt.\n\nZu Void Code umziehen: Void Code arbeitet mit diesem Ordner weiter.\n\nLeer beginnen: Der Ordner bleibt bei T3 Code, und Void Code beginnt in einem eigenen Ordner.`,
    move: 'Zu Void Code umziehen',
    empty: 'Leer beginnen, T3 Code überlassen',
    customTitle: 'Dein Datenordner bleibt',
    custom: from => `Void Code arbeitet mit deinem eigenen Datenordner ${from} weiter. Die Einstellung dafür heißt jetzt VOIDCODE_HOME; T3CODE_HOME gilt für Void Code nicht mehr und bleibt unverändert. Wenn du auch T3 Code benutzt, ändere oder entferne vorher T3CODE_HOME, sonst öffnet es denselben Ordner.`,
    ok: 'OK',
    failed: 'Deine Daten konnten noch nicht umziehen',
    failedDetail: reason => `${reason}\n\nEs ist nichts verloren: Alles liegt wieder an seinem alten Platz. Void Code startet jetzt mit dem bisherigen Ordner und versucht es beim nächsten Start erneut.`,
    stuckDetail: reason => `${reason}\n\nEs ist nichts verloren, aber nicht alles ließ sich zurücklegen. Void Code startet mit dem Ordner, in dem deine Daten jetzt liegen, und macht beim nächsten Start weiter.`,
    halfDetail: reason => `${reason}\n\nEs ist nichts verloren, aber der Umzug ist auf halbem Weg stehen geblieben. So öffnet Void Code die Daten nicht, damit keine Threads und Worktrees durcheinandergeraten. Schließe Programme, die den Ordner benutzen, und versuche es dann erneut.`,
    reasons: {
      busy: pid => `Ein anderes Programm benutzt die Daten noch${pid ? ` (Prozess ${pid})` : ''}. Bitte schließe T3 Code sowie Terminals und Editoren, die in dem Ordner arbeiten.`,
      space: size => `Auf dem Laufwerk ist zu wenig Platz frei. Für die Sicherheitskopie fehlen noch etwa ${size}.`,
      interrupted: () => 'Der Umzug wurde mehrmals unterbrochen.',
      other: () => 'Etwas Unerwartetes ist schiefgegangen. Einzelheiten stehen im Protokoll.',
    },
    log: file => `Protokoll: ${file}`,
    again: 'Erneut versuchen',
    start: 'Void Code starten',
    quit: 'Schließen',
  },
}

/** The app's own setting when there is one, else the computer's language. German or English. */
function pickLanguage(clientSettings, systemLocale) {
  const settings = clientSettings?.settings ?? clientSettings
  const chosen = typeof settings?.language === 'string' && settings.language !== 'system' ? settings.language : systemLocale
  return /^de\b/i.test(chosen ?? '') ? 'de' : 'en'
}

const bytes = n => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.ceil(n / 1024 ** 2))} MB`)

function reasonText(texts, error) {
  const { code, details } = error ?? {}
  if (code === 'busy') return texts.reasons.busy(details?.pid)
  if (code === 'space') return texts.reasons.space(bytes(details?.bytes ?? 0))
  return (texts.reasons[code] ?? texts.reasons.other)()
}

module.exports = { TEXTS, pickLanguage, reasonText }
