// Cloud Sync: what a run has done, first as data and then in sentences for whoever reads the page. No word of the
// inside: nobody has to know what a manifest, a version or a blob is. A report holds titles, so it is only shown and
// never written into a log; it holds no password, key, address or path, whatever went wrong.
//
//   { kind, startedAt, endedAt, end: 'done'|'cancelled'|'failed', error, bytes, items, warnings }
//   items: { what, thread, title, … }
//     saved     isNew, bytes, left: [{ what: 'attachment'|'sessions'|'folder'|'picked'|'parts', name?, names? }], worktree
//     fetched   new here; updated: went on elsewhere; both: from, missing (agents this PC has not set up)
//     copied    original, from: both went on with a thread, and this is the other version of it
//     renamed   before
//     needed    came along for a fork
//     files     aside: files that were different here, the names of their copies; blocked: files that are not here yet
//               unsure: those of aside whose new one was sent by an older Void Code, from: by which PC
//     skipped   reason, detail, from, project, names: of the files in the way
//   warnings: { code, device }

import { KEYRING_TEXTS } from '../../../extensions/secrets/keyring.mjs'

/** What a run has done, as opposed to what it could not do: nobody finds that out by looking again. */
const DONE = new Set(['saved', 'fetched', 'updated', 'copied', 'renamed', 'needed', 'files'])

/**
 * @param {object} [more]
 * @param {object[]} [more.before]  items of the part of this run that was cut off
 * @param {(item: object) => void} [more.onDone]  hears of each thing that is done, to keep it for the case of a power cut
 */
export function createReport(kind, startedAt, { before = [], onDone = () => {} } = {}) {
  const items = [...before], warnings = []
  return {
    kind, startedAt, endedAt: null, end: null, error: null, bytes: 0, items, warnings,
    add(what, details) {
      // Fetching and saving look at the same thread, and once is enough to say that it is at work.
      const of = name => items.findIndex(item => item.what === name && item.thread === details.thread)
      if (what === 'skipped' && of(what) >= 0) return
      // New on this PC before the run was cut off, and newer still now: that is one thread, and it is new here.
      if (what === 'updated' && of('fetched') >= 0) return
      const item = { what, ...details }, at = of(what)
      // Looked at more than once: what lies beside a new file stays there, and what is missing may have come since.
      if (what === 'files' && at >= 0) {
        item.aside = [...new Set([...items[at].aside, ...item.aside])]
        if (items[at].unsure) Object.assign(item, { from: items[at].from }, item, { unsure: [...new Set([...items[at].unsure, ...item.unsure ?? []])] })
      }
      if (at < 0) items.push(item)
      else items[at] = Object.assign(item, items[at].isNew ? { isNew: true } : {})
      if (DONE.has(what)) onDone(items[at < 0 ? items.length - 1 : at])
    },
    warn(code, details = {}) {
      if (!warnings.some(warning => warning.code === code && warning.device === (details.device ?? null))) warnings.push({ code, device: details.device ?? null })
    },
  }
}

// ---- in words ----

const AGENTS = { claudeAgent: 'Claude', codex: 'Codex', antigravity: 'Antigravity', cursor: 'Cursor', grok: 'Grok', opencode: 'OpenCode' }
const agentName = driver => AGENTS[driver] ?? driver

