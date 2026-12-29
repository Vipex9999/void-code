// Telegram as a Void Code extension (contract: void/extensions/host.mjs).
//
// Parts:
//   service.mjs   the service inside Void Code's server (127.0.0.1:24863, base + 3): polls Telegram, talks to T3,
//                 answers the settings panel; puts the lib/ modules together
//   presence.cjs  in the desktop app's main process: here or away (idle, lock, sleep), the "offline" line on quit,
//                 keeping the PC awake while agents work and the user is away
//   lib/          Bot API client, store, routing, pairing, T3 client, notifier, responder, commands
//
// Settings live in <data>/config.json (written by the panel through the service). The host's two on/off options
// below are mirrored into it, so the panel and Settings → Connections → Telegram Remote always show the same values; config.json
// is the source of truth when both were set.
import { ownApp, ownLinux } from '../../extensions/platform.mjs'
import { KEYRING_TEXTS } from '../../extensions/secrets/keyring.mjs'
import { createTelegramService } from './service.mjs'

let service = null

const userError = (en, de) => Object.assign(new Error(en), { userMessage: { en, de } })

function need() {
  if (!service) throw userError('Telegram Remote runs in the Void Code app on Windows and Linux.', 'Telegram Remote läuft in der App von Void Code unter Windows und Linux.')
  return service
}

const unreadable = t => t('The stored token cannot be read with this user account. Enter it again.', 'Der gespeicherte Token lässt sich mit diesem Benutzerkonto nicht lesen. Gib ihn neu ein.')
const keyringText = (t, state) => {
  const { en, de } = KEYRING_TEXTS[state === 'keyring_locked' ? 'locked' : 'no_keyring']
  return t(en, de)
}

/** The check of the connection to Telegram, from the service's view. */
function connectionCheck(t, view) {
  const c = view.connection ?? { state: 'off' }
  const base = {
    id: 'connection',
    icon: 'check',
    required: false,
    title: t('Connection to Telegram', 'Verbindung zu Telegram'),
    description: t(
      'Void Code asks Telegram for new messages itself (no server in between, nothing reachable from outside).',
      'Void Code fragt Telegram selbst nach neuen Nachrichten (kein Server dazwischen, von außen nicht erreichbar).',
    ),
  }
  switch (c.state) {
    case 'connected':
      return { ...base, state: 'ok', detail: t('Connected.', 'Verbunden.') }
    case 'connecting':
    case 'pairing':
      return { ...base, state: 'ok', detail: t('Connecting…', 'Verbindet…') }
    case 'offline':
      return { ...base, state: 'warning', detail: t('Telegram cannot be reached right now; Void Code keeps trying.', 'Telegram ist gerade nicht erreichbar; Void Code versucht es weiter.') }
    case 'conflict':
      return { ...base, state: 'warning', detail: t('Another program uses this bot (an old script or another PC). Stop it, then Void Code takes over.', 'Ein anderes Programm nutzt diesen Bot (ein altes Skript oder ein anderer PC). Beende es, dann übernimmt Void Code.') }
    case 'unauthorized':
      return { ...base, state: 'error', action: 'wizard', detail: t('Telegram refuses the token (revoked in @BotFather?). Enter the new one.', 'Telegram lehnt den Token ab (bei @BotFather erneuert?). Gib den neuen ein.') }
    case 'blocked':
      return { ...base, state: 'warning', detail: t('The bot was blocked in Telegram. Unblock it there.', 'Der Bot wurde in Telegram blockiert. Gib ihn dort wieder frei.') }
    case 'standby':
      return { ...base, state: 'skipped', detail: t('Another Void Code on this PC handles Telegram Remote.', 'Eine andere Void-Code-Instanz auf diesem PC kümmert sich um Telegram Remote.') }
    case 'test_copy':
      return { ...base, state: 'skipped', detail: t('A test copy of Void Code never uses your bot.', 'Eine Testkopie von Void Code nutzt deinen Bot nie.') }
    case 'secret_error':
      return { ...base, state: 'error', action: 'wizard', detail: unreadable(t) }
    case 'no_keyring':
    case 'keyring_locked':
      return { ...base, state: 'skipped', detail: keyringText(t, c.state) }
    default:
      return { ...base, state: 'skipped', detail: t('Starts when Telegram Remote is switched on.', 'Startet, wenn Telegram Remote eingeschaltet ist.') }
  }
}

