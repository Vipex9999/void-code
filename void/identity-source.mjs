// Void Code's own identity in T3 Code's source: data folder, app id, profile, command, services, links (used by
// apply-source.mjs). T3 Code can be installed next to Void Code, so nothing here may read, write or start anything of T3's.
// T3 Code's own tests of these places change along with them.
import fs from 'node:fs'
import path from 'node:path'

export function applyIdentity(edit, editAll) {
  home(edit, editAll)
  desktop(edit, editAll)
  command(edit, editAll)
  service(edit, editAll)
  links(edit, editAll)
  afterMove(edit)
  tests(edit, editAll)
}

/** `~/.void`, or VOIDCODE_HOME. Every reader changes: one left behind would open the T3 app's data. */
function home(edit, editAll) {
  edit('apps/desktop/src/app/DesktopStatePaths.ts', ['    input.joinPath(input.homeDirectory, ".t3"),\n', '    input.joinPath(input.homeDirectory, ".void"),\n'])
  edit('apps/desktop/src/app/DesktopConfig.ts', ['  t3Home: trimmedString("T3CODE_HOME"),\n', '  t3Home: trimmedString("VOIDCODE_HOME"),\n'])
  edit('apps/desktop/src/app/DesktopEarlyElectronStartup.ts', ['Option.fromUndefinedOr(input.env.T3CODE_HOME)', 'Option.fromUndefinedOr(input.env.VOIDCODE_HOME)'])
  editAll(['apps/desktop/src/backend/DesktopBackendManager.ts', 'apps/desktop/scripts/electron-launcher.mjs'], ['T3CODE_HOME', 'VOIDCODE_HOME'])

  edit('apps/server/src/os-jank.ts', ['    return join(yield* HostProcess.HomeDirectory, ".t3");\n', '    return join(yield* HostProcess.HomeDirectory, ".void");\n'])
  edit('apps/server/src/cli/browser.ts',
    ['/** Under sudo, an unspecified home uses the invoking user\'s ~/.t3. */', '/** Under sudo, an unspecified home uses the invoking user\'s ~/.void. */'],
    ['  return home ? path.join(home, ".t3") : yield* resolveBaseDir(undefined);\n', '  return home ? path.join(home, ".void") : yield* resolveBaseDir(undefined);\n'],
    ['?? env.T3CODE_HOME;', '?? env.VOIDCODE_HOME;'],
    ['env.T3CODE_HOME !== undefined', 'env.VOIDCODE_HOME !== undefined'])
  editAll([
    'apps/server/src/cli/app.ts', 'apps/server/src/cli/config.ts', 'apps/server/src/cli/pair.ts', 'apps/server/src/cli/theme.ts',
    'apps/server/src/cli/trace.ts', 'apps/server/src/cli/triage.ts', 'apps/server/src/cloud/serviceProtocol.ts', 'apps/server/src/serviceLauncher.ts',
    'apps/server/src/project/ManagedProjectFolders.ts', 'apps/server/src/testUtils/managedServiceEnv.setup.ts', 'apps/web/src/versionSkew.ts',
    // Build and smoke scripts start the built app and server, which look for the new name.
    'scripts/prepare-server-compile-cache.cjs', 'scripts/smoke-cli-archive.ts', 'scripts/smoke-desktop-app.ts',
  ], ['T3CODE_HOME', 'VOIDCODE_HOME'])

  // What an agent and the user read about where the server keeps its files.
  editAll('apps/server/src/workflows/Workflows.ts', ['its T3 home (~/.t3 by default)', 'its data folder (~/.void by default)'], ['the workflows folder of its T3 home.', 'the workflows folder of its data folder.'])

  // Threads of the T3 app keep their worktrees in ~/.t3: those stay "a managed worktree" for the import of old sessions.
  edit('apps/server/src/project/AgentSessionScanner.ts',
    ['    normalized.includes("/.t3/worktrees/")\n', '    normalized.includes("/.void/worktrees/") ||\n    normalized.includes("/.t3/worktrees/")\n'])

  // T3 Code's development scripts hand the server its folder and keep their hands off the live one: both are ours here.
  // A worktree's own `.t3` (packages/shared/src/devHome.ts) keeps its name.
  editAll('scripts/dev-runner.ts', ['T3CODE_HOME', 'VOIDCODE_HOME'], ['".t3"', '".void"'], ['~/.t3', '~/.void'])
  editAll(['packages/shared/src/devHome.ts', 'scripts/metrics/server/server-metrics.ts', 'scripts/metrics/web/client-metrics.ts'], ['T3CODE_HOME', 'VOIDCODE_HOME'])
  editAll(['apps/server/scripts/migrate-dev-db.ts', 'apps/server/scripts/t3-sqlite-state.ts'], ['".t3"', '".void"'], ['~/.t3', '~/.void'])
  edit('apps/web/vite/desktopFrontend.ts', ['NodePath.join(NodeOS.homedir(), ".t3", "frontend-keys")', 'NodePath.join(NodeOS.homedir(), ".void", "frontend-keys")'])

  // The WSL backend: ~/.void in the distro as well. Void Code up to 0.1.16-void.8 kept its data in the distro's ~/.t3,
  // and only the Windows side moves its folder. So a distro that already holds Void Code's own data goes on there: a
  // runtime of ours next to a database (its web page carries our name; T3 Code's does not), and nothing in ~/.void yet.
  // T3 Code's updates delete that runtime when T3 Code uses the same distro, so the answer is written down once.
  edit('apps/desktop/src/wsl/DesktopWslEnvironment.ts',
    ['    ? \'runtime_parent="$HOME/.t3/wsl-runtime"\'\n', '    ? \'runtime_parent="$HOME/.void/wsl-runtime"\'\n'],
    ['has no absolute T3CODE_HOME, so ~/.t3 applies.', 'has no absolute VOIDCODE_HOME, so ~/.void applies.'],
    ['so the server only sees a profile-exported T3CODE_HOME if passed on.\nconst T3_HOME_LINE = `printf \'t3Home:%s\\\\n\' "\\${T3CODE_HOME:-}"`;\n',
      `so the server only sees a profile-exported VOIDCODE_HOME if passed on.
// Void Code's data from before it had its own folder stays where it is: in the distro's former home. The note in
// ~/.void/former-home still says so after T3 Code has cleaned up the runtime that shows it.
/** @public */
export const T3_HOME_LINE = [
  'void_home="\${VOIDCODE_HOME:-}"',
  'void_former="\${T3CODE_HOME:-$HOME/.t3}"',
  'void_note="$HOME/.void/former-home"',
  'void_has_data() { [ -e "$1/userdata/statev2.sqlite" ] || [ -e "$1/userdata/state.sqlite" ]; }',
  'if [ -z "$void_home" ] && ! void_has_data "$HOME/.void"; then',
  '  void_noted="$(cat "$void_note" 2>/dev/null || :)"',
  '  if [ -n "$void_noted" ] && void_has_data "$void_noted"; then',
  '    void_home="$void_noted"',
  '  elif void_has_data "$void_former" && grep -qs "Void Code" "$void_former"/wsl-runtime/*/client/index.html; then',
  '    void_home="$void_former"',
  '    { mkdir -p "$HOME/.void" && echo "$void_former" > "$void_note"; } 2>/dev/null || :',
  "  fi",
  "fi",
  "printf 't3Home:%s\\\\n' \\"$void_home\\"",
].join("\\n");
`])
  editAll('apps/desktop/src/backend/DesktopBackendConfiguration.ts', ['T3CODE_HOME', 'VOIDCODE_HOME'])
}

