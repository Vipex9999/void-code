// T3 names that agents and users still saw: the MCP server's name, the thread id for agents, the `t3` command's own
// name, links that led to T3 Code's downloads and issues (used by apply-source.mjs). Texts that only mention these
// are renamed by rename-texts.mjs.
import fs from 'node:fs'
import path from 'node:path'

const { updateRepository } = JSON.parse(fs.readFileSync(new URL('./brand.json', import.meta.url), 'utf8'))
const REPO = `https://github.com/${updateRepository}`

// What agents see as the server of our own tools ("mcp__void-code__t3_thread_read"). The tools keep their names:
// linked T3 Code environments call each other's by name. Pi keeps T3 Code's prefix, because its users save tool
// loadouts with the full names, and stored items keep it for T3 Code's phone app (voidToolNames.ts).
export const MCP_SERVER = 'void-code'

const CLAUDE = 'apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts'
const CODEX = 'apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts'
// Claude's tools that never ask, as in T3 Code's list. A new T3 Code version that adds one breaks the anchor.
const CLAUDE_READ_ONLY = [
  'orchestrator_capabilities', 'list_scheduled_tasks', 't3_background_wait', 't3_thread_list', 't3_thread_wait',
  't3_worktree_status', 't3_worktree_list', 't3_project_list', 't3_project_read', 't3_thread_search',
  't3_preview_list', 't3_environment_read', 't3_environment_links', 't3_mcp_servers_read', 't3_theme_read',
  'html_preview', 'html_render', 'send_to_user', 't3_submit_output',
]
const claudeList = server => `[\n${CLAUDE_READ_ONLY.map(t => `  "mcp__${server}__${t}",\n`).join('')}];`