const WORDS = {
  de: {
    quote: title => `„${title || 'Ohne Titel'}“`,
    threads: count => count === 1 ? '1 Thread' : `${count} Threads`,
    pc: name => name ? `„${name}“` : 'dem anderen PC',
    saved: n => `${n} gesichert.`, fetched: n => `${n} neu geholt.`, updated: n => `${n} auf den neuesten Stand gebracht.`,
    nothing: 'Alles ist schon auf dem neuesten Stand.',
    cancelled: 'Gestoppt. Was schon fertig ist, bleibt, der Rest folgt beim nächsten Mal.',
    copied: (title, copy) => `${title} wurde auf beiden PCs weitergeführt. Die andere Fassung liegt als ${copy} daneben.`,
    renamed: (before, title) => `${before} heißt jetzt ${title}.`,
    missing: (title, agent) => `${title} arbeitet mit ${agent}. Richte ${agent} auf diesem PC ein, bevor du weiterschreibst.`,
    left: {
      attachment: title => `Ein Anhang von ${title} ist zu groß und bleibt nur auf diesem PC.`,
      sessions: title => `Das Gedächtnis des Agents von ${title} ist zu groß. Auf dem anderen PC kennt er nur den neueren Teil der Unterhaltung.`,
      folder: title => `Die Dateien von ${title} sind zu groß und bleiben nur auf diesem PC.`,
      picked: title => `${title} arbeitet in einem Ordner, den du ausgesucht hast. Die Dateien darin bleiben auf diesem PC.`,
      parts: (title, names) => `Aus dem Ordner von ${title} bleibt auf diesem PC: ${names}. Cloud Sync nimmt keine Schlüssel, Git-Daten, fertigen Builds und Verknüpfungen mit. Auch was es nicht lesen kann, bleibt hier, und Namen, die nicht unter Windows und Linux gehen oder sich nur in Groß- und Kleinschreibung unterscheiden.`,
    },
    more: (names, n) => `${names} und ${n} mehr`,
    files: {
      aside: (title, names) => `Dateien von ${title} waren auf beiden PCs verschieden. Die zuletzt gesicherte Fassung ist da, deine liegt daneben als ${names}.`,
      unsure: (title, names, from) => `Dateien von ${title} kamen von ${from} mit einer älteren Version von Void Code. Die sagt nicht, welche Datei die neuere ist. Darum liegt die bisherige daneben als ${names}. Aktualisiere Void Code auf allen PCs.`,
      blocked: (title, names) => `Von ${title} fehlt hier noch die neuere Fassung von: ${names}. Sie bleibt in der Cloud. Schließe Programme, die solche Dateien offen haben, und prüfe, ob sie oder der Ordner schreibgeschützt sind und ob dort schon ein Ordner oder eine Verknüpfung so heißt. Der nächste Abgleich versucht es noch einmal.`,
    },
    worktree: title => `${title} hat einen eigenen Arbeitsordner. Die Dateien darin bleiben auf diesem PC.`,
    skipped: {
      busy: (title, { other }) => other ? `${title} wartet, weil ${other} noch arbeitet, und folgt danach.` : `${title} arbeitet noch und folgt danach.`,
      question: title => `${title} wartet auf deine Antwort und folgt danach.`,
      viewed: (title, { other }) => other ? `${title} wartet, weil ${other} gerade offen ist. Schließe den Thread und versuche es noch einmal.` : `${title} ist gerade offen. Schließe den Thread auf allen Geräten und versuche es noch einmal.`,
      not_loaded: title => `${title} stammt aus einer älteren Version. Öffne den Thread einmal, dann kommt er mit.`,
      too_new: title => `${title} kommt von einer neueren Version. Bitte aktualisiere Void Code auf diesem PC.`,
      too_old: (title, { from }) => `${title} kommt von einer älteren Version. Aktualisiere Void Code auf ${from} und sichere dort noch einmal.`,
      project_unmapped: (title, { project }) => `${title} braucht noch einen Ordner. Wähle ihn für das Projekt ${project} aus.`,
      folder_missing: (title, { project }) => `Der Ordner für das Projekt ${project} ist nicht da. Darum bleibt ${title} noch in der Cloud.`,
      source_missing: title => `${title} ist eine Abzweigung und wartet auf den Thread, aus dem sie kommt.`,
      waiting: title => `${title} ist in der Cloud noch nicht ganz angekommen und folgt beim nächsten Mal.`,
      deleted: title => `${title} hast du auf diesem PC gelöscht.`,
      damaged: (title, { from }) => `${title} ist in der Cloud beschädigt und bleibt draußen. Sichere den Thread auf ${from} noch einmal.`,
      changed: title => `${title} hat sich gerade verändert und folgt beim nächsten Mal.`,
      in_use: (title, { names }) => `${title} wurde noch nicht gesichert, weil ein anderes Programm diese Dateien ganz für sich hält: ${names}. Schließe sie dort, dann folgt der Thread beim nächsten Mal.`,
      set_back: title => `${title} ist auf diesem PC auf einem älteren Stand. Hole zuerst die Threads aus der Cloud.`,
      too_large: title => `${title} ist zu groß für die Cloud und bleibt auf diesem PC.`,
      other: title => `Mit ${title} hat es diesmal nicht geklappt. Hier ist nichts verloren, beim nächsten Mal wird es noch einmal versucht.`,
    },
    many: {
      busy: n => `${n} arbeiten noch und folgen danach.`,
      not_loaded: n => `${n} stammen aus einer älteren Version. Öffne sie einmal, dann kommen sie mit.`,
      too_new: n => `${n} kommen von einer neueren Version. Bitte aktualisiere Void Code auf diesem PC.`,
      waiting: n => `${n} sind in der Cloud noch nicht ganz angekommen und folgen beim nächsten Mal.`,
      project_unmapped: (n, { project }) => `${n} brauchen noch einen Ordner. Wähle ihn für das Projekt ${project} aus.`,
      folder_missing: (n, { project }) => `Der Ordner für das Projekt ${project} ist nicht da. Darum bleiben ${n} noch in der Cloud.`,
      in_use: n => `${n} wurden noch nicht gesichert, weil andere Programme ihre Dateien ganz für sich halten. Schließe die Dateien dort, dann folgen die Threads beim nächsten Mal.`,
      set_back: n => `${n} sind auf diesem PC auf einem älteren Stand. Hole zuerst die Threads aus der Cloud.`,
      source_missing: n => `${n} sind Abzweigungen und warten auf die Threads, aus denen sie kommen.`,
      too_old: (n, { from }) => `${n} kommen von einer älteren Version. Aktualisiere Void Code auf ${from} und sichere dort noch einmal.`,
      damaged: (n, { from }) => `${n} sind in der Cloud beschädigt und bleiben draußen. Sichere sie auf ${from} noch einmal.`,
      other: n => `Mit ${n} hat es diesmal nicht geklappt. Hier ist nichts verloren, beim nächsten Mal wird es noch einmal versucht.`,
      worktree: n => `${n} haben einen eigenen Arbeitsordner. Die Dateien darin bleiben auf diesem PC.`,
      missing: (n, agent) => `${n} arbeiten mit ${agent}. Richte ${agent} auf diesem PC ein, bevor du weiterschreibst.`,
      attachment: n => `Bei ${n} ist ein Anhang zu groß und bleibt nur auf diesem PC.`,
      sessions: n => `Bei ${n} ist das Gedächtnis des Agents zu groß. Auf dem anderen PC kennt er nur den neueren Teil der Unterhaltung.`,
      folder: n => `Bei ${n} sind die Dateien zu groß und bleiben nur auf diesem PC.`,
      picked: n => `${n} arbeiten in Ordnern, die du ausgesucht hast. Die Dateien darin bleiben auf diesem PC.`,
      aside: n => `Bei ${n} waren Dateien auf beiden PCs verschieden. Die zuletzt gesicherte Fassung ist da, deine liegt daneben und endet auf .void-backup.`,
      unsure: n => `Bei ${n} kamen Dateien von einem PC mit einer älteren Version von Void Code. Die sagt nicht, welche Datei die neuere ist. Darum liegt die bisherige daneben und endet auf .void-backup. Aktualisiere Void Code auf allen PCs.`,
      blocked: n => `Bei ${n} fehlt hier noch die neuere Fassung mancher Dateien. Sie bleibt in der Cloud. Schließe Programme, die solche Dateien offen haben, und prüfe, ob sie oder ihre Ordner schreibgeschützt sind. Der nächste Abgleich versucht es noch einmal.`,
      parts: n => `Aus den Ordnern von ${n} bleibt etwas auf diesem PC. Cloud Sync nimmt keine Schlüssel, Git-Daten, fertigen Builds und Verknüpfungen mit. Auch was es nicht lesen kann, bleibt hier, und Namen, die nicht unter Windows und Linux gehen oder sich nur in Groß- und Kleinschreibung unterscheiden.`,
    },
    warnings: {
      device_waiting: pc => `Der neueste Stand von ${pc} ist noch nicht ganz in der Cloud angekommen.`,
      device_too_new: pc => `Auf ${pc} läuft eine neuere Version. Bitte aktualisiere Void Code auf diesem PC.`,
      device_rolled_back: pc => `Die Cloud zeigt von ${pc} einen älteren Stand als beim letzten Mal. Er wurde nicht benutzt.`,
      device_damaged: pc => `Der Stand von ${pc} ist in der Cloud beschädigt. Sichere dort noch einmal.`,
      device_reused: () => 'Dieser PC wurde kopiert oder zurückgesetzt. In der Cloud zählt er ab jetzt als neuer PC, damit nichts verloren geht.',
      state_replaced: () => 'Die Notizen von Cloud Sync auf diesem PC waren beschädigt und wurden neu angelegt. Deine Threads sind davon nicht betroffen.',
      password_changed: () => 'Das Passwort dieser Cloud wurde auf einem anderen PC geändert. Dieser PC bleibt verbunden. Das neue brauchst du erst, wenn du wieder einen PC verbindest.',
      password_new: () => 'Die Änderung des Passworts ist angekommen. Ab jetzt gilt das neue.',
      password_old: () => 'Die Änderung des Passworts ist nicht angekommen. Es gilt weiter das alte. Ändere es noch einmal, wenn du möchtest.',
    },
    errors: {
      offline: 'Die Cloud ist gerade nicht erreichbar. Prüfe die Verbindung und versuche es noch einmal.',
      busy: 'Die Cloud braucht eine Pause. Versuche es in ein paar Minuten noch einmal.',
      full: 'In der Cloud ist kein Platz mehr. Schaffe dort Platz und versuche es noch einmal.',
      denied: 'Die Cloud nimmt die Anmeldung nicht an. Verbinde sie noch einmal.',
      forbidden: 'Void Code darf in diesem Ordner nicht lesen oder schreiben.',
      no_cloud: 'An dieser Adresse antwortet keine passende Cloud.',
      certificate: 'Die Verbindung zur Cloud ist nicht sicher. Dieser PC kennt ihr Zertifikat nicht.',
      insecure: 'Die Adresse der Cloud muss mit https beginnen.',
      insecure_local: 'Die Adresse im eigenen Netz ist nicht verschlüsselt. Bestätige das beim Verbinden.',
      redirected: 'Die Cloud verweist auf eine andere Adresse. Verbinde sie dort noch einmal.',
      not_connected: 'Es ist noch keine Cloud verbunden.',
      vault_missing: 'In der Cloud fehlt der Schlüssel von Cloud Sync. Vielleicht ist er noch unterwegs: Warte, bis deine Cloud fertig ist. Oder es ist ein anderer Ordner als auf dem anderen PC.',
      truncated: 'Die Cloud ist noch nicht ganz angekommen. Versuche es gleich noch einmal.',
      other_vault: 'In dieser Cloud wurde neu angefangen, wahrscheinlich auf einem anderen PC. Verbinde sie noch einmal, dafür brauchst du das neue Passwort. Deine Threads auf diesem PC bleiben.',
      password_unsure: 'Die Cloud hat beim Ändern nicht mehr geantwortet. Bewahre das alte und das neue Passwort auf: Nach dem nächsten Abgleich steht auf der Seite, welches gilt.',
      more_came: 'Inzwischen hat ein anderer PC etwas in der Cloud gesichert. Sieh noch einmal nach, bevor du neu anfängst.',
      wrong_password: 'Das Passwort passt nicht zu dieser Cloud.',
      weak_password: 'Das Passwort braucht mindestens 12 Zeichen.',
      altered: 'Der Schlüssel in der Cloud ist beschädigt oder wurde verändert.',
      rolled_back: 'Die Cloud zeigt einen älteren Stand als beim letzten Mal. Warte, bis sie fertig ist, und versuche es noch einmal.',
      too_new: 'Die Cloud wird schon von einer neueren Version benutzt. Bitte aktualisiere Void Code auf diesem PC.',
      no_space_for_backup: 'Vor dem ersten Holen legt Void Code eine Sicherheitskopie an. Dafür reicht der Platz auf diesem PC nicht.',
      disk_full: 'Auf diesem PC ist kein Platz mehr. Schaffe Platz und versuche es noch einmal.',
      decrypt_failed: 'Die gespeicherte Anmeldung lässt sich auf diesem PC nicht öffnen. Verbinde die Cloud noch einmal.',
      bad_file: 'Die gespeicherte Anmeldung ist beschädigt. Verbinde die Cloud noch einmal.',
      blocked: 'Windows erlaubt hier den Schutz der Anmeldung nicht. Das legt meist die Firma fest.',
      unsupported_platform: 'Cloud Sync läuft in der App von Void Code unter Windows und Linux.',
      no_keyring: KEYRING_TEXTS.no_keyring.de,
      locked: KEYRING_TEXTS.locked.de,
      not_ours: 'In diesem Ordner liegt schon etwas anderes unter dem Namen von Cloud Sync. Wähle einen anderen Ordner.',
      too_large: 'Die Cloud nimmt so große Dateien nicht an.',
      expired: 'Die Anmeldung hat zu lange gedauert. Versuche es noch einmal.',
      running: 'Es läuft gerade schon ein Abgleich.',
      invalid: 'Eine Angabe stimmt noch nicht. Prüfe sie und versuche es noch einmal.',
      not_ready: 'Void Code startet noch. Gleich geht es weiter.',
      test_copy: 'Eine Testkopie von Void Code verbindet sich nie mit deiner Cloud.',
      cancelled: 'Abgebrochen.',
      no_login: 'Melde dich zuerst im Browser bei deiner Nextcloud an.',
      other: 'Etwas ist schiefgegangen. Hier ist nichts verloren, versuche es später noch einmal.',
    },
  },
  en: {
    quote: title => `“${title || 'Untitled'}”`,
    threads: count => count === 1 ? '1 thread' : `${count} threads`,
    pc: name => name ? `“${name}”` : 'the other PC',
    saved: n => `${n} saved.`, fetched: n => `${n} new on this PC.`, updated: n => `${n} brought up to date.`,
    nothing: 'Everything is up to date already.',
    cancelled: 'Stopped. What is done stays, the rest follows next time.',
    copied: (title, copy) => `Both PCs went on with ${title}. The other version is next to it as ${copy}.`,
    renamed: (before, title) => `${before} is now called ${title}.`,
    missing: (title, agent) => `${title} works with ${agent}. Set up ${agent} on this PC before you go on.`,
    left: {
      attachment: title => `An attachment of ${title} is too large and stays on this PC only.`,
      sessions: title => `The agent's memory of ${title} is too large. On the other PC it only knows the latest part of the conversation.`,
      folder: title => `The files of ${title} are too large and stay on this PC only.`,
      picked: title => `${title} works in a folder you chose. The files in it stay on this PC.`,
      parts: (title, names) => `From the folder of ${title} this stays on this PC: ${names}. Cloud Sync takes no keys, Git data, finished builds and links along. What it cannot read stays here too, and so do names that do not work on both Windows and Linux or that differ only in upper and lower case.`,
    },
    more: (names, n) => `${names} and ${n} more`,
    files: {
      aside: (title, names) => `Files of ${title} were different on the two PCs. The version saved last is here, yours is next to it as ${names}.`,
      unsure: (title, names, from) => `Files of ${title} came from ${from} with an older version of Void Code, which does not say which file is the newer one. So the previous one is next to it as ${names}. Update Void Code on all PCs.`,
      blocked: (title, names) => `${title} still lacks the newer version of these files here: ${names}. It stays in the cloud. Close programs that have such files open, and check that neither they nor the folder are write-protected and that no folder or link has one of these names there. The next sync tries again.`,
    },
    worktree: title => `${title} has a working folder of its own. The files in it stay on this PC.`,
    skipped: {
      busy: (title, { other }) => other ? `${title} waits for ${other}, which is still working, and follows afterwards.` : `${title} is still working and follows afterwards.`,
      question: title => `${title} waits for your answer and follows afterwards.`,
      viewed: (title, { other }) => other ? `${title} has to wait because ${other} is open. Close that thread and try again.` : `${title} is open. Close the thread on all devices and try again.`,
      not_loaded: title => `${title} comes from an older version. Open the thread once, then it comes along.`,
      too_new: title => `${title} comes from a newer version. Please update Void Code on this PC.`,
      too_old: (title, { from }) => `${title} comes from an older version. Update Void Code on ${from} and save there once more.`,
      project_unmapped: (title, { project }) => `${title} still needs a folder. Choose one for the project ${project}.`,
      folder_missing: (title, { project }) => `The folder of the project ${project} is not there, so ${title} stays in the cloud for now.`,
      source_missing: title => `${title} is a fork and waits for the thread it comes from.`,
      waiting: title => `${title} has not fully arrived in the cloud yet and follows next time.`,
      deleted: title => `You deleted ${title} on this PC.`,
      damaged: (title, { from }) => `${title} is damaged in the cloud and stays out. Save the thread on ${from} once more.`,
      changed: title => `${title} has just changed and follows next time.`,
      in_use: (title, { names }) => `${title} is not saved yet, because another program keeps these files all to itself: ${names}. Close them there, then the thread follows next time.`,
      set_back: title => `${title} is at an older state on this PC. Fetch the threads from the cloud first.`,
      too_large: title => `${title} is too large for the cloud and stays on this PC.`,
      other: title => `${title} did not work out this time. Nothing is lost here, and it is tried again next time.`,
    },
    many: {
      busy: n => `${n} are still working and follow afterwards.`,
      not_loaded: n => `${n} come from an older version. Open them once, then they come along.`,
      too_new: n => `${n} come from a newer version. Please update Void Code on this PC.`,
      waiting: n => `${n} have not fully arrived in the cloud yet and follow next time.`,
      project_unmapped: (n, { project }) => `${n} still need a folder. Choose one for the project ${project}.`,
      folder_missing: (n, { project }) => `The folder of the project ${project} is not there, so ${n} stay in the cloud for now.`,
      in_use: n => `${n} are not saved yet, because other programs keep their files all to themselves. Close the files there, then the threads follow next time.`,
      set_back: n => `${n} are at an older state on this PC. Fetch the threads from the cloud first.`,
      source_missing: n => `${n} are forks and wait for the threads they come from.`,
      too_old: (n, { from }) => `${n} come from an older version. Update Void Code on ${from} and save there once more.`,
      damaged: (n, { from }) => `${n} are damaged in the cloud and stay out. Save them on ${from} once more.`,
      other: n => `${n} did not work out this time. Nothing is lost here, and it is tried again next time.`,
      worktree: n => `${n} have a working folder of their own. The files in it stay on this PC.`,
      missing: (n, agent) => `${n} work with ${agent}. Set up ${agent} on this PC before you go on.`,
      attachment: n => `${n} have an attachment that is too large and stays on this PC only.`,
      sessions: n => `The agent's memory of ${n} is too large. On the other PC it only knows the latest part of the conversation.`,
      folder: n => `The files of ${n} are too large and stay on this PC only.`,
      picked: n => `${n} work in folders you chose. The files in them stay on this PC.`,
      aside: n => `Files of ${n} were different on the two PCs. The version saved last is here, yours is next to it and ends with .void-backup.`,
      unsure: n => `Files of ${n} came from a PC with an older version of Void Code, which does not say which file is the newer one. So the previous one is next to it and ends with .void-backup. Update Void Code on all PCs.`,
      blocked: n => `${n} still lack the newer version of some files here. It stays in the cloud. Close programs that have such files open, and check that neither they nor their folders are write-protected. The next sync tries again.`,
      parts: n => `Something from the folders of ${n} stays on this PC. Cloud Sync takes no keys, Git data, finished builds and links along. What it cannot read stays here too, and so do names that do not work on both Windows and Linux or that differ only in upper and lower case.`,
    },
    warnings: {
      device_waiting: pc => `The newest state of ${pc} has not fully arrived in the cloud yet.`,
      device_too_new: pc => `A newer version runs on ${pc}. Please update Void Code on this PC.`,
      device_rolled_back: pc => `The cloud shows an older state of ${pc} than last time. It was not used.`,
      device_damaged: pc => `The state of ${pc} is damaged in the cloud. Save there once more.`,
      device_reused: () => 'This PC was copied or set back. From now on it counts as a new PC in the cloud, so that nothing gets lost.',
      state_replaced: () => 'The notes of Cloud Sync on this PC were damaged and have been started anew. Your threads are not affected.',
      password_changed: () => 'The password of this cloud was changed on another PC. This PC stays connected. You only need the new one when you connect a PC again.',
      password_new: () => 'The change of the password has arrived. The new one counts from now on.',
      password_old: () => 'The change of the password did not arrive. The old one still counts. Change it once more if you like.',
    },
    errors: {
      offline: 'The cloud cannot be reached right now. Check the connection and try again.',
      busy: 'The cloud needs a break. Try again in a few minutes.',
      full: 'There is no space left in the cloud. Make some there and try again.',
      denied: 'The cloud refuses the sign-in. Connect it once more.',
      forbidden: 'Void Code may not read or write in this folder.',
      no_cloud: 'There is no suitable cloud at this address.',
      certificate: 'The connection to the cloud is not secure. This PC does not know its certificate.',
      insecure: 'The address of the cloud has to begin with https.',
      insecure_local: 'The address in your own network is not encrypted. Confirm that when you connect.',
      redirected: 'The cloud points to another address. Connect it there once more.',
      not_connected: 'No cloud is connected yet.',
      vault_missing: 'The key of Cloud Sync is missing in the cloud. Maybe it is still on its way: wait until your cloud is done. Or this is another folder than on the other PC.',
      truncated: 'The cloud has not fully arrived yet. Try again in a moment.',
      other_vault: 'Somebody started anew in this cloud, probably on another PC. Connect it once more, you need the new password for that. Your threads on this PC stay.',
      password_unsure: 'The cloud stopped answering during the change. Keep both the old and the new password: after the next sync the page says which one counts.',
      more_came: 'Another PC has saved something in the cloud meanwhile. Look once more before you start anew.',
      wrong_password: 'The password does not fit this cloud.',
      weak_password: 'The password needs at least 12 characters.',
      altered: 'The key in the cloud is damaged or was changed.',
      rolled_back: 'The cloud shows an older state than last time. Wait until it is done, then try again.',
      too_new: 'A newer version already uses this cloud. Please update Void Code on this PC.',
      no_space_for_backup: 'Before the first fetch Void Code makes a safety copy. There is not enough space for it on this PC.',
      disk_full: 'There is no space left on this PC. Make some and try again.',
      decrypt_failed: 'The stored sign-in cannot be opened on this PC. Connect the cloud once more.',
      bad_file: 'The stored sign-in is damaged. Connect the cloud once more.',
      blocked: 'Windows does not allow the sign-in to be protected here. Usually the company decides that.',
      unsupported_platform: 'Cloud Sync runs in the Void Code app on Windows and Linux.',
      no_keyring: KEYRING_TEXTS.no_keyring.en,
      locked: KEYRING_TEXTS.locked.en,
      not_ours: 'Something else already has the name of Cloud Sync in this folder. Choose another folder.',
      too_large: 'The cloud does not take files this large.',
      expired: 'The sign-in took too long. Try again.',
      running: 'The threads are being synced right now.',
      invalid: 'Something you entered is not right yet. Check it and try again.',
      not_ready: 'Void Code is still starting. It goes on in a moment.',
      test_copy: 'A test copy of Void Code never connects to your cloud.',
      cancelled: 'Cancelled.',
      no_login: 'Sign in to your Nextcloud in the browser first.',
      other: 'Something went wrong. Nothing is lost here, try again later.',
    },
  },
}