/** App id, installer package, profile, port. */
function desktop(edit, editAll) {
  edit('scripts/build-desktop-artifact.ts',
    ['const DESKTOP_APP_ID = "com.t3tools.t3code";\n', 'const DESKTOP_APP_ID = "dev.vpex.voidcode";\n'],
    // The package name is the program folder and the updater's cache folder: with T3's name both apps would share them.
    ['    name: "t3code",\n', '    name: "void-code",\n'],
    ['    homepage: "https://t3.codes",\n', '    homepage: "https://github.com/Vipex9999/void-code",\n'])
  edit('apps/desktop/src/app/DesktopEnvironment.ts',
    ['      isDevelopment ? "com.t3tools.t3code.dev" : "com.t3tools.t3code",\n', '      isDevelopment ? "dev.vpex.voidcode.dev" : "dev.vpex.voidcode",\n'])

  // The profile (window state, sign-ins, keys) is %APPDATA%\void-code. T3 Code's own fallbacks read the profiles of its
  // older versions; those belong to the T3 app here. The mover brings our former profile along, and a run that has to go
  // back to the former home names the former profile in VOIDCODE_PROFILE.
  edit('apps/desktop/src/app/DesktopUserData.ts',
    ['import * as Effect from "effect/Effect";\n', 'import * as HostProcess from "@t3tools/shared/HostProcess";\nimport * as Effect from "effect/Effect";\n'],
    ['export const resolveUserDataPath = Effect.fn(', `/** A folder name only: a path here would put the profile anywhere. */
export const voidProfileName = (env: NodeJS.ProcessEnv): string => {
  const name = env.VOIDCODE_PROFILE?.trim() ?? "";
  return /^[\\w-][\\w. ()-]*$/.test(name) ? name : "void-code";
};

export const resolveUserDataPath = Effect.fn(`],
    ['      : { current: "t3code-v2", legacy: "T3 Code (Alpha)" };\n',
      '      : { current: voidProfileName(yield* HostProcess.Environment), legacy: "" };\n'],
    [`    // Chromium databases require their own profile for each running version.
    if (input.platform !== "win32") return destinationPath;
    const destinationState = path.join(destinationPath, "Local State");
    if (yield* inspect(destinationState)) return destinationPath;
    const legacyState = path.join(legacyPath, "Local State");
    const sourceState = (yield* inspect(legacyState))
      ? legacyState
      : path.join(input.appDataDirectory, "t3code", "Local State");
    if (!(yield* inspect(sourceState))) return destinationPath;
    // Windows safeStorage keys live here. Copy only these preferences, never locked databases.
    const state = yield* fs
      .readFileString(sourceState)
      .pipe(
        Effect.mapError((cause) =>
          DesktopUserDataInitializationError.fromFileSystem(cause, "read", sourceState),
        ),
      );
    yield* fs
      .makeDirectory(destinationPath, { recursive: true })
      .pipe(
        Effect.mapError((cause) =>
          DesktopUserDataInitializationError.fromFileSystem(
            cause,
            "create-directory",
            destinationPath,
          ),
        ),
      );
    yield* fs.writeFileString(destinationState, state, { flag: "wx" }).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "AlreadyExists",
        () => Effect.void,
      ),
      Effect.mapError((cause) =>
        DesktopUserDataInitializationError.fromFileSystem(cause, "write", destinationState),
      ),
    );
    return destinationPath;
`, '    // Void Code: T3 Code\'s older profiles belong to the T3 app and are never read.\n    return destinationPath;\n'])
  edit('apps/desktop/src/app/DesktopLegacyLocalStorage.ts',
    ['const V1_PROFILE_NAMES = ["T3 Code (Alpha)", "t3code"];\n',
      '// Void Code: these profiles belong to the T3 app, so there is nothing to import.\nconst V1_PROFILE_NAMES: ReadonlyArray<string> = [];\n'])

  // T3 Code starts looking at port 3773. Both apps side by side would take turns there, so a fresh Void Code starts 100
  // higher. An install that moved over keeps 3773 first: paired phones know that address.
  edit('apps/desktop/src/app/DesktopApp.ts',
    ['import * as Effect from "effect/Effect";\n', 'import * as Effect from "effect/Effect";\nimport * as FileSystem from "effect/FileSystem";\nimport * as Path from "effect/Path";\n'],
    ['const DEFAULT_DESKTOP_BACKEND_PORT = 3773;\n', 'const DEFAULT_DESKTOP_BACKEND_PORT = 3873;\nconst MOVED_DESKTOP_BACKEND_PORT = 3773;\n'],
    ['const resolveDesktopBackendPort = Effect.fn("resolveDesktopBackendPort")(function* (\n  configuredPort: Option.Option<number>,\n) {\n',
      `const firstDesktopBackendPort = Effect.fn("firstDesktopBackendPort")(function* (baseDir: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const moved = yield* fileSystem
    .exists(path.join(baseDir, "void", "moved-from-t3.json"))
    .pipe(Effect.orElseSucceed(() => false));
  return moved ? MOVED_DESKTOP_BACKEND_PORT : DEFAULT_DESKTOP_BACKEND_PORT;
});

/** @public */
export const resolveDesktopBackendPort = Effect.fn("resolveDesktopBackendPort")(function* (
  configuredPort: Option.Option<number>,
  baseDir: string,
) {
`],
    ['  const net = yield* NetService.NetService;\n  for (let port = DEFAULT_DESKTOP_BACKEND_PORT; port <= MAX_TCP_PORT; port += 1) {\n',
      '  const net = yield* NetService.NetService;\n  const startPort = yield* firstDesktopBackendPort(baseDir);\n  for (let port = startPort; port <= MAX_TCP_PORT; port += 1) {\n'],
    ['    startPort: DEFAULT_DESKTOP_BACKEND_PORT,\n', '    startPort,\n'],
    ['  const backendPortSelection = yield* resolveDesktopBackendPort(environment.configuredBackendPort);\n',
      '  const backendPortSelection = yield* resolveDesktopBackendPort(\n    environment.configuredBackendPort,\n    environment.baseDir,\n  );\n'],
    ['      ...(backendPortSelection.selectedByScan ? { startPort: DEFAULT_DESKTOP_BACKEND_PORT } : {}),\n', ''])

  // Tailscale's HTTPS port: both apps suggest 443. Another suggestion here would also reach whoever only switches it off
  // and on again, and their paired devices would lose the address. So the dialog says it instead.
  edit('apps/web/src/components/settings/ConnectionsSettings.tsx',
    ['import { ITEM_ROW_CLASSNAME } from "./itemRows";\n', 'import { ITEM_ROW_CLASSNAME } from "./itemRows";\nimport { VoidTailscalePortHint } from "../void/VoidOwnTexts";\n'],
    ['                    <T>Enter a port from 1 to 65535.</T>\n                  </p>\n                ) : null}\n', '                    <T>Enter a port from 1 to 65535.</T>\n                  </p>\n                ) : (\n                  <VoidTailscalePortHint />\n                )}\n'])

  // An SSH host runs T3 Code's official server, and there is no release of it called 0.1.16-void.9.
  edit('apps/desktop/src/ssh/DesktopSshEnvironment.ts',
    ['    archiveVersion: environment.appVersion,\n', '    archiveVersion: environment.appVersion.replace(/-void\\.\\d+$/, ""),\n'])

  // What the app says when something else holds its data folder: no advice to run T3 Code's CLI on it.
  edit('apps/desktop/src/backend/DesktopHomeOwner.ts',
    ['          "Another T3 Code server, such as the background service, is using this data directory, or an older background service is set up for it. Stop that server or try `t3 update`. If the older launcher cannot update, run `t3 service uninstall` and optionally reinstall with `t3 service install` from a current CLI. Use `npx t3@latest` if `t3` is missing or outdated, and pass `--base-dir` with the service\'s T3 home to each command. Then reopen T3 Code. You can also set a separate T3CODE_HOME and pair with the running server.",\n',
      '          "Another Void Code server is using this data folder. Stop that server, then reopen Void Code. You can also set a separate VOIDCODE_HOME and pair with the running server.",\n'])
  edit('apps/desktop/src/wsl/DesktopWslBackend.ts',
    ['                    "Another T3 Code server is using this distro\'s T3 home, or an older background service is set up for it. Stop that server or pair with it, or try `t3 update` in the distro. If the older launcher cannot update, run `t3 service uninstall` and optionally reinstall with `t3 service install` from a current CLI in the distro. Use `npx t3@latest` if `t3` is missing or outdated, and pass `--base-dir` with the service\'s T3 home to each command.",\n',
      '                    "Another server is using Void Code\'s data folder in this distro. Stop that server, or pair with it.",\n'])
}

