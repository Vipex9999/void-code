// On which systems a feature is there. feature.json "platforms" names them (["win32"]); without it a feature is there
// everywhere.
//
// "Linux" means Void Code's own app on Linux. A second server that Void Code on Windows runs in the WSL says "linux" too,
// but it is a plain Node.js without Electron; there everything stays as it is.

/** Whether this is the server of Void Code's own app on Linux. */
export const ownLinux = ({ platform = process.platform, electron = process.versions.electron } = {}) => platform === 'linux' && Boolean(electron)

/** Whether this is the server of Void Code's own app, on Windows or on Linux: only there are the user's desktop and keyring. */
export const ownApp = system => (system?.platform ?? process.platform) === 'win32' || ownLinux(system)

/** Whether the feature is there on this system. `system`: { platform, electron }, for the tests. */
export const isSupported = (meta, system) => !ownLinux(system) || !Array.isArray(meta?.platforms) || meta.platforms.includes('linux')
