// Cloud Sync as a Void Code extension (contract: void/extensions/host.mjs). The service does the work (service.mjs) and
// the engine below it (lib/engine.mjs); here is only the switch, which is off until the user turns it on. While it is
// off there is no port, no open file and no thread that is read.
import { ownApp } from '../../extensions/platform.mjs'
import { KEYRING_TEXTS } from '../../extensions/secrets/keyring.mjs'
import { createCloudSyncService } from './service.mjs'

let service = null

export default {
  version: '1.0.0',

  async start(ctx) {
    // The access to the cloud is kept safe by Windows or by the keyring of Linux (lib/secrets.mjs), and only the app itself
    // gets there: a server in a WSL starts nothing.
    if (!ownApp()) return
    service = createCloudSyncService({ dataDir: ctx.paths.data, enabled: ctx.enabledNow })
    await service.settle()
  },

  defaultEnabled: () => false,

  onEnabledChange: () => service?.settle(),
  // While another Void Code answered, the switch may have been turned there.
  onTakeOver: () => service?.settle(),

  checks(ctx) {
    const t = ctx.text
    if (!service) return [{ id: 'platform', icon: 'alert', required: true, state: 'error', title: t('Only in the app', 'Nur in der App'), detail: t('Cloud Sync runs in the Void Code app on Windows and Linux.', 'Cloud Sync läuft in der App von Void Code unter Windows und Linux.') }]
    const status = service.status()
    const cloud = { id: 'cloud', icon: 'check', required: false, title: t('Your cloud', 'Deine Cloud'), description: t('The threads lie there encrypted, readable only with your password.', 'Dort liegen die Threads verschlüsselt, lesbar nur mit deinem Passwort.') }
    if (!status) return [{ ...cloud, state: 'skipped', detail: t('Starts when Cloud Sync is switched on.', 'Startet, wenn Cloud Sync eingeschaltet ist.') }]
    if (status.state !== 'ready') return [{ ...cloud, state: status.error ? 'error' : 'skipped', detail: status.error ? t('Cloud Sync could not start.', 'Cloud Sync konnte nicht starten.') : t('Starting…', 'Startet…') }]
    const keyring = status.storage === 'no_keyring' ? [{ id: 'keyring', icon: 'alert', required: true, state: 'error', title: t('Keyring', 'Schlüsselbund'), detail: t(KEYRING_TEXTS.no_keyring.en, KEYRING_TEXTS.no_keyring.de) }] : []
    return [...keyring, { ...cloud, state: status.connected ? 'ok' : 'missing', detail: status.connected ? t('Connected.', 'Verbunden.') : t('Not connected yet.', 'Noch nicht verbunden.') }]
  },
}