// T3 Code's settings for the whole computer (T3CODE_LAN=true, T3CODE_PORT, …) are not meant for Void Code. The app drops
// them at its start (void/desktop/home.cjs, the same lists; void/tests/names.test.mjs compares them), the launcher of
// `void` before it starts the CLI. The second list also exists as VOIDCODE_…, and that value counts. An agent's thread
// id is not a setting: `void workflow` reads it, so the launcher takes it from VOID_THREAD_ID, which T3 Code never sets.
export const T3_ONLY = ['BOOTSTRAP_FD', 'MODE', 'NO_BROWSER', 'DESKTOP_WS_URL', 'CLI_PATH', 'THREAD_ID', 'DESKTOP_HOST_SCOPE', 'DESKTOP_CLI_LAUNCHER']
export const OURS_TOO = ['PORT', 'HOST', 'LAN', 'DESKTOP_LAN_HOST', 'DESKTOP_HTTPS_ENDPOINTS', 'TAILSCALE_SERVE', 'TAILSCALE_SERVE_PORT', 'TRACE_FILE', 'WORKFLOWS', 'DISABLE_AUTO_UPDATE', 'DESKTOP_APP_USER_MODEL_ID']
const tsList = names => `[\n${names.map(name => `  "${name}",\n`).join('')}]`

