// Void Code on Linux: names of its own in T3 Code's Linux parts and in its packages, the AppImage and the .deb (used by
// apply-source.mjs). With T3 Code's names both apps would share one start menu entry, one icon and one script that opens
// links. T3 Code's own tests of these places change along with them.
//
// Not here, on purpose: the window's origin t3code://app (electron/ElectronProtocol.ts), and com.t3tools.SnapShot, the
// address people with Niri have in their own configuration (snapShot/linuxCaptureSession.ts).
import fs from 'node:fs'

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

/** The desktop id: the name of the start menu entry, of the icon and of the window (WM_CLASS, Wayland app id). */
export const DESKTOP_ID = 'dev.vpex.voidcode'
export const PROGRAM = 'void-code'
export const METAINFO = `apps/desktop/resources/linux/${DESKTOP_ID}.metainfo.xml`
export const COPYRIGHT = 'apps/desktop/resources/linux/copyright'
/** The oldest glibc the packages ask for: Ubuntu 22.04 has 2.35, Debian 12 has 2.36. */
export const GLIBC = '2.34'

/** Void Code's extension for GNOME: its id and its address on D-Bus. */
export const GNOME_EXTENSION = 'snap-shot@voidcode.vpex.dev'
export const GNOME_SERVICE = 'VoidCodeSnapShot'

const BUILD = 'scripts/build-desktop-artifact.ts'

export function applyLinux(edit, editAll) {
  packages(edit)
  desktop(edit)
  captureHelpers(edit)
  tests(edit, editAll)
}

/** Files of ours in T3 Code's folder for the .deb: what software centers show, and the licences of everything inside. */
export const linuxFiles = () => new Map([
  [METAINFO, read(`./assets/linux/${DESKTOP_ID}.metainfo.xml`)],
  [COPYRIGHT, ['../LICENSE', '../NOTICE', '../LICENSE-T3-CODE'].map(file => read(file).trim()).join(`\n\n${'-'.repeat(100)}\n\n`) + '\n'],
])

