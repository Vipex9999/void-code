// Cloud Sync as a Void Code extension (contract: void/extensions/host.mjs). The service does the work (service.mjs) and
// the engine below it (lib/engine.mjs); here is only the switch, which is off until the user turns it on. While it is
// off there is no port, no open file and no thread that is read.
import { createCloudSyncService } from './service.mjs'

let service = null

export default {
  version: '1.0.0',

  async start(ctx) {
    // The access to the cloud is kept safe by Windows (lib/secrets.mjs); other systems come later.
    if (process.platform !== 'win32') return
    service = createCloudSyncService({ dataDir: ctx.paths.data, enabled: ctx.enabledNow })
    await service.settle()
  },

  defaultEnabled: () => false,

  onEnabledChange: () => service?.settle(),
  // While another Void Code answered, the switch may have been turned there.
  onTakeOver: () => service?.settle(),

  checks(ctx) {
    const t = ctx.text
    if (!service) return [{ id: 'platform', icon: 'alert', required: true, state: 'error', title: t('Windows only', 'Nur Windows'), detail: t('Cloud Sync works on Windows for now.', 'Cloud Sync läuft vorerst nur unter Windows.') }]
    const status = service.status()
    const cloud = { id: 'cloud', icon: 'check', required: false, title: t('Your cloud', 'Deine Cloud'), description: t('The threads lie there encrypted, readable only with your password.', 'Dort liegen die Threads verschlüsselt, lesbar nur mit deinem Passwort.') }
    if (!status) return [{ ...cloud, state: 'skipped', detail: t('Starts when Cloud Sync is switched on.', 'Startet, wenn Cloud Sync eingeschaltet ist.') }]
    if (status.state !== 'ready') return [{ ...cloud, state: status.error ? 'error' : 'skipped', detail: status.error ? t('Cloud Sync could not start.', 'Cloud Sync konnte nicht starten.') : t('Starting…', 'Startet…') }]
    return [{ ...cloud, state: status.connected ? 'ok' : 'missing', detail: status.connected ? t('Connected.', 'Verbunden.') : t('Not connected yet.', 'Noch nicht verbunden.') }]
  },
}