/** The command is `void`; `t3` belongs to T3 Code's own CLI. */
function command(edit, editAll) {
  edit('apps/desktop/src/app/DesktopCliShim.ts',
    ['const SERVER_ENTRY = "apps/server/dist/bin.mjs";\n', `const SERVER_ENTRY = "apps/server/dist/bin.mjs";

// Void Code: T3 Code's variables for the whole computer stop at the launcher; the second list has VOIDCODE_ names too.
const T3_ONLY = ${tsList(T3_ONLY)};
const OURS_TOO = ${tsList(OURS_TOO)};
`],
    ['"Written by T3 Code: runs the desktop app\'s bundled t3 CLI."', '"Written by Void Code: runs the desktop app\'s bundled void CLI."'],
    ['"T3 Code has moved or been removed. Open the app once to update this command."', '"Void Code has moved or been removed. Open the app once to update this command."'],
    ['      `set "T3CODE_CLI_PATH=${cmdText(input.shimPath)}"`,\n      `if not defined T3CODE_HOME set "T3CODE_HOME=${cmdText(input.t3Home)}"`,\n',
      '      `set "VOIDCODE_CLI_PATH=${cmdText(input.shimPath)}"`,\n      `if not defined VOIDCODE_HOME set "VOIDCODE_HOME=${cmdText(input.t3Home)}"`,\n      // An unset name expands to nothing, and that clears the other one.\n      ...T3_ONLY.map((name) => `set "T3CODE_${name}="`),\n      ...OURS_TOO.map((name) => `set "T3CODE_${name}=%VOIDCODE_${name}%"`),\n      \'set "T3CODE_THREAD_ID=%VOID_THREAD_ID%"\',\n'],
    ['    `export T3CODE_CLI_PATH=${shellWord(input.shimPath)}`,\n', '    `export VOIDCODE_CLI_PATH=${shellWord(input.shimPath)}`,\n'],
    ['    \'export T3CODE_HOME="${T3CODE_HOME:-$home}"\',\n', '    \'export VOIDCODE_HOME="${VOIDCODE_HOME:-$home}"\',\n    `unset ${[...T3_ONLY, ...OURS_TOO].map((name) => `T3CODE_${name}`).join(" ")}`,\n    ...OURS_TOO.map(\n      (name) => `[ -z "\\${VOIDCODE_${name}:-}" ] || export T3CODE_${name}="$VOIDCODE_${name}"`,\n    ),\n    \'[ -z "${VOID_THREAD_ID:-}" ] || export T3CODE_THREAD_ID="$VOID_THREAD_ID"\',\n'],
    ['    environment.platform === "win32" ? "t3.cmd" : "t3",\n', '    environment.platform === "win32" ? "void.cmd" : "void",\n'])
  editAll('apps/desktop/src/app/DesktopCliShim.ts', [/\bt3 launcher\b/g, 'void launcher'])
  // The launcher's variables only matter inside our own processes; a terminal's shell must not see them (Manager.ts).
  editAll('apps/desktop/src/backend/DesktopBackendConfiguration.ts', ['T3CODE_CLI_PATH', 'VOIDCODE_CLI_PATH'])
  editAll('apps/server/src/cli/invocation.ts', ['T3CODE_CLI_PATH', 'VOIDCODE_CLI_PATH'])
  // What the user can set or has to unset is the name the launcher lets through.
  edit('apps/server/src/cli/config.ts', ['(equivalent to T3CODE_LAN)', '(equivalent to VOIDCODE_LAN)'])
  edit('apps/server/src/cli/up.ts', ['`T3CODE_HOST=${shellHost} in this shell', '`VOIDCODE_HOST=${shellHost} in this shell'])
  edit('apps/server/src/cli/automaticPort.ts', ['set T3CODE_PORT to a port', 'set VOIDCODE_PORT to a port'])
  edit('apps/server/src/terminal/Manager.ts',
    ['  if (normalizedKey.startsWith("T3CODE_")) {\n', '  if (normalizedKey.startsWith("T3CODE_") || normalizedKey.startsWith("VOIDCODE_")) {\n'])

  editAll('apps/desktop/src/app/DesktopCliCommand.ts',
    ['path.join(directory, "t3")', 'path.join(directory, "void")'],
    ['["t3.cmd", "t3.exe"] : ["t3"]', '["void.cmd", "void.exe"] : ["void"]'],
    [/\b[Tt]he t3 (launcher|command)\b/g, m => m.replace('t3', 'void')],
    [/\b([Aa]nother) t3 (at|command)\b/g, '$1 void $2'],
    ['beside another t3"', 'beside another void"'],
    ['Could not record t3 on', 'Could not record void on'],
    ['Added t3 to', 'Added void to'],
    ['cannot add t3 to', 'cannot add void to'],
    ['Could not add t3 to', 'Could not add void to'],
    ["left another T3 Code app's t3 command", "left another Void Code app's void command"],
    // rename-texts.mjs leaves plain strings of the desktop app alone; these are read in Settings and in the user's profile.
    ['T3 Code cannot', 'Void Code cannot'],
    ['; T3 Code leaves', '; Void Code leaves'],
    ['# Added by T3 Code', '# Added by Void Code'])

  // The CLI's own name, and every "run `t3 …`" in what it and the server print.
  edit('apps/server/src/binCli.ts',
    ['  Command.make("t3", { ...sharedServerCommandFlags }).pipe(\n', '  Command.make("void", { ...sharedServerCommandFlags }).pipe(\n'],
    ['        commandPath: ["t3", "connect"],\n', '        commandPath: ["void", "connect"],\n'],
    ['new CliError.ShowHelp({ commandPath: ["t3"], errors: [] })', 'new CliError.ShowHelp({ commandPath: ["void"], errors: [] })'])
  edit('apps/server/src/cliVersion.ts',
    ['`\\x1b[1mt3\\x1b[0m \\x1b[2mv\\x1b[0m\\x1b[1m${version}\\x1b[0m\\n` : `t3 v${version}\\n`', '`\\x1b[1mvoid\\x1b[0m \\x1b[2mv\\x1b[0m\\x1b[1m${version}\\x1b[0m\\n` : `void v${version}\\n`'])
  editAll([
    'apps/server/src/binCli.ts', 'apps/server/src/cli/connect.ts', 'apps/server/src/cli/connectRequest.ts', 'apps/server/src/cli/environment.ts',
    'apps/server/src/cli/feedback.ts', 'apps/server/src/cli/pair.ts', 'apps/server/src/cli/runningServer.ts', 'apps/server/src/cli/service.ts',
    'apps/server/src/cli/theme.ts', 'apps/server/src/cli/thread.ts', 'apps/server/src/cli/up.ts', 'apps/server/src/cloud/bootService.ts',
    'apps/server/src/cloud/ConnectReachability.ts', 'apps/server/src/cloud/relayResponse.ts', 'apps/server/src/feedback/FeedbackReport.ts',
    'apps/server/src/preview/PreviewBrowserHost.ts',
  ], CLI_WORDS)
  edit('apps/server/src/cli/server.ts',
    ['Use "t3 --help" for commands or an explicit path such as "t3 ./my-project"', 'Use "void --help" for commands or an explicit path such as "void ./my-project"'],
    ['pair with `t3 pair`. To set up access from your other devices, run `t3 up`.', 'pair with `void pair`. To set up access from your other devices, run `void up`.'])
  edit('apps/server/src/feedback/FeedbackReport.ts', ['ReadonlyArray<string> = [\n  "t3",\n', 'ReadonlyArray<string> = [\n  "void",\n'])
  // The server that runs is ours, so its own CLI is `void` and never T3 Code's npm package.
  edit('apps/server/src/cli/pair.ts', ['`npx t3@${target.descriptor.serverVersion} pair${baseDirArgs}`', '`void pair${baseDirArgs}`'])
  editAll(['apps/server/src/preview/ServerBrowserStream.ts', 'packages/client-runtime/src/preview/serverBrowserStream.ts'], ['sudo npx t3 browser setup', 'sudo void browser setup'])
  edit('apps/server/src/cli/invocation.ts',
    ['    return `t3 ${input.subcommand}`;\n', '    return `void ${input.subcommand}`;\n'],
    ['  if (command !== `t3 ${subcommand}`)', '  if (command !== `void ${subcommand}`)'],
    ['  const onPath = yield* resolveCommandPath("t3");\n', '  const onPath = yield* resolveCommandPath("void");\n'])
  // Node's compile cache for the CLI: next to T3 Code's, not in it.
  edit('apps/server/src/cliCompileCache.ts', ['NodePath.join(cacheRoot, "t3code", "compile-cache")', 'NodePath.join(cacheRoot, "void-code", "compile-cache")'])

  // T3 Code's CLI updates and installs itself from T3 Code's releases. Following them would put T3 Code in the place of
  // this app, so these commands say where Void Code gets its updates (void/web/apps/server/src/cloud/VoidReleases.ts).
  edit('apps/server/src/cli/update.ts',
    ['import * as CliService from "./service.ts";\n', 'import * as CliService from "./service.ts";\nimport { VOID_UPDATES_IN_APP, voidUpdatesInApp } from "../cloud/VoidReleases.ts";\n'],
    ['    Effect.gen(function* () {\n      const logLevel = yield* GlobalFlag.LogLevel;\n      const config = yield* resolveCliAuthConfig(flags, logLevel);\n      return yield* runUpdate({\n',
      '    Effect.gen(function* () {\n      if (voidUpdatesInApp()) return yield* new CliUpdateError({ reason: VOID_UPDATES_IN_APP });\n      const logLevel = yield* GlobalFlag.LogLevel;\n      const config = yield* resolveCliAuthConfig(flags, logLevel);\n      return yield* runUpdate({\n'],
    ['    "Download a newer t3 and switch this machine to it, including the background service when one is installed.",\n', '    "Say how Void Code updates itself: in the app, not from the command line.",\n'],
    ['cgroup.value.includes("/t3code.service")', 'cgroup.value.includes("/void-code.service")'])
  edit('apps/server/src/cli/install.ts',
    ['import packageJson from "../../package.json" with { type: "json" };\n', 'import packageJson from "../../package.json" with { type: "json" };\nimport { VOID_COMMAND_FROM_APP } from "../cloud/VoidReleases.ts";\n'],
    ['    const script = windows\n      ? "irm https://t3.codes/install.ps1 | iex"\n      : "curl -fsSL https://t3.codes/install.sh | sh";\n    return yield* new CliInstallError({\n      reason: `Only the standalone t3 can install itself. Use \\`${script}\\`, or Settings in the desktop app.`,\n    });\n',
      '    return yield* new CliInstallError({ reason: VOID_COMMAND_FROM_APP });\n'],
    ['  Command.withDescription("Install this version as the `t3` command."),\n  Command.withHandler(() => installCli().pipe(Effect.flatMap(reportInstalled))),\n',
      '  Command.withDescription("Say how to install the `void` command: in the app\'s settings."),\n  Command.withHandler(() => Effect.fail(new CliInstallError({ reason: VOID_COMMAND_FROM_APP }))),\n'])
  edit('apps/server/src/cli/uninstall.ts',
    ['    "Remove t3 from this machine: the background service, the launcher, and every downloaded version. Your projects and threads are kept.",\n',
      '    "Remove what the command line installed for this data folder. Your projects and threads are kept.",\n'],
    ['`Nothing to remove: t3 is not installed for ${input.baseDir}.`', '`Nothing to remove for ${input.baseDir}.`'],
    ['        "  This t3 runs from a Node script, so it was installed by npm or built from source. Remove it the same way (`npm uninstall -g t3`, or delete the checkout).",\n',
      '        "  The `void` command belongs to the Void Code app: remove it in the app\'s settings, or uninstall the app.",\n'])
}

