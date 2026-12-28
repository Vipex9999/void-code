// Void Code on Linux: names of its own in T3 Code's Linux parts and in its packages, the AppImage and the .deb (used by
// apply-source.mjs). With T3 Code's names both apps would share one start menu entry, one icon and one script that opens
// links. T3 Code's own tests of these places change along with them.
//
// Not here, on purpose: the window's origin t3code://app (electron/ElectronProtocol.ts), and the helpers that take
// pictures of windows, which still carry T3 Code's names beside ours.
import fs from 'node:fs'

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

/** The desktop id: the name of the start menu entry, of the icon and of the window (WM_CLASS, Wayland app id). */
export const DESKTOP_ID = 'dev.vpex.voidcode'
export const PROGRAM = 'void-code'
export const METAINFO = `apps/desktop/resources/linux/${DESKTOP_ID}.metainfo.xml`
export const COPYRIGHT = 'apps/desktop/resources/linux/copyright'
/** The oldest glibc the packages ask for: Ubuntu 22.04 has 2.35, Debian 12 has 2.36. */
export const GLIBC = '2.34'

const BUILD = 'scripts/build-desktop-artifact.ts'

export function applyLinux(edit, editAll) {
  packages(edit)
  desktop(edit)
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
    ['    "# Written by T3 Code: opens links', '    "# Written by Void Code: opens links'])
  edit('apps/desktop/src/app/DesktopPreReadyPlatform.ts',
    ['          Option.getOrUndefined(linuxDesktopEntryConfig.launcherPath) ?? process.execPath;\n', '          Option.getOrUndefined(linuxDesktopEntryConfig.launcherPath) ??\n          programForLinks(process.execPath);\n'],
    ['import * as ElectronProtocol from "../electron/ElectronProtocol.ts";\n', 'import * as ElectronProtocol from "../electron/ElectronProtocol.ts";\nimport { programForLinks } from "./voidProgramForLinks.ts";\n'],
    ['            scheme: ElectronProtocol.getDesktopScheme(linux.isDevelopment),\n', '            scheme: "voidcode",\n'])
  // The GNOME extension hands a picture of a window only to programs it knows, by their desktop id. T3 Code's names
  // stay: both apps bring the same extension, and whichever installed it serves both.
  edit('apps/desktop/gnome-extension/captureService.js',
    ['export const CLIENT_NAMES = [\n', `export const CLIENT_NAMES = [\n  "${DESKTOP_ID}.SnapShot",\n  "${DESKTOP_ID}.Development.SnapShot",\n`])
}

function tests(edit, editAll) {
  editAll('apps/desktop/src/app/DesktopLinuxUrlHandler.test.ts',
    ['com.t3tools.T3Code', DESKTOP_ID], ['x-scheme-handler/t3code', 'x-scheme-handler/voidcode'], ['scheme: "t3code"', 'scheme: "voidcode"'])
  editAll('apps/desktop/src/app/DesktopPreReadyPlatform.test.ts',
    ['com.t3tools.T3Code', DESKTOP_ID], ['x-scheme-handler/t3code', 'x-scheme-handler/voidcode'], ['"Name=T3 Code (Beta)"', '"Name=Void Code"'])
  edit('scripts/linux-glibc.test.ts', ['.rejects.toThrow(/helper.*GLIBC_2\\.40.*2\\.39/s);', `.rejects.toThrow(/helper.*GLIBC_2\\.40.*${GLIBC.replace('.', '\\.')}/s);`])
}