function packages(edit) {
  edit(BUILD,
    // node-pty brings a finished terminal part that runs from glibc 2.28 on. The one compiled during the build needs the
    // glibc of the build machine, and node-pty would take that one first.
    ['// Linux builds node-pty from source; its prebuilds target other platforms.\nexport const LINUX_FILE_EXCLUSIONS = [\n  ...MAC_FILE_EXCLUSIONS,\n',
      '// Void Code ships node-pty\'s own Linux prebuild: one built here would need the glibc of this machine.\nexport const LINUX_FILE_EXCLUSIONS = [\n  ...MAC_FILE_EXCLUSIONS,\n  "!**/node_modules/node-pty/build/**/*",\n'],
    ['      executableName: "t3code",\n', `      executableName: "${PROGRAM}",\n`],
    ['      maintainer: "T3 Tools <hello@t3.codes>",\n      protocols: [\n        {\n          name: "T3 Code",\n          schemes: ["t3code", "t3code-dev"],\n',
      '      maintainer: "Void Code <void-code@users.noreply.github.com>",\n      protocols: [\n        {\n          name: "Void Code",\n          schemes: ["voidcode"],\n'],
    // The .deb names this one; on Windows it stands in no place anybody sees, and stays as it is there.
    ['    license: "MIT",\n    homepage: ', '    license: options.platform === "linux" ? "Void Code License" : "MIT",\n    homepage: '],
    ['          StartupWMClass: "com.t3tools.T3Code",\n', `          StartupWMClass: "${DESKTOP_ID}",\n`],
    ['          updateChannel === "nightly" ? "T3-Code-Nightly-${arch}.${ext}" : "T3-Code-${arch}.${ext}",\n',
      '          updateChannel === "nightly"\n            ? "Void-Code-Nightly-${arch}.${ext}"\n            : "Void-Code-${arch}.${ext}",\n'],
    ['        `${path.join(repoRoot, "apps/desktop/resources/linux/com.t3tools.t3code.metainfo.xml")}=/usr/share/metainfo/com.t3tools.t3code.metainfo.xml`,\n        `${path.join(repoRoot, "LICENSE")}=/usr/share/doc/t3code/copyright`,\n',
      `        \`\${path.join(repoRoot, "${METAINFO}")}=/usr/share/metainfo/${DESKTOP_ID}.metainfo.xml\`,\n        \`\${path.join(repoRoot, "${COPYRIGHT}")}=/usr/share/doc/${PROGRAM}/copyright\`,\n`])
  edit('scripts/linux-glibc.ts',
    ['// Both Linux release jobs build on Ubuntu 24.04; this is a build ceiling, not a distro support promise.\nconst GLIBC_BUILD_CEILING = "2.39";\n',
      `// Void Code runs from Ubuntu 22.04 and Debian 12 on: whatever needs a newer glibc stops the build.\nconst GLIBC_BUILD_CEILING = "${GLIBC}";\n`])
  // Node writes the prepared cache for its owner only, and in the .deb that is root: without this every start of an
  // installed Void Code compiles the server anew.
  edit('scripts/linux-after-pack.ts',
    ['  await removeSharedWriteAccess(context.appOutDir);\n', '  await removeSharedWriteAccess(context.appOutDir);\n  await shareServerCompileCache(context.appOutDir);\n'],
    ['// Walks by hand: recursive readdir follows directory symlinks out of the app folder.\n',
      `/** Void Code: every user may read the prepared server cache, not only root, who owns it once installed. */
export async function shareServerCompileCache(appOutDir: string): Promise<void> {
  const folder = NodePath.join(appOutDir, "resources", "server-compile-cache");
  const files = await NodeFSP.readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (files === undefined) return;
  await NodeFSP.chmod(folder, 0o755);
  for (const file of files) await NodeFSP.chmod(NodePath.join(folder, file), 0o644);
}

// Walks by hand: recursive readdir follows directory symlinks out of the app folder.
`])
}

function desktop(edit) {
  edit('apps/desktop/src/app/DesktopEarlyElectronStartup.ts',
    ['  isDevelopment ? "com.t3tools.T3Code.Development.desktop" : "com.t3tools.T3Code.desktop";\n',
      `  isDevelopment ? "${DESKTOP_ID}.Development.desktop" : "${DESKTOP_ID}.desktop";\n`])
  // Links other programs open lead to voidcode://, as on Windows; getDesktopScheme() names the window's own address.
  // The .deb is started by its command, whose path has no space (voidProgramForLinks.ts).
  edit('apps/desktop/src/app/DesktopLinuxUrlHandler.ts',
    ['import * as ElectronProtocol from "../electron/ElectronProtocol.ts";\n', 'import { programForLinks } from "./voidProgramForLinks.ts";\n'],
    ['    let execTarget = launcherPath ?? process.execPath;\n', '    let execTarget = launcherPath ?? programForLinks(process.execPath);\n'],
    ['  const scheme = ElectronProtocol.getDesktopScheme(environment.isDevelopment);\n', '  const scheme = "voidcode";\n'],
    ['    "# Written by T3 Code: opens links', '    "# Written by Void Code: opens links'],
    // Backport 0234: the script starts the AppImage with the user's own data folder.
    ['[`[ -n "$T3CODE_HOME" ] || export T3CODE_HOME=${shellWord(', '[`[ -n "$VOIDCODE_HOME" ] || export VOIDCODE_HOME=${shellWord('])
  edit('apps/desktop/src/app/DesktopPreReadyPlatform.ts',
    ['          Option.getOrUndefined(linuxDesktopEntryConfig.launcherPath) ?? process.execPath;\n', '          Option.getOrUndefined(linuxDesktopEntryConfig.launcherPath) ??\n          programForLinks(process.execPath);\n'],
    ['import * as ElectronProtocol from "../electron/ElectronProtocol.ts";\n', 'import * as ElectronProtocol from "../electron/ElectronProtocol.ts";\nimport { programForLinks } from "./voidProgramForLinks.ts";\n'],
    ['            scheme: ElectronProtocol.getDesktopScheme(linux.isDevelopment),\n', '            scheme: "voidcode",\n'],
    ['  t3Home: trimmedString("T3CODE_HOME"),\n', '  t3Home: trimmedString("VOIDCODE_HOME"),\n'])
  // Backport 0238: the name bash gives itself in its messages while it starts the app anew on X11.
  edit('apps/desktop/src/app/DesktopWaylandOutputWorker.ts',
    ['        "t3code",\n        process.env.APPIMAGE || process.execPath,\n', `        "${PROGRAM}",\n        process.env.APPIMAGE || process.execPath,\n`])
}