/** `t3 up` and the like, but not `npx t3 up` (T3 Code's npm package) and not a path that ends in /t3. */
const CLI_WORDS = [
  /(?<!npx |[/\\@\w.-])t3 (?=(?:up|serve|start|status|pair|service|connect|update|install|uninstall|project|theme|browser|auth|trace|triage|threads?|cli|CLI|environment|feedback|workflow|app|doctor|policy|command|help)\b)/g,
  'void ',
]

/** Background service: T3 Code's names stay T3 Code's, and nobody installs one from Void Code. */
function service(edit, editAll) {
  edit('apps/server/src/cloud/bootService.ts',
    ['const BOOT_SERVICE_NAME = "t3code";\n', 'const BOOT_SERVICE_NAME = "void-code";\n'],
    ['// (com.t3tools.t3code), so launchd', '// (dev.vpex.voidcode), so launchd'],
    ['"com.t3tools.t3code.service"', '"dev.vpex.voidcode.service"'],
    ['  path.join(localAppData, "t3code", BOOT_SERVICE_TASK_FILE);\n', '  path.join(localAppData, "void-code", BOOT_SERVICE_TASK_FILE);\n'],
    ['`systemctl --user status t3code.service\\`', '`systemctl --user status void-code.service\\`'],
    ['    return `Background setup supports Linux with systemd, macOS with launchd, and Windows with Task Scheduler; this machine reports \'${this.platform}\'.`;\n',
      '    return VOID_NO_SERVICE;\n'],
    ['import * as ProcessRunner from "../processRunner.ts";\n', 'import * as ProcessRunner from "../processRunner.ts";\nimport { VOID_NO_SERVICE } from "./VoidReleases.ts";\n'],
    // Every command asks this layer; `make` keeps T3 Code's tests of the machinery behind it.
    ['export const layer = (input: {\n', `/**
 * Void Code: a background service runs releases it downloads from T3 Code. So there is none: \`void up\` and
 * \`void connect\` do the rest of their work and print the \`void serve\` command to keep running instead.
 */
const voidNoBackgroundService = (logsDir: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    return BootService.of({
      status: Effect.succeed({
        supported: false,
        installed: false,
        current: false,
        unitPath: "",
        logPath: path.join(logsDir, BOOT_SERVICE_LOG_FILE),
      }),
      install: () => new BootServiceUnsupportedError({ platform }),
      restart: Effect.succeed("skipped"),
      withStopped: (operation) => operation,
      uninstall: Effect.succeed(false),
    });
  });

export const layer = (input: {
`],
    ['}) => Layer.effect(BootService, make(input));\n', '}) => Layer.effect(BootService, voidNoBackgroundService(input.logsDir));\n'])
  editAll('apps/server/src/cloud/bootService.ts', ['T3CODE_HOME', 'VOIDCODE_HOME'], ['T3 Code', 'Void Code'])
  edit('apps/server/src/serviceLauncher.ts',
    ['    const path = NodePath.win32.join(localAppData, "t3code", unitName);\n', '    const path = NodePath.win32.join(localAppData, "void-code", unitName);\n'],
    ['export const serviceTaskName = (domain: string, userName: string) => `t3code-${domain}-${userName}`;\n',
      'export const serviceTaskName = (domain: string, userName: string) =>\n  `void-code-${domain}-${userName}`;\n'])
  edit('apps/server/src/cli/service.ts',
    ['    return "T3 Code service\\n  Status: unavailable on this machine\\n  Supported on: Linux with systemd, macOS with launchd, Windows with Task Scheduler";\n',
      '    return `Void Code service\\n  Status: not part of Void Code\\n  ${VOID_NO_SERVICE}`;\n'],
    ['import * as ServiceProtection from "../cloud/serviceProtection.ts";\n', 'import * as ServiceProtection from "../cloud/serviceProtection.ts";\nimport { VOID_NO_SERVICE } from "../cloud/VoidReleases.ts";\n'])
  // The help says so before anyone tries.
  edit('apps/server/src/cli/service.ts',
    ['"Install T3 Code as a background service for this user. `void up` also chooses how your other devices reach it."', '"Say why Void Code has no background service, and what to run instead."'],
    ['Command.withDescription("Manage the T3 Code background service.")', 'Command.withDescription("Void Code has no background service; `status` says what to run instead.")'])
  edit('apps/server/src/cli/up.ts',
    ['Command.withShortDescription("Set up remote access and the T3 Code background service.")', 'Command.withShortDescription("Set up remote access.")'],
    ['"Set up remote access and the T3 Code background service. Access flags skip', '"Set up remote access. Access flags skip'])
  edit('apps/server/src/cli/update.ts', ['Defaults to the channel this t3 was published on.', 'Defaults to the channel this version was published on.'])
  // Reached by other devices that ask this server to update.
  edit('apps/server/src/cloud/selfUpdate.ts',
    ['        "Remote updates require the T3 Code background service. Run `t3 service install` on the server machine.",\n', '        "Void Code updates itself in the app: update it on the machine this server runs on.",\n'])
  // A service of T3 Code never runs on our data folder, but its server can be started there by hand.
  edit('apps/server/src/serverOwnership.ts',
    ['On that machine, try \\`t3 update\\` and let it restart (or run \\`t3 service restart\\` if the update is already installed). If the older launcher cannot update, run \\`t3 service uninstall\\`, then reinstall with \\`t3 service install\\` from a current CLI. You can also leave the service uninstalled. Pass \\`--base-dir ${this.baseDir}\\` to each command, and use \\`npx t3@latest\\` if \\`t3\\` is not installed or is outdated. Then retry. No server was stopped.',
      'Stop and remove that service on this machine, then retry. No server was stopped.'],
    ['or use a separate T3 home and pair with it', 'or use a separate data folder and pair with it'])
}