// Where the old name stays on purpose. Everything else that registers or compares T3 Code's name is a place we missed:
// an agent would lose our tools, or ask before each of them.
const KEEPS_T3_NAME = /^packages\/provider-pi\/src\/server\/mcpExtensionSource\.ts$/
const REGISTERS = /mcp_{1,2}t3-code_|\bname: "t3-code"(?:,?\s*$|, serverId)|\bserverId\b[^"]*"t3-code"|"t3-code(?:-direct)?": *\{|MCP_SERVER(?:_NAME)? = "t3-code|`t3-code-\$\{|ServerName === "t3-code"/

/** Lines of the server and the packages that still give our MCP server T3 Code's name. A line that names both is fine. */
export function leftoverServerNames(root) {
  const found = []
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!/^(?:node_modules|dist|test|testkit|fixtures?|story)$/.test(entry.name)) walk(file)
        continue
      }
      const rel = path.relative(root, file).split(path.sep).join('/')
      if (!/\.ts$/.test(rel) || /\.(?:test|testkit|fixture)\.ts$/.test(rel) || KEEPS_T3_NAME.test(rel)) continue
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (REGISTERS.test(line) && !line.includes(MCP_SERVER) && !/^\s*(?:\/\/|\*|\/\*)/.test(line)) found.push(`${rel}:${i + 1}: ${line.trim()}`)
      })
    }
  }
  const packages = fs.readdirSync(path.join(root, 'packages')).map(name => `packages/${name}/src`)
  for (const dir of ['apps/server/src', ...packages]) if (fs.existsSync(path.join(root, dir))) walk(path.join(root, dir))
  return found
}

export function applyNames(edit) {
  // --- The MCP server's name -------------------------------------------------------------------------------------
  // Registration and everything that compares the name. The old names stay reserved: the parser still trusts them.
  edit('packages/contracts/src/agentTools.ts',
    ['const T3_MCP_SERVER_NAME = "t3-code";', `const T3_MCP_SERVER_NAME = "${MCP_SERVER}";`],
    ['  T3_MCP_SERVER_NAME,\n  "t3-code-direct",\n', `  T3_MCP_SERVER_NAME,\n  "${MCP_SERVER}-direct",\n  // T3 Code's names for the same servers: stored threads and Pi still use them.\n  "t3-code",\n  "t3-code-direct",\n`])
  edit(CLAUDE,
    ['CLAUDE_T3_MCP_TOOL_WILDCARD = "mcp__t3-code__*";', `CLAUDE_T3_MCP_TOOL_WILDCARD = "mcp__${MCP_SERVER}__*";`],
    [claudeList('t3-code'), claudeList(MCP_SERVER)],
    ['const CLAUDE_T3_MCP_SERVER = "t3-code";', `const CLAUDE_T3_MCP_SERVER = "${MCP_SERVER}";`],
    ['toolCall.toolName.startsWith("mcp__t3-code__") ||', `toolCall.toolName.startsWith("mcp__${MCP_SERVER}__") ||`],
    // A thread from before the rename shows Claude the old names in its history.
    ['              CLAUDE_SEND_TO_USER_INSTRUCTIONS +\n              (browserInstructions',
      `              CLAUDE_SEND_TO_USER_INSTRUCTIONS +\n              CLAUDE_FORMER_TOOL_NAMES +\n              (browserInstructions`],
    ['const CLAUDE_SEND_TO_USER_INSTRUCTIONS = `',
      `const CLAUDE_FORMER_TOOL_NAMES =\n  "\\nEarlier turns may show this app's tools as \`mcp__t3-code__*\`; they are now \`mcp__${MCP_SERVER}__*\`.\\n";\n\nconst CLAUDE_SEND_TO_USER_INSTRUCTIONS = \``])
  edit(CODEX,
    ['const CODEX_T3_MCP_SERVER = "t3-code";', `const CODEX_T3_MCP_SERVER = "${MCP_SERVER}";`],
    ['const CODEX_T3_DIRECT_MCP_SERVER = "t3-code-direct";', `const CODEX_T3_DIRECT_MCP_SERVER = "${MCP_SERVER}-direct";`])
  edit('packages/provider-acp/src/server/adapter.ts',
    ['        name: "t3-code",\n        command: self.command,', `        name: "${MCP_SERVER}",\n        command: self.command,`],
    ['acpServers: [{ type: "acp", name: "t3-code", serverId: "t3-code" }, ...bridgedUserServers],',
      `acpServers: [\n      { type: "acp", name: "${MCP_SERVER}", serverId: "${MCP_SERVER}" },\n      ...bridgedUserServers,\n    ],`],
    ['              name: "t3-code",\n              url: session.endpoint,', `              name: "${MCP_SERVER}",\n              url: session.endpoint,`])
  edit('packages/provider-acp/src/server/mcpOverAcpBridge.ts',
    ['if (request.serverId !== "t3-code") {', `if (request.serverId !== "${MCP_SERVER}") {`])
  edit('packages/provider-cursor/src/server/adapter.ts',
    ['const T3_MCP_SERVER = "t3-code";', `const T3_MCP_SERVER = "${MCP_SERVER}";`],
    ['can allow the t3-code server.', `can allow the ${MCP_SERVER} server.`])
  edit('packages/provider-muse/src/server/adapter.ts', ['                  "t3-code": {\n', `                  "${MCP_SERVER}": {\n`])
  edit('packages/provider-opencode/src/server/adapter.ts',
    ['              name: "t3-code",\n              config: {', `              name: "${MCP_SERVER}",\n              config: {`])
  // Each thread's server has its own hashed name and every other one is denied. OpenCode's server outlives an update
  // of the app, so servers registered under the old name stay denied too.
  edit('packages/provider-opencode/src/server/v2/adapter.ts',
    ['return `t3-code-${Hex.encode(digest).slice(0, 16)}`;', `return \`${MCP_SERVER}-\${Hex.encode(digest).slice(0, 16)}\`;`],
    ['        { action: "t3-code-*", resource: "*", effect: "deny" as const },\n',
      `        { action: "t3-code-*", resource: "*", effect: "deny" as const },\n        { action: "${MCP_SERVER}-*", resource: "*", effect: "deny" as const },\n`])
  edit('packages/provider-core/src/server/orchestrationInstructions.ts',
    ['`mcp__t3-code__${tool}`', `\`mcp__${MCP_SERVER}__\${tool}\``])

  // Reading a name back accepts both: agents report the new one, stored threads and linked T3 Code hold the old one.
  edit('packages/shared/src/t3McpToolPresentation.ts',
    ['  const label = normalizeT3McpToolLabel(value);\n',
      '  // Agents know the server as "void-code"; everything below reads it as T3 Code\'s "t3-code".\n  const label = normalizeT3McpToolLabel(value).replace(\n    /^((?:mcp[-_]{1,2})?)void([-_ ]?)code(?=[-_.:/ ])/i,\n    "$1t3$2code",\n  );\n'])
  edit('packages/provider-acp/src/server/runtimeModel.ts',
    ['  /^(?:@|mcp[-_]{1,2})?t3[-_ ]?code[-_.:/ ]{1,3}(?<tool>', '  /^(?:@|mcp[-_]{1,2})?(?:t3|void)[-_ ]?code[-_.:/ ]{1,3}(?<tool>'],
    ['(?: \\(t3[-_ ]?code MCP Server\\)(?::|$)|[-_.]t3[-_ ]?code$)/i;', '(?: \\((?:t3|void)[-_ ]?code MCP Server\\)(?::|$)|[-_.](?:t3|void)[-_ ]?code$)/i;'],
    ['if (!/^t3[-_ ]?code$/i.test(identity.server) ||', 'if (!/^(?:t3|void)[-_ ]?code$/i.test(identity.server) ||'],
    ['if (/^t3[-_ ]?code$/i.test(metaServerId) && metaToolName', 'if (/^(?:t3|void)[-_ ]?code$/i.test(metaServerId) && metaToolName'],
    ['(metaServerId.length > 0 && !/^t3[-_ ]?code$/i.test(metaServerId)) ||', '(metaServerId.length > 0 && !/^(?:t3|void)[-_ ]?code$/i.test(metaServerId)) ||'],
    ['(gooseExtension.length > 0 && !/^t3[-_ ]?code$/i.test(gooseExtension));', '(gooseExtension.length > 0 && !/^(?:t3|void)[-_ ]?code$/i.test(gooseExtension));'],
    ['/^editor_t3_?code_[0-9a-f]{8}$/', '/^editor_(?:t3|void)_?code_[0-9a-f]{8}$/'],
    ['qualified[2] && !/^t3[-_ ]?code$/i.test(qualified[1]))', 'qualified[2] && !/^(?:t3|void)[-_ ]?code$/i.test(qualified[1]))'])
  edit('apps/server/src/provider/acp/AntigravityAcpSupport.ts',
    ['/^Run mcp_t3-code_(?<tool>', '/^Run mcp_(?:t3|void)-code_(?<tool>'],
    ['rawInput?.ServerName === "t3-code" &&', `(rawInput?.ServerName === "${MCP_SERVER}" || rawInput?.ServerName === "t3-code") &&`])
  edit('apps/server/src/feedback/FeedbackReport.ts',
    ['  "t3",\n  "t3 help",', '  "void",\n  "t3 help",'],
    ['/^(?:mcp[-_]{1,2})?t3[-_]?code(?:[-_]direct)?', '/^(?:mcp[-_]{1,2})?(?:t3|void)[-_]?code(?:[-_]direct)?'],
    ['if (!/^t3-code-/iu.test(name))', 'if (!/^(?:t3|void)-code-/iu.test(name))'])
  edit('apps/server/src/orchestration-v2/ProviderEventIngestor.ts',
    ['import { stripUnservedToolOutputImageBytes } from "./toolOutputImageBytes.ts";\n', 'import { stripUnservedToolOutputImageBytes } from "./toolOutputImageBytes.ts";\nimport { withStoredToolName } from "./voidToolNames.ts";\n'],
    ['stripUnservedToolOutputImageBytes(input.event.turnItem),', 'withStoredToolName(stripUnservedToolOutputImageBytes(input.event.turnItem)),'])

  // --- The thread an agent runs in ------------------------------------------------------------------------------
  // T3 Code tells its agents T3CODE_THREAD_ID, and so does Void Code: `workflow`, port discovery and users' scripts read
  // it. VOID_THREAD_ID next to it says the app is Void Code, so our plugins stay quiet in the original's threads.
  edit('apps/server/src/preview/PortScanner.ts',
    ['export const AGENT_THREAD_ENV = "T3CODE_THREAD_ID";\n', 'export const AGENT_THREAD_ENV = "T3CODE_THREAD_ID";\n/** The same id, set only by Void Code; its own plugins read this one. */\nexport const VOID_THREAD_ENV = "VOID_THREAD_ID";\n'])
  edit(CLAUDE, ['          [PortScanner.AGENT_THREAD_ENV]: input.threadId,\n', '          [PortScanner.AGENT_THREAD_ENV]: input.threadId,\n          [PortScanner.VOID_THREAD_ENV]: input.threadId,\n'])
  edit(CODEX,
    ['            [`shell_environment_policy.set.${PortScanner.AGENT_THREAD_ENV}`]: input.threadId,\n',
      '            [`shell_environment_policy.set.${PortScanner.AGENT_THREAD_ENV}`]: input.threadId,\n            [`shell_environment_policy.set.${PortScanner.VOID_THREAD_ENV}`]: input.threadId,\n'],
    ['                .map((name) => [\n                  `mcp_servers.${name}.env.${PortScanner.AGENT_THREAD_ENV}`,\n                  input.threadId,\n                ]),\n',
      '                .flatMap((name) =>\n                  [PortScanner.AGENT_THREAD_ENV, PortScanner.VOID_THREAD_ENV].map((env) => [\n                    `mcp_servers.${name}.env.${env}`,\n                    input.threadId,\n                  ]),\n                ),\n'],
    ['              ...(threadId === null ? {} : { [PortScanner.AGENT_THREAD_ENV]: threadId }),\n',
      '              ...(threadId === null\n                ? {}\n                : {\n                    [PortScanner.AGENT_THREAD_ENV]: threadId,\n                    [PortScanner.VOID_THREAD_ENV]: threadId,\n                  }),\n'])
  // Recorded Codex sessions know nothing of it.
  edit('packages/effect-codex-app-server/src/replay.ts',
    ['        key !== "shell_environment_policy.set.T3CODE_THREAD_ID",\n', '        key !== "shell_environment_policy.set.T3CODE_THREAD_ID" &&\n        key !== "shell_environment_policy.set.VOID_THREAD_ID",\n'])
  edit('packages/provider-acp/src/server/adapter.ts', ['      T3CODE_THREAD_ID: session.threadId,\n', '      T3CODE_THREAD_ID: session.threadId,\n      VOID_THREAD_ID: session.threadId,\n'])
  edit('packages/provider-acp/src/server/clientTerminals.ts',
    ['                name.toUpperCase() !== "T3CODE_THREAD_ID",\n', '                name.toUpperCase() !== "T3CODE_THREAD_ID" &&\n                name.toUpperCase() !== "VOID_THREAD_ID",\n'])
  edit('packages/provider-muse/src/server/adapter.ts', ['            T3CODE_THREAD_ID: input.threadId,\n', '            T3CODE_THREAD_ID: input.threadId,\n            VOID_THREAD_ID: input.threadId,\n'])
  edit('packages/provider-pi/src/server/adapter.ts',
    ['            environment: { ...options.environment, T3CODE_THREAD_ID: input.threadId },\n',
      '            environment: {\n              ...options.environment,\n              T3CODE_THREAD_ID: input.threadId,\n              VOID_THREAD_ID: input.threadId,\n            },\n'])
  // A terminal never inherits the app's own variables; the thread's id is set last.
  edit('apps/server/src/terminal/Manager.ts',
    ['  if (normalizedKey.startsWith("T3CODE_")) {\n', '  if (normalizedKey.startsWith("T3CODE_") || normalizedKey.startsWith("VOIDCODE_")) {\n'],
    ['  spawnEnv[PortScanner.AGENT_THREAD_ENV] = threadId;\n', '  spawnEnv[PortScanner.AGENT_THREAD_ENV] = threadId;\n  spawnEnv[PortScanner.VOID_THREAD_ENV] = threadId;\n'])

  // --- The command ----------------------------------------------------------------------------------------------
  // Help and usage name the root command; a hint names the command that exists on this computer. T3 Code's own
  // package on npm stays "t3" (npx t3 …), and so does what the app runs on a computer it reaches over SSH.
  edit('apps/server/src/binCli.ts',
    ['  Command.make("t3", {', '  Command.make("void", {'],
    ['commandPath: ["t3", "connect"]', 'commandPath: ["void", "connect"]'],
    ['commandPath: ["t3"], errors', 'commandPath: ["void"], errors'],
    // An issue about Void Code does not belong in T3 Code's tracker, where triage files it.
    ['import { triageCommand } from "./cli/triage.ts";\n', ''],
    ['      triageCommand,\n', ''])
  edit('apps/server/src/cli/invocation.ts',
    ['return `t3 ${input.subcommand}`;', 'return `void ${input.subcommand}`;'],
    ['if (command !== `t3 ${subcommand}`)', 'if (command !== `void ${subcommand}`)'],
    ['yield* resolveCommandPath("t3");', 'yield* resolveCommandPath("void");'])

  // --- Links and features that led to T3 Code --------------------------------------------------------------------
  edit('apps/web/src/branding.ts', ['"https://t3.codes/download"', JSON.stringify(`${REPO}/releases/latest`)])
  edit('apps/desktop/src/app/DesktopStartupRecovery.ts', ['"https://github.com/pingdotgg/t3code/releases"', JSON.stringify(`${REPO}/releases`)])
  edit('apps/web/src/components/desktopUpdate.logic.ts', ['RELEASE_REPOSITORY = "pingdotgg/t3code";', `RELEASE_REPOSITORY = ${JSON.stringify(updateRepository)};`])
  edit('apps/web/src/components/GitHubStarPrompt.tsx', ['const REPOSITORY = "pingdotgg/t3code";', `const REPOSITORY = ${JSON.stringify(updateRepository)};`])
  // The page of an app that could not start: our download and our bug report form. Its triage command (built further up
  // in the file, left alone) is not shown: `npx t3 triage` files an issue in T3 Code's repository.
  edit('apps/web/src/lib/bootError.ts',
    ['"https://t3.codes/download"', JSON.stringify(`${REPO}/releases/latest`)],
    ['"https://github.com/pingdotgg/t3code/issues/new"', JSON.stringify(`${REPO}/issues/new`)],
    ['  issue.searchParams.set("area", "apps/web");\n', '  issue.searchParams.set("area", "Somewhere else in the app");\n'],
    ['  issue.searchParams.set("environment", ', '  issue.searchParams.set("windows", '],
    ['  void resolveTriageCommand(bridge).then((value) => (command.textContent = value));\n', ''],
    ['    element("div", {}, [\n      element("p", {\n        textContent:\n          "Run this on the computer that runs T3 Code. Your agent can check the local logs and help you file a bug report.",\n      }),\n      element("div", { id: "boot-error-command" }, [command, copyCommand]),\n    ]),\n', ''])
  // Triage has an agent investigate and file an issue in T3 Code's repository. No client offers it for our server, and
  // ours does not offer it for a T3 Code server either.
  edit('apps/server/src/environment/ServerEnvironment.ts', ['      triage: true,\n', '      triage: false,\n'])
  edit('apps/web/src/components/CommandPalette.tsx',
    ['  const supportsTriage = (environmentId: EnvironmentId | null) =>\n    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig\n      ?.environment.capabilities.triage === true;\n',
      '  // Void Code: triage files its issues in T3 Code\'s repository, so no environment offers it here.\n  const supportsTriage = (_environmentId: EnvironmentId | null): boolean => false;\n'])
  // The name other apps list our server under, next to a "t3code" the original may have added.
  edit('apps/web/src/components/mcp/mcpApps.ts',
    ['openclaw mcp add t3code --url', 'openclaw mcp add voidcode --url'],
    ['"openclaw mcp login t3code"', '"openclaw mcp login voidcode"'],
    ['hermes mcp add t3code --url', 'hermes mcp add voidcode --url'])
  // The command for the computer that server runs on, which may have either app.
  edit('apps/web/src/components/mcp/UseInAnotherAppDialog.tsx',
    ['<CommandBlock command="t3 connect link" />',
      '<CommandBlock\n                command={\n                  /-void\\.\\d/.test(environment.serverConfig?.environment.serverVersion ?? "")\n                    ? "void connect link"\n                    : "t3 connect link"\n                }\n              />'])
  // T3 Tools' terms do not speak for Void Code.
  edit('apps/desktop/src/window/DesktopFrontendPages.ts',
    ['<p>${escapeHtml(m(msg("Use at your own risk. T3 Tools’ liability is limited.")))} <a href="${TERMS}">${escapeHtml(m(msg("Terms of Service")))}</a></p>',
      '<p>${escapeHtml(m(msg("Use at your own risk.")))}</p>'])
  // The advice was T3 Code's CLI from npm, which would run the original on our data folder.
  edit('apps/desktop/src/backend/DesktopHomeOwner.ts',
    ["Another T3 Code server, such as the background service, is using this data directory, or an older background service is set up for it. Stop that server or try `t3 update`. If the older launcher cannot update, run `t3 service uninstall` and optionally reinstall with `t3 service install` from a current CLI. Use `npx t3@latest` if `t3` is missing or outdated, and pass `--base-dir` with the service's T3 home to each command. Then reopen T3 Code. You can also set a separate T3CODE_HOME and pair with the running server.",
      'Another Void Code server is using this data folder. Stop that server, then open Void Code again. You can also set a separate VOIDCODE_HOME and pair with the running server.'])
  // Pi keeps the tool names, but its notice is a text for the user.
  edit('packages/provider-pi/src/server/mcpExtensionSource.ts',
    ['t3-code MCP unavailable: T3_MCP_URL', 'Void Code tools unavailable: T3_MCP_URL'],
    ['t3-code MCP unavailable: \\${message}', 'Void Code tools unavailable: \\${message}'])
}