export default {
  version: '1.0.0',

  start(ctx) {
    // A server in the WSL, or one without the app, starts nothing.
    if (!ownApp()) return
    service = createTelegramService({
      dataDir: ctx.paths.data,
      t3Home: ctx.paths.base,
      enabled: ctx.enabled,
      option: id => ctx.option(id),
      // The bot's language: ctx.text only builds texts for the window to translate, so the server never learns the
      // window's language here. The settings panel reports it (setting uiLang); until then the bot speaks German.
    })
    // Returns at once: the bind is quick; the stored token (DPAPI, the keyring), the store and T3 follow in the background.
    service.start().catch(error => console.error('[void] telegram: start failed:', error?.message ?? error))
  },

  defaultEnabled() {
    return false
  },

  options: [
    {
      id: 'keepAwake',
      label: { en: 'Keep the PC awake while agents work', de: 'PC wach halten, solange Agents arbeiten' },
      description: {
        en: 'While a thread runs and you are away, the PC does not go to sleep, so your answers from Telegram still reach it. The screen may still turn off.',
        de: 'Solange ein Thread läuft und du weg bist, geht der PC nicht in den Ruhezustand, damit deine Antworten aus Telegram noch ankommen. Der Bildschirm darf trotzdem ausgehen.',
      },
      default: true,
    },
    {
      id: 'quietHours',
      label: { en: 'Quiet hours', de: 'Ruhezeiten' },
      description: {
        en: 'From 22:00 to 07:00 messages arrive without a sound, and in the morning one message sums up the night. The times can be changed in the Telegram Remote settings.',
        de: 'Von 22:00 bis 07:00 kommen Nachrichten ohne Ton, und morgens fasst eine Nachricht die Nacht zusammen. Die Zeiten lassen sich in den Einstellungen von Telegram Remote ändern.',
      },
      default: true,
    },
  ],

  onOptionChange(ctx, id, value) {
    service?.onOptionChange(id, value)
  },

  async onEnabledChange(ctx, on) {
    await service?.setEnabled(on)
  },

  async checks(ctx) {
    const t = ctx.text
    if (!ownApp() || !service) {
      return [{ id: 'platform', icon: 'alert', required: true, state: 'error', title: t('Not on this system', 'Nicht auf diesem System'), detail: t('Telegram Remote runs in the Void Code app on Windows and Linux.', 'Telegram Remote läuft in der App von Void Code unter Windows und Linux.') }]
    }
    const view = await service.checkState()
    const checks = []

    const v = view.verified ?? {}
    const bot = view.bot
    const tokenCheck = {
      id: 'token',
      icon: 'check',
      required: true,
      title: t('Your bot', 'Dein Bot'),
      description: t(
        'A bot of your own in Telegram. Its key is stored encrypted and never leaves this PC.',
        'Ein eigener Bot in Telegram. Sein Schlüssel wird verschlüsselt gespeichert und verlässt diesen PC nie.',
      ),
      tech: ownLinux()
        ? t('Made with @BotFather. The token lies in the keyring of your user account.', 'Angelegt mit @BotFather. Der Token liegt im Schlüsselbund deines Benutzerkontos.')
        : t('Made with @BotFather. The token is encrypted for your Windows account (DPAPI).', 'Angelegt mit @BotFather. Der Token ist für dein Windows-Konto verschlüsselt (DPAPI).'),
    }
    const waits = view.connection?.state
    if (waits === 'no_keyring' || waits === 'keyring_locked') {
      checks.push({ ...tokenCheck, state: 'error', detail: keyringText(t, waits) })
    } else if (view.secretsError) {
      checks.push({ ...tokenCheck, state: 'error', action: 'wizard', detail: unreadable(t) })
    } else if (!view.configured) {
      checks.push({ ...tokenCheck, state: 'missing', action: 'wizard', detail: t('Not set up yet.', 'Noch nicht eingerichtet.') })
    } else if (v.ok === false) {
      checks.push({ ...tokenCheck, state: 'error', action: 'wizard', detail: t('Telegram refuses the token (revoked in @BotFather?).', 'Telegram lehnt den Token ab (bei @BotFather erneuert?).') })
    } else {
      // Offline, the last known bot counts: a laptop on a train should not lose its setup.
      const name = bot?.username ? `@${bot.username}` : view.token
      checks.push({ ...tokenCheck, state: 'ok', detail: v.ok ? name : t(`${name} (Telegram not reachable right now)`, `${name} (Telegram gerade nicht erreichbar)`) })
    }

    const paired = Boolean(view.owner)
    checks.push({
      id: 'paired',
      icon: 'check',
      required: true,
      title: t('Paired with your Telegram', 'Mit deinem Telegram gekoppelt'),
      description: t(
        'Only your own Telegram account may talk to the bot. Messages from anyone else are ignored.',
        'Nur dein eigenes Telegram-Konto darf mit dem Bot sprechen. Nachrichten von allen anderen werden ignoriert.',
      ),
      state: paired ? 'ok' : 'missing',
      action: paired ? null : 'wizard',
      detail: paired
        ? view.owner.username ? `@${view.owner.username}` : view.owner.name ?? t('Paired.', 'Gekoppelt.')
        : t('Not paired yet.', 'Noch nicht gekoppelt.'),
    })

    const t3 = view.t3?.state ?? 'off'
    checks.push({
      id: 't3',
      icon: 'plugin',
      required: false,
      title: t('Access to your threads', 'Zugriff auf deine Threads'),
      description: t(
        'Void Code reads the state of your threads and passes your answers on.',
        'Void Code liest den Stand deiner Threads und gibt deine Antworten weiter.',
      ),
      tech: t(
        'With a session of its own on the local server, which ends when Void Code closes.',
        'Mit einer eigenen Sitzung am lokalen Server, die endet, wenn Void Code schließt.',
      ),
      ...(t3 === 'ready'
        ? { state: 'ok', detail: t('Connected.', 'Verbunden.') }
        : t3 === 'connecting'
          ? { state: 'warning', detail: t('Connecting…', 'Verbindet…') }
          : t3 === 'no-access'
            ? { state: 'error', detail: t('Void Code did not let it in. Restart Void Code.', 'Void Code hat den Zugang abgelehnt. Starte Void Code neu.') }
            : t3 === 'offline'
              ? { state: 'warning', detail: t('Not reachable right now; Void Code keeps trying.', 'Gerade nicht erreichbar; Void Code versucht es weiter.') }
              : { state: 'skipped', detail: t('Starts when Telegram Remote is switched on.', 'Startet, wenn Telegram Remote eingeschaltet ist.') }),
    })

    checks.push(connectionCheck(t, view))

    checks.push({
      id: 'agents',
      icon: 'plugin',
      required: false,
      state: 'skipped',
      title: t('Agents can write to you', 'Agents können dir schreiben'),
      description: t('Agents sending you messages on their own comes with a later version.', 'Dass Agents dir von sich aus schreiben, kommt mit einer späteren Version.'),
      detail: t('Coming later.', 'Kommt später.'),
    })
    return checks
  },

  actions: {
    wizard: {
      label: { en: 'Set up', de: 'Einrichten' },
      title: { en: 'Set up Telegram Remote', de: 'Telegram Remote einrichten' },
      kind: 'primary',
      placement: 'check',
      // The panel watches the service's state and opens its three steps (bot, pairing, done) when asked.
      async run(ctx, op) {
        op.progress({ en: 'Opening the setup…', de: 'Die Einrichtung wird geöffnet…' })
        need().requestWizard('setup')
      },
    },

    import: {
      label: { en: 'Import from file', de: 'Aus Datei übernehmen' },
      description: {
        en: 'Take over a bot you already use with another program (for example telegram.local.json).',
        de: 'Einen Bot übernehmen, den du schon mit einem anderen Programm nutzt (zum Beispiel telegram.local.json).',
      },
      kind: 'secondary',
      placement: 'row',
      async run(ctx, op) {
        op.progress({ en: 'Opening the import…', de: 'Der Import wird geöffnet…' })
        need().requestWizard('import')
      },
    },

    'setup-bot': {
      label: { en: 'Set up the bot again', de: 'Bot neu einrichten' },
      description: {
        en: 'Writes the commands, the description and the name "Void Code · <PC>" to the bot again.',
        de: 'Schreibt die Befehle, die Beschreibung und den Namen „Void Code · <PC>“ neu in den Bot.',
      },
      kind: 'secondary',
      placement: 'row',
      available: view => view.checks.some(c => c.id === 'token' && c.state === 'ok'),
      async run(ctx, op) {
        op.progress({ en: 'Setting up the bot…', de: 'Der Bot wird eingerichtet…' })
        const r = await need().setupBot()
        if (r.error === 'test_copy') throw userError('A test copy of Void Code never changes your bot.', 'Eine Testkopie von Void Code ändert deinen Bot nie.')
        for (const [step, state] of Object.entries(r.steps ?? {})) op.log(`${step}: ${state}`)
        if (!r.ok) throw userError('Some steps failed; see the log.', 'Einige Schritte sind fehlgeschlagen; siehe Protokoll.')
      },
    },
  },
}