/** `voidcode:` is Void Code's link in Windows; `t3code:` stays the window's origin and the phone app's link. */
function links(edit, editAll) {
  edit('packages/shared/src/remote.ts',
    ['const APP_LINK_PROTOCOL = /^t3code(?:-[a-z]+)?:$/;\n', 'const APP_LINK_PROTOCOL = /^(?:t3code(?:-[a-z]+)?|voidcode):$/;\n'])
  edit('packages/shared/src/promptLinks.ts',
    ['const APP_SCHEME = /^t3code(?:-[a-z]+)?:$/;\n', 'const APP_SCHEME = /^(?:t3code(?:-[a-z]+)?|voidcode):$/;\n'])
  edit('packages/shared/src/codexAuthHandoff.ts',
    ['`${development ? "t3code-dev" : "t3code"}://auth/codex`', '`${development ? "t3code-dev" : "voidcode"}://auth/codex`'],
    ['      url.protocol !== (development ? "t3code-dev:" : "t3code:") ||\n', '      !(development ? ["t3code-dev:"] : ["voidcode:", "t3code:"]).includes(url.protocol) ||\n'])
  // The page after a ChatGPT sign-in in the browser leads back to the app. The window's own address is t3code://app, and
  // Windows would open the T3 app for it.
  edit('packages/shared/src/providerAuthReturnUrl.ts',
    ['export function providerAuthReturnUrl(value: string | undefined): string | undefined {\n  if (!value) return undefined;\n  try {\n    const url = new URL(value);\n',
      `const WINDOW_ADDRESS = "t3code://app/";
const LINK_ADDRESS = "voidcode://app/";

/** The same address as a link other programs can open: \`t3code://app/…\` in the window, \`voidcode://app/…\` outside. */
export const providerAuthReturnLink = (url: string): string =>
  url.startsWith(WINDOW_ADDRESS) ? \`\${LINK_ADDRESS}\${url.slice(WINDOW_ADDRESS.length)}\` : url;

export function providerAuthReturnUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(
      value.startsWith(LINK_ADDRESS) ? \`\${WINDOW_ADDRESS}\${value.slice(LINK_ADDRESS.length)}\` : value,
    );
`])
  edit('apps/server/src/provider/CodexAuthCallbackPage.ts',
    ['import { providerAuthReturnUrl } from "@t3tools/shared/providerAuthReturnUrl";\n', 'import { providerAuthReturnLink, providerAuthReturnUrl } from "@t3tools/shared/providerAuthReturnUrl";\n'],
    ['  const destination = codexAuthReturnUrl(returnUrl);\n', '  const address = codexAuthReturnUrl(returnUrl);\n  const destination = address === undefined ? undefined : providerAuthReturnLink(address);\n'])
  edit('apps/desktop/src/app/DesktopLifecycle.ts',
    ['        args: args.slice(1).filter((arg) => !arg.toLowerCase().startsWith(appLinkPrefix)),\n',
      `        args: args.slice(1).filter((arg) => {
          const link = arg.toLowerCase();
          return !link.startsWith(appLinkPrefix) && !link.startsWith("voidcode:");
        }),
`])

  // Two apps can open a pairing: T3 Code's on a phone, and Void Code on another computer.
  edit('packages/shared/src/remote.ts',
    ['/** Reads the pairing URL from a `t3code://pair` link on any app channel scheme. */\n', '/** The pairing link Windows opens with Void Code; T3 Code\'s phone app only knows its own. */\nexport const buildVoidPairingAppLink = (pairingUrl: string): string =>\n  buildPairingAppLink(pairingUrl).replace(/^t3code:/, "voidcode:");\n\n/** Reads the pairing URL from a `t3code://pair` or `voidcode://pair` link. */\n'])
  edit('apps/server/src/cli/pair.ts',
    ['import { buildPairingAppLink } from "@t3tools/shared/remote";\n', 'import { buildPairingAppLink, buildVoidPairingAppLink } from "@t3tools/shared/remote";\n'],
    ['    `App link: ${buildPairingAppLink(input.pairingUrl)}`,\n', '    `Phone link: ${buildPairingAppLink(input.pairingUrl)}`,\n    `Computer link: ${buildVoidPairingAppLink(input.pairingUrl)}`,\n'])
  edit('apps/server/src/startupAccess.ts',
    ['import { buildPairingAppLink } from "@t3tools/shared/remote";\n', 'import { buildPairingAppLink, buildVoidPairingAppLink } from "@t3tools/shared/remote";\n'],
    ['    `App link: ${buildPairingAppLink(accessInfo.pairingUrl)}`,\n', '    `Phone link: ${buildPairingAppLink(accessInfo.pairingUrl)}`,\n    `Computer link: ${buildVoidPairingAppLink(accessInfo.pairingUrl)}`,\n'])
  void editAll
}

/** The first server start after the move tells clients where the folders are now. */
function afterMove(edit) {
  // It repeats every thread's folder, also one that was cleaned up long ago: nothing moves there, so it need not exist.
  edit('apps/server/src/orchestration-v2/Orchestrator.ts',
    ['      const cwd = command.worktreePath ?? target.value.workspaceRoot;\n      if (\n        !(yield* fileSystem.stat(cwd).pipe(\n',
      `      const cwd = command.worktreePath ?? target.value.workspaceRoot;
      // Void Code: after its data folder moved, every thread repeats its path so that clients learn it.
      const staysPut =
        command.worktreePath !== null &&
        command.worktreePath === thread.worktreePath &&
        command.projectId === thread.projectId;
      if (
        !staysPut &&
        !(yield* fileSystem.stat(cwd).pipe(
`])
  edit('apps/server/src/serverRuntimeStartup.ts',
    ['import * as ProjectService from "./project/ProjectService.ts";\n',
      'import * as ProjectService from "./project/ProjectService.ts";\nimport { voidAnnounceMove } from "./project/VoidMoveAnnounce.ts";\n'],
    // Parked like T3 Code's own background work: it starts once the server takes commands and holds nothing up.
    ['    yield* forkParked(\n      Effect.gen(function* () {\n        yield* Effect.logDebug("startup phase: recording startup heartbeat");\n',
      '    yield* forkParked(voidAnnounceMove);\n\n    yield* forkParked(\n      Effect.gen(function* () {\n        yield* Effect.logDebug("startup phase: recording startup heartbeat");\n'])
}