// T3 Code's own tests that check the registered name, and a few that stall on a renamed text. What they check about stored names ("t3-code.html_render") and
// the client name in the ACP handshake stays; so do their replays of T3 Code's names, which must keep working.
const ADAPTERS = 'apps/server/src/orchestration-v2/Adapters'
const OPENCODE_DENY = [/^( *)\{ action: "t3-code-\*", resource: "\*", effect: "deny" \},$/gm,
  `$&\n$1{ action: "${MCP_SERVER}-*", resource: "*", effect: "deny" },`]
const TESTS = {
  [`${ADAPTERS}/OpenCode2AdapterV2.test.ts`]: [OPENCODE_DENY, [/t3-code-(?=[0-9a-f]{16}|\[0-9a-f\]|web_|thread_other)/g, `${MCP_SERVER}-`]],
  'apps/server/src/orchestration-v2/OpenCode2OrchestratorV2.integration.test.ts': [OPENCODE_DENY, [/`t3-code-(?=\$\{)/g, `\`${MCP_SERVER}-`]],
  [`${ADAPTERS}/CodexAdapterV2.test.ts`]: [[/serverName: "t3-code"/g, `serverName: "${MCP_SERVER}"`], [/"mcp_servers\.t3-code(?=[-"])/g, `"mcp_servers.${MCP_SERVER}`],
    // Next to each thread id for agents, ours.
    [/^( *"(?:shell_environment_policy\.set|mcp_servers\.envprobe\.env)\.)T3CODE_THREAD_ID": (`thread-\$\{scenario\}`),$/gm, '$&\n$1VOID_THREAD_ID": $2,'],
    [/T3CODE_THREAD_ID: (`thread-\$\{scenario\}`) \}/g, 'T3CODE_THREAD_ID: $1, VOID_THREAD_ID: $1 }']],
  [`${ADAPTERS}/AntigravityAdapterV2.test.ts`]: [[/mcp_t3-code_/g, `mcp_${MCP_SERVER}_`]],
  [`${ADAPTERS}/AcpAdapterV2.test.ts`]: [[/sent: \["t3-code"/g, `sent: ["${MCP_SERVER}"`], [/^( *)name: "t3-code",$/gm, `$1name: "${MCP_SERVER}",`], [/serverId: "t3-code"/g, `serverId: "${MCP_SERVER}"`]],
  [`${ADAPTERS}/AcpRegistryAdapterV2.test.ts`]: [[/(name|serverId): "t3-code"/g, `$1: "${MCP_SERVER}"`]],
  [`${ADAPTERS}/ClaudeAdapterV2.test.ts`]: [[/"t3-code"/g, `"${MCP_SERVER}"`], [/mcp__t3-code__/g, `mcp__${MCP_SERVER}__`]],
  // Recorded with T3 Code's rules, like the test above.
  'apps/server/src/orchestration-v2/testkit/fixtures/opencode2_fork/opencode_transcript.ndjson': [
    [/\{"action": "t3-code-\*", "resource": "\*", "effect": "deny"\}, \{"action": "t3-code-/, `{"action": "t3-code-*", "resource": "*", "effect": "deny"}, {"action": "${MCP_SERVER}-*", "resource": "*", "effect": "deny"}, {"action": "${MCP_SERVER}-`]],
  // Replays compare what the agent is told word for word.
  'apps/server/src/orchestration-v2/testkit/OrchestratorReplayRecovery.integration.test.ts': [[/Note: the T3 server/g, 'Note: the Void Code server']],
  'apps/server/src/orchestration-v2/testkit/OrchestratorReplayRestartBackgroundNote.integration.test.ts': [[/Note: the T3 server/g, 'Note: the Void Code server']],
  // Waits for this line of the log; without it the test runs into its time limit.
  'apps/server/src/serviceLauncher.test.ts': [[/owns this T3 home/g, 'owns this Void Code data folder']],
  'apps/server/src/feedback/FeedbackReport.test.ts': [[/"t3 thread send"/, '"void thread send"']],
  'apps/server/src/feedback/FeedbackService.test.ts': [[/"t3 thread show"/g, '"void thread show"']],
  'packages/provider-acp/src/server/mcpOverAcpBridge.test.ts': [[/serverId: "t3-code"/g, `serverId: "${MCP_SERVER}"`]],
  'packages/provider-cursor/src/server/adapter.test.ts': [[/"t3-code"/g, `"${MCP_SERVER}"`]],
  'packages/provider-muse/src/server/adapter.test.ts': [[/"t3-code"/g, `"${MCP_SERVER}"`]],
  'packages/provider-opencode/src/server/adapter.test.ts': [[/\["t3-code", "reports"\]/g, `["${MCP_SERVER}", "reports"]`]],
}

/** Lets T3 Code's tests expect our server name. Returns the patterns that no longer match. */
export function renameTests(root) {
  const missing = []
  for (const [file, pairs] of Object.entries(TESTS)) {
    const p = path.join(root, file)
    if (!fs.existsSync(p)) { missing.push(file); continue }
    let text = fs.readFileSync(p, 'utf8')
    for (const [from, to] of pairs) {
      if (text.search(from) < 0) missing.push(`${file}: ${from}`)
      text = text.replace(from, to)
    }
    fs.writeFileSync(p, text)
  }
  return missing
}
