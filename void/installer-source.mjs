// The Windows installer: an old Void Code (installed under T3 Code's app id) leaves when the new one is in place, and
// a real uninstall cleans up after itself (used by apply-source.mjs). The reasons stand in assets/installer/void-code.nsh.
import fs from 'node:fs'

export const INSTALLER = 'apps/desktop/resources/installer.nsh'
export const installerText = () => fs.readFileSync(new URL('./assets/installer/void-code.nsh', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const RELAUNCH = '  # The template relaunches after a silent install only with --force-run, which WinGet does not pass.\n'

export function applyInstaller(edit) {
  edit(INSTALLER,
    ['!macro customInstall\n', `${installerText().trimEnd()}\n\n!macro customInstall\n`],
    // Before the app starts, so no process of the old copy is left when it moves the data.
    [RELAUNCH, `  !insertmacro voidLeaveOldIdentity\n\n${RELAUNCH}`])
}