/** T3 Code's own tests of the places above. */
function tests(edit, editAll) {
  const HOME = ['T3CODE_HOME', 'VOIDCODE_HOME']
  editAll([
    'apps/desktop/src/app/DesktopCliShim.test.ts', 'apps/desktop/src/app/DesktopConnectionCatalogStore.test.ts',
    'apps/desktop/src/app/DesktopEarlyElectronStartup.test.ts', 'apps/desktop/src/app/DesktopObservability.test.ts',
    'apps/desktop/src/backend/DesktopBackendConfiguration.test.ts', 'apps/desktop/src/backend/DesktopBackendPool.test.ts',
    'apps/desktop/src/backend/DesktopHomeOwner.test.ts', 'apps/desktop/src/backend/DesktopServerExposure.test.ts',
    'apps/desktop/src/settings/DesktopAppSettings.test.ts', 'apps/desktop/src/settings/DesktopClientSettings.test.ts',
    'apps/desktop/src/settings/DesktopSavedEnvironments.test.ts', 'apps/desktop/src/updates/updatesTestHarness.ts',
    'apps/desktop/src/wsl/DesktopWslServerTree.test.ts',
    'apps/server/src/cli/app.test.ts', 'apps/server/src/cli/config.test.ts', 'apps/server/src/cli/pair.test.ts',
    'apps/server/src/provider/CodexManagedRuntime.test.ts', 'apps/server/src/serviceLauncher.test.ts',
    'scripts/dev-runner.test.ts',
  ], HOME)

  editAll('apps/desktop/src/app/DesktopCliShim.test.ts', ['T3CODE_CLI_PATH', 'VOIDCODE_CLI_PATH'],
    ['NodePath.join(root, "bin", "t3")', 'NodePath.join(root, "bin", "void")'], ['"./bin/t3"', '"./bin/void"'],
    ['\\.t3\\', '\\.void\\'], ['\\.t3"', '\\.void"'], ['\\t3.cmd', '\\void.cmd'])
  // With the names T3 Code sets for the whole computer: none reaches our CLI, a VOIDCODE_ one does, and so does the
  // thread an agent runs in.
  edit('apps/desktop/src/app/DesktopCliShim.test.ts',
    ['  it("runs an installed app\'s server directly", () => {\n', `  it("keeps T3 Code's settings for the whole computer out", () => {
    const root = tempRoot();
    const app = NodePath.join(root, "app");
    writeExecutable(app, "#!/bin/sh\\nenv | grep '^T3CODE_' | sort\\n");
    const shim = writeShim(root, { kind: "direct", executable: app, entry: "/entry" });
    const theirs = {
      T3CODE_LAN: "true",
      T3CODE_HOST: "0.0.0.0",
      T3CODE_PORT: "3773",
      T3CODE_MODE: "desktop",
      T3CODE_BOOTSTRAP_FD: "3",
      T3CODE_THREAD_ID: "their-thread",
      T3CODE_LOG_LEVEL: "Debug",
    };
    expect(run(shim, [], theirs).stdout).toBe("T3CODE_LOG_LEVEL=Debug\\n");
    const ours = {
      VOIDCODE_LAN: "false",
      VOIDCODE_TRACE_FILE: "/a b/\$x",
      VOID_THREAD_ID: "our-thread",
    };
    expect(run(shim, [], { ...theirs, ...ours }).stdout).toBe(
      "T3CODE_LAN=false\\nT3CODE_LOG_LEVEL=Debug\\nT3CODE_THREAD_ID=our-thread\\nT3CODE_TRACE_FILE=/a b/\$x\\n",
    );
  });

  it("writes the same into the Windows launcher", () => {
    const lines = renderCliShim({
      target: { kind: "windows", executable: "C:\\\\Void Code.exe", entry: "C:\\\\bin.mjs" },
      shimPath: "C:\\\\void.cmd",
      t3Home: "C:\\\\.void",
    }).split("\\r\\n");
    expect(lines).toContain('set "T3CODE_MODE="');
    expect(lines).toContain('set "T3CODE_LAN=%VOIDCODE_LAN%"');
    expect(lines).toContain('set "T3CODE_THREAD_ID=%VOID_THREAD_ID%"');
    // Cleared with the others, then set for our own CLI.
    expect(lines.indexOf('set "T3CODE_DESKTOP_CLI_LAUNCHER="')).toBeLessThan(
      lines.indexOf('set "T3CODE_DESKTOP_CLI_LAUNCHER=1"'),
    );
  });

  it("runs an installed app's server directly", () => {
`])
  editAll('apps/desktop/src/app/DesktopCliCommand.test.ts', ['".t3"', '".void"'], ['/.t3`', '/.void`'], ['"t3")', '"void")'], ['bin/t3"', 'bin/void"'],
    ['Another t3 command', 'Another void command'], ['# Added by T3 Code', '# Added by Void Code'], ['t3\\.cmd', 'void\\.cmd'])
  editAll('apps/desktop/src/app/DesktopEnvironment.test.ts', ['/.t3/', '/.void/'])
  editAll('apps/desktop/src/wsl/DesktopWslEnvironment.test.ts', ['/.t3/', '/.void/'])
  editAll('apps/desktop/src/wsl/DesktopWslBackend.test.ts', ['"Another T3 Code server"', '"Another server is using Void Code"'])
  editAll(['apps/desktop/src/app/DesktopAppIdentity.test.ts', 'apps/desktop/src/app/DesktopClerk.test.ts'], ['/t3code-v2"', '/void-code"'])
  // T3 Code carries the keys of its older profiles over. Here nothing of them may be read, not even when it is all there is.
  edit('apps/desktop/src/app/DesktopUserData.test.ts',
    ['  "preserves Windows credential keys from %s without copying browser databases",\n', '  "never reads T3 Code\'s profile %s",\n'],
    ['it.effect.each(["t3code", "T3 Code (Alpha)"])(', 'it.effect.each(["t3code", "T3 Code (Alpha)", "t3code-v2"])('],
    ['path.join(directory, "t3code-v2")', 'path.join(directory, "void-code")'],
    [`      yield* resolveUserDataPath({
        appDataDirectory: directory,
        isDevelopment: false,
        platform: "win32",
      });
      assert.equal(yield* fs.readFileString(path.join(destination, "Local State")), state);
      assert.equal(yield* fs.readFileString(path.join(source, "Local State")), state);
      assert.isFalse(yield* fs.exists(path.join(destination, "IndexedDB")));
      yield* fs.writeFileString(path.join(destination, "Local State"), "existing V2 state");
      yield* resolveUserDataPath({
        appDataDirectory: directory,
        isDevelopment: false,
        platform: "win32",
      });
      assert.equal(
        yield* fs.readFileString(path.join(destination, "Local State")),
        "existing V2 state",
      );
`, `      const resolved = yield* resolveUserDataPath({
        appDataDirectory: directory,
        isDevelopment: false,
        platform: "win32",
      });
      assert.equal(resolved, destination);
      assert.equal(yield* fs.readFileString(path.join(source, "Local State")), state);
      assert.isFalse(yield* fs.exists(path.join(destination, "Local State")));
`])

  editAll('apps/server/src/cli/browser.test.ts', ['.t3', '.void'])
  editAll('apps/server/src/cloud/bootService.test.ts', ['com.t3tools.t3code.service', 'dev.vpex.voidcode.service'], ['t3code.service', 'void-code.service'],
    ['t3code-task.xml', 'void-code-task.xml'], ['"Local", "t3code"', '"Local", "void-code"'], ['/TN t3code-', '/TN void-code-'])
  editAll('apps/server/src/cloud/selfUpdate.test.ts', ['com.t3tools.t3code.service', 'dev.vpex.voidcode.service'])
  editAll('apps/server/src/serverRuntimeState.test.ts', ['com.t3tools.t3code.service', 'dev.vpex.voidcode.service'], ['"t3code.service"', '"void-code.service"'])
  // Only the home changes its name; a worktree's own .t3 stays.
  editAll('scripts/dev-runner.test.ts', ['path.join(home, ".t3"', 'path.join(home, ".void"'], ['~/.t3', '~/.void'], ['/home/dev/.t3', '/home/dev/.void'])
  editAll('scripts/build-desktop-artifact.test.ts', ['com.t3tools.t3code', 'dev.vpex.voidcode'], ['com\\.t3tools\\.t3code', 'dev\\.vpex\\.voidcode'])

  // Our own names on top of T3 Code's: a terminal sees neither app's variables, a relaunch repeats neither app's link.
  edit('apps/server/src/terminal/Manager.test.ts',
    ['          T3CODE_PORT: "3773",\n          T3CODE_THREAD_ID: "server-thread",\n', '          T3CODE_PORT: "3773",\n          VOIDCODE_HOME: "/home/user/.void",\n          voidcode_cli_path: "/home/user/.void/bin/void",\n          T3CODE_THREAD_ID: "server-thread",\n'],
    ['      expect(spawnInput.env.T3CODE_PORT).toBeUndefined();\n', '      expect(spawnInput.env.T3CODE_PORT).toBeUndefined();\n      expect(Object.keys(spawnInput.env).filter((key) => /^voidcode_/i.test(key))).toEqual([]);\n'])
  edit('apps/desktop/src/app/DesktopLifecycle.test.ts',
    ['          "t3code://new?prompt=hello",\n', '          "t3code://new?prompt=hello",\n          "VoidCode://new?prompt=hello",\n'])

  // The command's name in what the CLI and the server print.
  editAll('apps/server/src/cli/invocation.test.ts', ['T3CODE_CLI_PATH', 'VOIDCODE_CLI_PATH'], ['path.join(bin, "t3")', 'path.join(bin, "void")'],
    ['path.join(home, ".local bin", "t3")', 'path.join(home, ".local bin", "void")'], ['path.join(linked, "t3")', 'path.join(linked, "void")'],
    ['path.join(prefix, "bin/t3"));\n      expect(', 'path.join(prefix, "bin/void"));\n      expect('], ['"PATH=$PATH" t3 browser', '"PATH=$PATH" void browser'])
  edit('apps/server/src/cli/pair.test.ts',
    ['import { buildPairingAppLink } from "@t3tools/shared/remote";\n', 'import { buildPairingAppLink, buildVoidPairingAppLink } from "@t3tools/shared/remote";\n'],
    ['        assert.include(output, `App link: ${buildPairingAppLink(`${origin}/pair#token=${token}`)}`);\n',
      '        const pairingUrl = `${origin}/pair#token=${token}`;\n        assert.include(output, `Phone link: ${buildPairingAppLink(pairingUrl)}`);\n        assert.include(output, `Computer link: ${buildVoidPairingAppLink(pairingUrl)}`);\n'],
    ['`t3@0.0.45 pair --base-dir ${baseDir}`', '`void pair --base-dir ${baseDir}`'])
  editAll('apps/server/src/cli/up.test.ts', ['"Run `t3 pair', '"Run `void pair'], ['then run `t3 up', 'then run `void up'])
  editAll('apps/server/src/feedback/FeedbackReport.test.ts', ['"t3 thread send"', '"void thread send"'])
  editAll('apps/server/src/cli/pair.test.ts', ['?.label, "t3 pair")', '?.label, "void pair")'])
  editAll('apps/web/src/components/settings/LinkEnvironmentDialog.browser.test.tsx', ['there, or t3 pair"', 'there, or void pair / t3 pair"'])
  editAll('apps/server/src/feedback/FeedbackService.test.ts', ['"t3 thread show"', '"void thread show"'])
  editAll('apps/server/src/preview/ServerBrowserStream.test.ts', ['"sudo npx t3 browser setup"', '"sudo void browser setup"'])
  edit('apps/server/src/serverRuntimeState.test.ts',
    ['          assert.include(result.failure.message, "t3 update");\n          assert.include(result.failure.message, "t3 service restart");\n',
      '          assert.notInclude(result.failure.message, "`t3 ");\n'])
  editAll('apps/server/src/serviceLauncher.test.ts', ['t3code_home', 'voidcode_home'])
}