/** The sentence for an error code of a run or of connect(). */
export const describeError = (code, language = 'en') => (WORDS[language] ?? WORDS.en).errors[code] ?? (WORDS[language] ?? WORDS.en).errors.other

/** Whether something still has to follow. What the user deleted here stays away on purpose. */
export const somethingWaits = ({ items, warnings }) => items.some(({ what, reason, blocked = [] }) => (what === 'skipped' && reason !== 'deleted') || blocked.length > 0)
  || warnings.some(({ code }) => ['device_waiting', 'device_too_new', 'device_rolled_back', 'device_damaged'].includes(code))

/** The sentences for what a run or a look noticed about the cloud itself, such as another PC that has not fully arrived. */
export const describeWarnings = ({ warnings }, language = 'en') => {
  const words = WORDS[language] ?? WORDS.en
  return warnings.map(({ code, device }) => words.warnings[code]?.(words.pc(device)) ?? describeError(code, language))
}

/** Good to know, and nothing to do. */
const NEWS = new Set(['password_changed', 'password_new'])
const WORDED = item => item.reason === 'busy' && item.detail === 'question' ? 'question' : item.reason
/** From this many on the same reason is said once for all. */
const MANY = 4

/**
 * @param {object} report  as a run returns it
 * @param {'de'|'en'} [language]
 * @returns {{ headline: string, lines: { tone: 'good'|'info'|'warning', text: string, thread: string|null }[] }}
 */