// The helpers that take a picture of the window in use. The app puts them into the user's folders, where T3 Code's lie
// under T3 Code's names: with those, the app started last would replace the other one's, and GNOME, which knows one
// extension per id, would serve only one of them. Both sides of every name change together.
function captureHelpers(edit) {
  const SNAP = 'apps/desktop/src/snapShot', GNOME = 'apps/desktop/gnome-extension'
  // Windows and macOS keep the folder they have.
  edit('apps/desktop/src/compileCache.ts',
    ['        ? process.env.XDG_CACHE_HOME || NodePath.join(NodeOS.homedir(), ".cache")\n        : NodeOS.tmpdir();\n    const directory = NodePath.join(cacheRoot, "t3code", "compile-cache");\n',
      '        ? NodePath.join(\n            process.env.XDG_CACHE_HOME || NodePath.join(NodeOS.homedir(), ".cache"),\n            "void-code",\n          )\n        : NodePath.join(NodeOS.tmpdir(), "t3code");\n    const directory = NodePath.join(cacheRoot, "compile-cache");\n'])
  edit(`${SNAP}/HyprlandSnapShot.ts`,
    ['  return NodePath.join(paths.dataHome, "t3code", "hyprland-capture", HYPRLAND_CAPTURE_EXECUTABLE);\n',
      '  return NodePath.join(\n    paths.dataHome,\n    "void-code",\n    "hyprland-capture",\n    HYPRLAND_CAPTURE_EXECUTABLE,\n  );\n'])
  edit(`${SNAP}/KdeSnapShot.ts`,
    ['const DESKTOP_FILE = "com.t3tools.T3Code.KdeCapture.desktop";\n', `const DESKTOP_FILE = "${DESKTOP_ID}.KdeCapture.desktop";\n`],
    ['const MARKER = "X-T3Code-Capture-Helper=true";\n', 'const MARKER = "X-VoidCode-Capture-Helper=true";\n'],
    ['NodePath.join(paths.dataHome, "t3code", "kde-capture"', 'NodePath.join(paths.dataHome, "void-code", "kde-capture"'],
    ['    "Name=T3 Code SnapShots",\n', '    "Name=Void Code SnapShots",\n'])
  edit(`${SNAP}/GnomeCaptureSetup.ts`, ['NodePath.join(dataHome, "t3code", "extension-backups")', 'NodePath.join(dataHome, "void-code", "extension-backups")'])
  edit(`${SNAP}/LinuxSnapShot.ts`,
    ['const EXTENSION = "org.gnome.Shell.Extensions.T3SnapShot";\n', `const EXTENSION = "org.gnome.Shell.Extensions.${GNOME_SERVICE}";\n`],
    ['const EXTENSION_PATH = "/org/gnome/Shell/Extensions/T3SnapShot";\n', `const EXTENSION_PATH = "/org/gnome/Shell/Extensions/${GNOME_SERVICE}";\n`])
  edit(`${GNOME}/bundle.json`, ['  "uuid": "snap-shot@t3.codes",\n', `  "uuid": "${GNOME_EXTENSION}",\n`])
  edit(`${GNOME}/metadata.json`,
    ['  "uuid": "snap-shot@t3.codes",\n  "name": "T3 Code SnapShots",\n  "description": "Allows T3 Code to capture the focused window, identify it for optional accessibility text, and animate it into T3 Code. ',
      `  "uuid": "${GNOME_EXTENSION}",\n  "name": "Void Code SnapShots",\n  "description": "Allows Void Code to capture the focused window, identify it for optional accessibility text, and animate it into Void Code. `],
    ['  "url": "https://github.com/pingdotgg/t3code"\n', '  "url": "https://github.com/Vipex9999/void-code"\n'])
  // The extension hands a picture only to programs it knows, by their desktop id: Void Code's gives none to T3 Code.
  edit(`${GNOME}/captureService.js`,
    ['  "com.t3tools.T3Code.SnapShot",\n  "com.t3tools.T3Code.Development.SnapShot",\n', `  "${DESKTOP_ID}.SnapShot",\n  "${DESKTOP_ID}.Development.SnapShot",\n`],
    ['"Only T3 Code may request a snapshot."', '"Only Void Code may request a snapshot."'])
  edit(`${GNOME}/captureFeedback.js`, ['"T3 Code\'s window is not available for activation."', '"Void Code\'s window is not available for activation."'])
  edit(`${GNOME}/extension.js`,
    ['const NAME = "org.gnome.Shell.Extensions.T3SnapShot";\n', `const NAME = "org.gnome.Shell.Extensions.${GNOME_SERVICE}";\n`],
    ['const PATH = "/org/gnome/Shell/Extensions/T3SnapShot";\n', `const PATH = "/org/gnome/Shell/Extensions/${GNOME_SERVICE}";\n`],
    ['export default class T3SnapShotExtension extends', 'export default class VoidCodeSnapShotExtension extends'])
  // What the two small programs answer when something goes wrong; the app shows it.
  edit('native/kde-snap-shot/src/main.rs', ['"KDE could not identify the T3 Code window to activate"', '"KDE could not identify the Void Code window to activate"'])
  edit('native/hyprland-snap-shot/src/ipc.rs',
    ['"More than one T3 Code window matches the capture destination."', '"More than one Void Code window matches the capture destination."'],
    ['"Hyprland could not focus T3 Code."', '"Hyprland could not focus Void Code."'],
    ['    let not_visible = "T3 Code did not become visible.";\n', '    let not_visible = "Void Code did not become visible.";\n'],
    ['            "T3 Code did not become visible."\n', '            "Void Code did not become visible."\n'])
}

function tests(edit, editAll) {
  edit('apps/desktop/gnome-extension/captureService.test.js', ['rejects.toThrow("Only T3 Code");', 'rejects.toThrow("Only Void Code");'])
  editAll('apps/desktop/src/app/DesktopLinuxUrlHandler.test.ts',
    ['com.t3tools.T3Code', DESKTOP_ID], ['x-scheme-handler/t3code', 'x-scheme-handler/voidcode'], ['scheme: "t3code"', 'scheme: "voidcode"'], ['T3CODE_HOME', 'VOIDCODE_HOME'])
  editAll('apps/desktop/src/app/DesktopPreReadyPlatform.test.ts',
    ['com.t3tools.T3Code', DESKTOP_ID], ['x-scheme-handler/t3code', 'x-scheme-handler/voidcode'], ['"Name=T3 Code (Beta)"', '"Name=Void Code"'], ['T3CODE_HOME', 'VOIDCODE_HOME'])
  edit('scripts/linux-glibc.test.ts', ['.rejects.toThrow(/helper.*GLIBC_2\\.40.*2\\.39/s);', `.rejects.toThrow(/helper.*GLIBC_2\\.40.*${GLIBC.replace('.', '\\.')}/s);`])
}