// ---------------------------------------------------------------------------------------------------------------------

/** What may still name T3 Code's folder, variables or app id, and why; with a pattern only the lines it matches may. */
const SSH = "an SSH host runs T3 Code's official CLI in its ~/.t3"
const POLICY = 'managed policies keep the names admins already deploy'
const PHONE = "T3 Code's phone app"
const OWN = "writes into the checkout's own .t3"
const ALLOWED = {
  'apps/desktop/src/wsl/DesktopWslEnvironment.ts': ["looks for Void Code's own older data in the distro's former home", /void_former=/],
  'apps/desktop/src/backend/DesktopHomeOwner.ts': ['translated texts: void/text-rules.mjs renames these in every language', /^\s*msg`/],
  'apps/server/src/project/AgentSessionScanner.ts': ['recognises worktrees of the T3 app in imported sessions', /\/\.t3\/worktrees\//],
  'apps/server/src/device/SshDeviceHost.ts': SSH,
  'apps/server/src/device/sshDeviceScript.ts': SSH,
  'packages/ssh/src/tunnel.ts': SSH,
  'packages/ssh/src/launcherTestHarness.ts': SSH,
  'apps/server/src/policy/policyTemplates.ts': POLICY,
  'packages/shared/src/managedPolicyFile.ts': POLICY,
  'apps/web/src/components/settings/MobileAppSettingsRow.tsx': PHONE,
  'packages/shared/src/devHome.ts': ["a worktree's own .t3 folder belongs to the checkout", /path\.join\(worktreePath, "\.t3"\)/],
  'packages/contracts/src/t3ProjectFile.ts': 'example path inside a repository',
  'apps/desktop/scripts/electron-launcher.mjs': ["bundle id of T3 Code's development app", /com\.t3tools\.t3code/],
  'scripts/build-desktop-artifact.ts': ['file name of the Linux package description', /metainfo\.xml/],
  'scripts/install.ps1': "T3 Code's own installer, not shipped with Void Code",
  'scripts/install.sh': "T3 Code's own installer, not shipped with Void Code",
  'scripts/npm-launcher/t3.mjs': "T3 Code's npm package, not shipped with Void Code",
  'scripts/profile-startup.mjs': OWN,
  'scripts/setup-worktree.ts': OWN,
  'scripts/e2e.config.ts': OWN,
  'scripts/mobile-behavior/device.ts': PHONE,
  'scripts/mobile-e2e/device.ts': PHONE,
  'scripts/mobile-native-client.ts': PHONE,
  'scripts/mobile-showcase.ts': PHONE,
}
const SOURCE = /\.(?:tsx?|mjs|cjs|js|ps1|sh)$/
const TEST = /\.(?:browser\.)?test\.tsx?$|\.e2e\.ts$|(?:^|\/)scripts\/scenarios\//
const COMMENT = /^\s*(?:\/\/|\*|\/\*)/
const LEFT = /T3CODE_HOME|T3CODE_CLI_PATH|com\.t3tools\.t3code|t3code-v2|~\/\.t3\b|["'`/\\]\.t3(?=["'`/\\])/

/** Lines that still name T3 Code's home, app id or profile; `edits` holds the new text of every file Void Code changes. */
export function checkIdentity(root, edits) {
  const written = new Map(edits.map(([file, text]) => [path.resolve(file), text]))
  const walk = dir => !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'node_modules' || /^dist/.test(entry.name)) return []
    const file = path.join(dir, entry.name)
    return entry.isDirectory() ? walk(file) : [file]
  })
  const packages = path.join(root, 'packages')
  const dirs = [
    ...['server/src', 'server/scripts', 'desktop/src', 'desktop/scripts', 'web/src', 'web/vite'].map(d => path.join(root, 'apps', d)),
    ...(fs.existsSync(packages) ? fs.readdirSync(packages).map(p => path.join(packages, p, 'src')) : []),
    path.join(root, 'scripts'),
  ]
  const files = new Set(dirs.flatMap(walk).map(f => path.resolve(f)))
  for (const file of written.keys()) files.add(file)
  const found = []
  for (const file of files) {
    const name = path.relative(root, file).split(path.sep).join('/')
    if (!SOURCE.test(name) || TEST.test(name)) continue
    const allowed = Object.hasOwn(ALLOWED, name) ? [ALLOWED[name]].flat() : []
    if (allowed.length === 1) continue
    const text = written.get(file) ?? fs.readFileSync(file, 'utf8')
    if (typeof text !== 'string' || !LEFT.test(text)) continue
    for (const line of text.split('\n')) {
      if (COMMENT.test(line) || !LEFT.test(line) || allowed[1]?.test(line)) continue
      found.push({ file: name, anchor: line.trim().slice(0, 200), found: 1, note: 'still names T3 Code\'s data folder, app id or profile' })
    }
  }
  return found
}