export function describe(report, language = 'en') {
  const words = WORDS[language] ?? WORDS.en
  const { quote, pc, threads } = words
  const lines = []
  const say = (tone, text, thread = null) => lines.push({ tone, text, thread })
  const of = what => report.items.filter(item => item.what === what)

  const done = ['saved', 'fetched', 'updated'].filter(what => of(what).length > 0).map(what => words[what](threads(of(what).length)))
  const headline = report.end === 'failed' ? describeError(report.error, language) : report.end === 'cancelled' ? words.cancelled
    : done.length ? done.join(' ') : report.items.length || report.warnings.length ? '' : words.nothing
  if (report.end !== 'done' && done.length) say('good', done.join(' '))

  for (const warning of report.warnings) for (const text of describeWarnings({ warnings: [warning] }, language)) say(NEWS.has(warning.code) ? 'info' : 'warning', text)
  for (const item of of('copied')) say('info', words.copied(quote(item.original), quote(item.title)), item.thread)
  for (const item of of('renamed')) say('info', words.renamed(quote(item.before), quote(item.title)), item.thread)
  /** Each thread by itself, or all in one sentence when there are many. */
  const sayAll = (tone, items, one, many) => {
    if (items.length >= MANY) say(tone, many(threads(items.length)))
    else for (const item of items) say(tone, one(quote(item.title)), item.thread)
  }
  for (const driver of new Set(report.items.flatMap(({ missing = [] }) => missing))) {
    const agent = agentName(driver)
    sayAll('warning', report.items.filter(({ missing }) => missing?.includes(driver)), title => words.missing(title, agent), n => words.many.missing(n, agent))
  }
  for (const what of ['attachment', 'sessions', 'folder']) sayAll('warning', of('saved').filter(({ left }) => left.some(file => file.what === what)), words.left[what], words.many[what])
  const listed = names => names.length > 3 ? words.more(names.slice(0, 3).join(', '), names.length - 3) : names.join(', ')
  sayAll('info', of('saved').filter(({ left }) => left.some(({ what }) => what === 'picked')), words.left.picked, words.many.picked)
  const parted = of('saved').filter(({ left }) => left.some(({ what }) => what === 'parts'))
  if (parted.length >= MANY) say('info', words.many.parts(threads(parted.length)))
  else for (const item of parted) say('info', words.left.parts(quote(item.title), listed(item.left.find(({ what }) => what === 'parts').names)), item.thread)
  for (const what of ['aside', 'unsure', 'blocked']) {
    const items = of('files').map(item => ({ ...item, names: what === 'aside' ? item.aside.filter(name => !item.unsure?.includes(name)) : item[what] ?? [] })).filter(({ names }) => names.length > 0)
    if (items.length >= MANY) say('warning', words.many[what](threads(items.length)))
    else for (const item of items) say('warning', words.files[what](quote(item.title), listed(item.names), pc(item.from)), item.thread)
  }
  // Once is enough, not each time somebody goes on.
  sayAll('info', of('saved').filter(({ worktree, isNew }) => worktree && isNew), words.worktree, words.many.worktree)
  const more = item => ({ from: pc(item.from), project: quote(item.project?.title), names: listed(item.names ?? []), other: ['viewed', 'busy'].includes(item.reason) && item.other ? quote(item.other) : null })
  for (const same of Map.groupBy(of('skipped'), item => JSON.stringify([WORDED(item), item.project?.id ?? null, ['too_old', 'damaged'].includes(item.reason) ? item.from : null])).values()) {
    const reason = WORDED(same[0])
    const many = words.many[reason] ?? (words.skipped[reason] ? null : words.many.other)
    const tone = ['busy', 'question', 'viewed', 'waiting', 'changed', 'deleted', 'source_missing'].includes(reason) ? 'info' : 'warning'
    if (same.length >= MANY && many) say(tone, many(threads(same.length), more(same[0])))
    else for (const item of same) say(tone, (words.skipped[reason] ?? words.skipped.other)(quote(item.title), more(item)), item.thread)
  }
  return { headline: headline || lines.shift()?.text || words.nothing, lines }
}
