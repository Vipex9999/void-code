// Step 1, before the build: turns a clean T3 Code checkout into Void Code.
//   node void/apply-source.mjs <checkout>
// Every edit names an anchor. A missing anchor stops the build: better no release than a half-branded one.
//   node void/apply-source.mjs <checkout> --probe
// writes nothing and prints JSON instead: which T3 Code files Void Code touches and which anchors are missing. It always
// ends with 0, so the T3 Code evaluation (tools/t3-evaluate.mjs) can show the work a new version would bring.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { UPSTREAM_TEAM } from './text-rules.mjs'
import { applySettings } from './settings-source.mjs'
import { applyFolders } from './folders-source.mjs'
import { applyIdentity, checkIdentity } from './identity-source.mjs'
import { applyNames } from './names-source.mjs'
import { applyInstaller } from './installer-source.mjs'
import { applyLinux, linuxFiles } from './linux-source.mjs'
import { applyWelcome, welcomePictures } from './welcome-source.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PROBE = process.argv.includes('--probe')
const ROOT = path.resolve(process.argv.slice(2).find(a => a !== '--probe') ?? '')
// In a probe stdout carries the JSON; the notes go to stderr.
const say = PROBE ? (...a) => console.error(...a) : console.log
const brand = JSON.parse(fs.readFileSync(path.join(HERE, 'brand.json'), 'utf8'))
if (!fs.existsSync(path.join(ROOT, 'scripts/build-desktop-artifact.ts'))) throw new Error(`Not a T3 Code checkout: ${ROOT}`)

const edits = []
// Every missing anchor is collected, so one run names all the places a new T3 version moved.
const missing = []
// The T3 Code files Void Code changes or replaces, for the probe.
const touched = new Set()
// A probe goes on where a file is gone; a build stops there, as always.
const gone = new Set()
function readT3(file) {
  const p = path.join(ROOT, file)
  if (PROBE && !fs.existsSync(p)) {
    if (!gone.has(file)) missing.push({ file, anchor: null, found: 0 })
    gone.add(file)
    return ''
  }
  return fs.readFileSync(p, 'utf8')
}
function edit(file, ...pairs) {
  const p = path.join(ROOT, file)
  touched.add(file)
  // A file edited twice builds on the first edit, which is only written at the end.
  const earlier = edits.findIndex(([q]) => q === p)
  let text = earlier >= 0 ? edits.splice(earlier, 1)[0][1] : readT3(file)
  if (gone.has(file)) return
  for (const [from, to] of pairs) {
    const n = text.split(from).length - 1
    if (n !== 1) { missing.push({ file, anchor: from, found: n }); continue }
    text = text.replace(from, () => to)
  }
  edits.push([p, text])
}
// A name that stands in many places of a file (T3 Code's own tests, the CLI's help): every match changes. Only a file
// without a single match is a missing anchor, so T3 Code can add more mentions without breaking the build.
function editAll(files, ...pairs) {
  for (const file of [files].flat()) {
    const p = path.join(ROOT, file)
    touched.add(file)
    const earlier = edits.findIndex(([q]) => q === p)
    let text = earlier >= 0 ? edits.splice(earlier, 1)[0][1] : readT3(file)
    if (gone.has(file)) continue
    for (const [from, to] of pairs) {
      const next = typeof from === 'string' ? text.replaceAll(from, () => to) : text.replace(from, to)
      if (next === text) missing.push({ file, anchor: String(from), found: 0 })
      text = next
    }
    edits.push([p, text])
  }
}

edit('apps/desktop/package.json', ['"productName": "T3 Code (Beta)"', `"productName": ${JSON.stringify(brand.name)}`])
edit('apps/desktop/src/app/DesktopEnvironment.ts',
  ['const APP_BASE_NAME = "T3 Code";', `const APP_BASE_NAME = ${JSON.stringify(brand.name)};`],
  ['displayName: `${APP_BASE_NAME} (${stageLabel})`,', 'displayName: stageLabel === "Beta" ? APP_BASE_NAME : `${APP_BASE_NAME} (${stageLabel})`,'])
edit('apps/web/src/branding.ts', ['?? "T3 Code";', `?? ${JSON.stringify(brand.name)};`])
edit('apps/web/src/components/sidebar/SidebarChrome.tsx', ['<T3Wordmark aria-label="T3"', `<T3Wordmark aria-label=${JSON.stringify(brand.wordmarkLabel)}`])
edit('apps/web/src/components/ui/standalone-page.tsx', ['aria-label="T3 Code"', `aria-label=${JSON.stringify(brand.name)}`])
edit('scripts/build-desktop-artifact.ts',
  ['artifactName: "T3-Code-${version}-${arch}.${ext}",', `artifactName: "${brand.artifactPrefix}-\${version}-\${arch}.\${ext}",`],
  ['"T3 Code is an open-source desktop app for coding agents. Work with your existing agent subscriptions, review code changes, and run commands in your projects. Connect from desktop, web, or mobile to continue working remotely."', JSON.stringify(brand.description)],
  ['author: "T3 Tools",', `author: ${JSON.stringify(brand.author)},`],
  // x.y.z-void.N must land in latest.yml, not void.yml; the app only ever reads latest.yml.
  ['buildConfig.publish = [publishConfig];', 'buildConfig.publish = [publishConfig];\n      buildConfig.detectUpdateChannel = false;'])

// Phones and other clients compare this with T3's public releases. 0.1.14-void.2 counts as older than 0.1.14
// there, so they would offer an update forever; the host therefore reports the T3 version it is based on.
edit('apps/server/src/environment/ServerEnvironment.ts', ['    serverVersion: packageJson.version,', '    serverVersion: packageJson.version.replace(/-void\\.\\d+$/, ""),'])

// Servers that come with a Claude plugin report "needs-auth" until somebody signs in, and T3 Code 0.1.12+ puts one
// notice per server into every thread (pingdotgg/t3code#40083). Nobody asked for those servers: no new notices, and
// the ones already stored stay out of the timeline. Servers the user added still ask for their sign-in.
const adapter = 'apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts'
// The name T3 Code's own fix (#40085) uses; once it is in a release, only the stored notices are ours to hide.
const adapterText = readT3(adapter)
if (adapterText.includes('isClaudePluginMcpServer')) {
  say('T3 Code skips plugin sign-in notices itself; the adapter edit can go.')
} else {
  // T3 Code 0.1.14 checks the claude.ai scope on its own line, before it decides whether a server needs a sign-in
  // ("needs-auth", or "failed" behind T3's gateway); up to 0.1.13 both sat in one condition.
  const scopeCheck = adapterText.includes('if (status.scope === "claudeai") continue;')
    ? 'if (status.scope === "claudeai") continue;'
    : 'if (status.status !== "needs-auth" || status.scope === "claudeai") continue;'
  edit(adapter,
    [scopeCheck,
      `${scopeCheck}\n            if (status.source === "plugin" || status.name.startsWith("plugin:")) continue;`],
    ['!server.name.startsWith("claude.ai "),', '!server.name.startsWith("claude.ai ") &&\n                        !server.name.startsWith("plugin:"),'])
  // T3's own test for the notices, with plugin servers added: the expected list stays ["linear"].
  edit('apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.test.ts',
    ['{ name: "claude.ai Gmail", status: "needs-auth", scope: "claudeai" },',
      '{ name: "claude.ai Gmail", status: "needs-auth", scope: "claudeai" },\n            { name: "plugin:legal:slack", status: "needs-auth", source: "plugin" },\n            { name: "plugin:design:figma", status: "needs-auth" },'])
}
edit('apps/web/src/session-logic.ts',
  ['if (item.type === "checkpoint") continue;',
    'if (item.type === "checkpoint") continue;\n    if (item.type === "system_notice" && item.mcpSignIn?.server.startsWith("plugin:")) continue;'])
edits.push([path.join(ROOT, 'apps/web/src/void-plugin-notices.test.ts'), fs.readFileSync(path.join(HERE, 'tests/plugin-notices.test.ts'), 'utf8')])

// On Windows T3 Code sends "Thread completed" as a reminder that stays on screen until it is clicked away, over
// full-screen games and through Do Not Disturb (pingdotgg/t3code#26341). Void Code lets it fade like any other toast
// and it waits in the Notification Center. T3 kept it open because Windows may drop a click from there; the sidebar
// still shows which thread finished.
const notifier = 'apps/web/src/components/ThreadNotificationCoordinator.tsx'
const notifierText = readT3(notifier)
if (!notifierText.includes('requireInteraction')) {
  if (!gone.has(notifier)) say('T3 Code no longer keeps completion notifications open; the notification edit can go.')
} else {
  // T3 Code 0.1.15 asks once per notification (`const windows = isWindowsPlatform(...)`); up to 0.1.14 inline.
  const keepOpen = notifierText.includes('requireInteraction: kind === "completion" && windows,')
    ? 'requireInteraction: kind === "completion" && windows,'
    : 'requireInteraction: kind === "completion" && isWindowsPlatform(navigator.platform),'
  edit(notifier, [keepOpen, 'requireInteraction: false,'])
}
// T3 Code says "Thread completed" only after every background agent the thread waits on has ended. With a workflow
// running in the background (ultracode starts the next one before the last ends) the user heard nothing for hours,
// although the agent answered every message. A run the user started is now announced as soon as it answers; wake
// runs keep T3's rule (see void/web/…/void/voidAnswerNotice.ts).
edit(notifier,
  ['import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";',
    'import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";\nimport { answeredWhileBackgroundWorks } from "./void/voidAnswerNotice";'],
  ['const completed = status === "ready" && thread.latestRun?.status === "completed";',
    'const completed =\n        (status === "ready" ||\n          (status === "waiting" &&\n            answeredWhileBackgroundWorks(rawThread, thread.runtime?.status))) &&\n        thread.latestRun?.status === "completed";'])

// On Windows a Claude CLI that cannot be started (the auto-updater just swapped claude.exe, say) reports only "error",
// never "exit". T3 Code waited for "exit" before it cleaned up, sat out a 10-second timeout and turned the failure
// into a defect. Backport 0189 ends that wait; here the CLI also counts as exited, so nothing is cleaned up after a
// process that never was. (The adapter listens for "error" already, so this changes nothing for a running child.)
edit(adapter,
  ['          child.once("error", () => cliPid() === undefined && resolve());\n',
    '          child.once("error", () => {\n            if (cliPid() !== undefined) return;\n            processExited = true;\n            resolve();\n          });\n'])

// The task list ("Tasks 1/6" above the composer). T3 Code draws Claude's TaskCreate/TaskUpdate and TodoWrite as one,
// but since Claude Code 2.1.268 the SDK gives those tools only to older models (Opus 4.7, Sonnet 4.6, Haiku 4.5 and
// before); newer ones get them with CLAUDE_CODE_ENABLE_TODO_TOOLS=1 (code.claude.com/docs/en/agent-sdk/todo-tracking).
// A value the user set in their own environment wins, so "0" switches the list off again.
edit(adapter,
  ['          [PortScanner.AGENT_THREAD_ENV]: input.threadId,\n',
    '          [PortScanner.AGENT_THREAD_ENV]: input.threadId,\n          CLAUDE_CODE_ENABLE_TODO_TOOLS:\n            (sdkOptions.env ?? hostEnvironment).CLAUDE_CODE_ENABLE_TODO_TOOLS ?? "1",\n'])
// Having the tools is not enough: Claude reaches for them only now and then, and the user saw the list in one thread
// out of many. One line in Void Code's part of the system prompt asks for it on every task with several steps; it
// stays before the user's own --append-system-prompt text, which can still say otherwise.
edit(adapter,
  ['        ...launchAppendSystemPrompt,\n',
    '        "Task list: when TaskCreate/TaskUpdate (or TodoWrite) are available and a request needs more than a couple of steps (several edits, a fix plus its checks, research before a change), first write the steps with them and keep each status current while you work; the user follows them as a list above the composer. Skip it for a single answer or one small edit.",\n        ...launchAppendSystemPrompt,\n'])

// T3 Code 0.1.16 moved its "Agent tasks" into the thread details card, a block that is off by default, and the list the
// user sees lives in two other places: one quiet row per update in the chat, which scrolls away while tools run, and
// the bar below. So that this card (when someone turns it on) starts open as well, as before:
edit('apps/web/src/components/chat/ThreadDetailsTasks.tsx',
  ['  const [expanded, setExpanded] = useState(false);', '  const [expanded, setExpanded] = useState(true);'])
// The task bar: the newest list of the thread stays right above the composer, open with every step, foldable to one
// line (void/web/…/void/VoidTaskDock.tsx). It joins T3 Code's banner stack, so the composer's own notices, the read-aloud
// bar and a pending question keep their order and the bar's height is part of the space the chat reserves.
// A draft has no server thread, so it gets no ref and no subscription.
// Right above that stack (outside the dock, which hides itself without a banner) stands the Token Optimizer's bar
// (void/web/…/void/VoidTokenBar.tsx): the figure of the model on the top edge of whatever is topmost, the task list or
// the composer, and its height is part of the space the chat reserves. A draft shows the model of the picker.
edit('apps/web/src/components/chat/ChatComposer.tsx',
  ['import { ReadAloudBar } from "./ReadAloudBar";\n',
    'import { ReadAloudBar } from "./ReadAloudBar";\nimport { VoidSignInNotice } from "../void/VoidSignInNotice";\nimport { VoidTaskDock } from "../void/VoidTaskDock";\nimport { VoidTokenBar } from "../void/VoidTokenBar";\n'],
  ['      <ComposerBanner.Dock>\n',
    '      <VoidTokenBar\n        threadId={routeKind === "server" ? routeThreadRef.threadId : null}\n        instanceId={selectedModelSelection.instanceId}\n        model={selectedModelSelection.model}\n        contextTokens={contextTokens}\n        contextWindow={contextWindow}\n      />\n      <ComposerBanner.Dock>\n'],
  // The context figures come from the chat, the same the card beside it shows: two numbers, so the composer, which is
  // memoized, renders again only when they change.
  ['  reportedModelSelection?: ModelSelection | null;\n  activeProjectId: ProjectId | null;\n',
    '  reportedModelSelection?: ModelSelection | null;\n  contextTokens: number | null;\n  contextWindow: number | null;\n  activeProjectId: ProjectId | null;\n'],
  ['    reportedModelSelection,\n    activeProjectId,\n',
    '    reportedModelSelection,\n    contextTokens,\n    contextWindow,\n    activeProjectId,\n'],
  ['          <ReadAloudBar />\n',
    '          <VoidSignInNotice environmentId={environmentId} status={selectedProviderEntry?.snapshot ?? null} />\n          <VoidTaskDock threadRef={routeKind === "server" ? routeThreadRef : null} />\n          <ReadAloudBar />\n'])
// V11, the start screen of a new thread, from the Token Optimizer's bar (void/web/…/void/VoidTokenBar.tsx): the figure
// of the picked model above the question, and one line with its limits below the composer, where T3 Code puts the
// start screen's notices (a notice takes the line's place). The bar stays away from the start screen. With the
// extension off both stay empty and the start screen is T3 Code's.
edit('apps/web/src/components/chat/DraftHeroHeadline.tsx',
  ['import { TriageDraftHero } from "./TriageDraftHero";\n',
    'import { TriageDraftHero } from "./TriageDraftHero";\nimport { VoidStartFigure } from "../void/VoidTokenBar";\n'],
  ['    <div className="mx-auto flex w-full max-w-5xl flex-col items-center">\n',
    '    <div className="mx-auto flex w-full max-w-5xl flex-col items-center">\n      <VoidStartFigure />\n'])
edit('apps/web/src/components/ChatView.tsx',
  ['import { DraftHeroHeadline } from "./chat/DraftHeroHeadline";\n',
    'import { DraftHeroHeadline } from "./chat/DraftHeroHeadline";\nimport { VoidStartLimits } from "./void/VoidTokenBar";\n'],
  ['                      {isDraftHeroState && composerBannerItems.length > 0 ? (\n',
    '                      {isDraftHeroState ? <VoidStartLimits /> : null}\n                      {isDraftHeroState && composerBannerItems.length > 0 ? (\n'],
  ['                                reportedModelSelection={reportedModelSelection}\n',
    '                                reportedModelSelection={reportedModelSelection}\n                                contextTokens={activeContextWindow?.usedTokens ?? null}\n                                contextWindow={activeContextWindow?.maxTokens ?? null}\n'])
// One name per limit, as in the token bar (void/web/…/void/voidLimitName.ts): "5 h" instead of "Session".
edit('apps/web/src/components/chat/ThreadDetailsUsage.tsx',
  ['import { UsageAccessDialog } from "../usage/UsageAccessDialog";\n',
    'import { UsageAccessDialog } from "../usage/UsageAccessDialog";\nimport { voidLimitName } from "../void/voidLimitName";\n'],
  ['  const timeLeft = paceRemainingPercent(window, now);\n',
    '  const timeLeft = paceRemainingPercent(window, now);\n  const name = voidLimitName(gt, window);\n'],
  ['      label={window.label}\n      fill={displayed}\n      tone={limitTone(left)}\n      tick={timeLeft',
    '      label={name}\n      fill={displayed}\n      tone={limitTone(left)}\n      tick={timeLeft'],
  ['              ? gt`${{ label: window.label }}: ${{ used: displayed }}% used`\n              : gt`${{ label: window.label }}: ${{ left }}% left`}\n          </span>\n          {details',
    '              ? gt`${{ label: name }}: ${{ used: displayed }}% used`\n              : gt`${{ label: name }}: ${{ left }}% left`}\n          </span>\n          {details'],
  ['  const accounts = window.members.length;\n',
    '  const accounts = window.members.length;\n  const name = voidLimitName(gt, {\n    label: window.label,\n    windowDurationMins: window.members[0]?.window.windowDurationMins,\n  });\n'],
  ['      label={window.label}\n      fill={displayed}\n      tone={limitTone(left)}\n      tick={\n',
    '      label={name}\n      fill={displayed}\n      tone={limitTone(left)}\n      tick={\n'],
  ['                ? gt`${{ label: window.label }}: ${{ used: displayed }}% used across ${{ accounts }} accounts`\n                : gt`${{ label: window.label }}: ${{ used: displayed }}% used`\n',
    '                ? gt`${{ label: name }}: ${{ used: displayed }}% used across ${{ accounts }} accounts`\n                : gt`${{ label: name }}: ${{ used: displayed }}% used`\n'],
  ['                ? gt`${{ label: window.label }}: ${{ left }}% left across ${{ accounts }} accounts`\n                : gt`${{ label: window.label }}: ${{ left }}% left`}\n',
    '                ? gt`${{ label: name }}: ${{ left }}% left across ${{ accounts }} accounts`\n                : gt`${{ label: name }}: ${{ left }}% left`}\n'])
edit('apps/web/src/components/usage/UsageLimits.tsx',
  ['import { useClientSettings', 'import { voidLimitName } from "../void/voidLimitName";\nimport { useClientSettings'],
  ['  const label = window.label;\n', '  const label = voidLimitName(gt, window);\n'],
  ['<span className="truncate text-muted-foreground">{window.label}</span>',
    '<span className="truncate text-muted-foreground">{voidLimitName(gt, window)}</span>'])
// V13: "… is not signed in" needs the user, so it sits in that stack on top of the task list (VoidSignInNotice, for the
// provider the composer sends with) instead of over the first message. The banner above the chat leaves that case out;
// every other provider state keeps its banner there.
edit('apps/web/src/components/chat/ProviderStatusBanner.tsx',
  ['  const setup = canManageProviders ? welcomeSetupFor(status) : null;\n',
    '  const setup = canManageProviders ? welcomeSetupFor(status) : null;\n  if (setup !== null) return null;\n'])

// Gold details in the default design (void/web/apps/web/src/void-theme.css): the tokens, and a thin gold line at the
// active thread. Other designs set data-theme-id; there the line is transparent. Buttons keep T3 Code's blue.
edit('apps/web/src/index.css', ['@import "tailwindcss";', '@import "tailwindcss";\n@import "./void-theme.css";'])
edit('apps/web/src/components/sidebar/SidebarThreadRow.tsx',
  // Only the start of the class list: T3 Code 0.1.16 added forced-colors classes behind it.
  ['      ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70',
    '      ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70 before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-void-accent-line'])
// T3 Code's lint lets only button.tsx colour a <Button>: the gold "Allow" of the Computer Use card is a variant there,
// built like "default" (in other designs it takes their accent, see void-theme.css).
edit('apps/web/src/components/ui/button.tsx',
  ['        "warning-outline":\n',
    '        "void-gold":\n          "not-disabled:inset-shadow-[0_1px_--theme(--color-white/16%)] border-void-gold bg-void-gold text-void-gold-ink shadow-void-gold/24 shadow-xs [:active,[data-pressed]]:inset-shadow-[0_1px_--theme(--color-black/8%)] [:disabled,:active,[data-pressed]]:shadow-none [:hover,[data-pressed]]:bg-void-gold/90",\n        "warning-outline":\n'])

// What is left of T3 in words users read where no translation is involved (those go through rename-texts.mjs):
// a design named after T3's own app, the name Poke and Claude give the connector, three server errors and the
// title of the feedback thread. Feedback really goes to T3's servers, so that title names T3 Code's team.
edit('packages/shared/src/themePalettes.ts', ['label: "T3 Chat",', 'label: "Rose",'])
edit('apps/web/src/components/mcp/mcpApps.ts',
  ['name=T3%20Code&', `name=${encodeURIComponent(brand.name)}&`],
  ['connectorName=T3%20Code&', `connectorName=${encodeURIComponent(brand.name)}&`])
edit('apps/server/src/orchestration-v2/Orchestrator.ts',
  ['title: "Feedback for the T3 team",', `title: ${JSON.stringify(`Feedback for the ${UPSTREAM_TEAM.en}`)},`])
edit('apps/server/src/provider/AcpRegistrySessions.ts',
  ['"Could not create a T3 thread for the ACP session."', '"Could not create a thread for the ACP session."'])
edit('apps/server/src/ws.ts',
  ['"Delete the imported T3 thread before deleting its native ACP session."', '"Delete the imported thread before deleting its native ACP session."'])
edit('packages/provider-core/src/server/failure.ts',
  ['"T3 could not confirm whether conversation history reached the provider. Retry the turn to recover the session."',
    `"${brand.name} could not confirm whether conversation history reached the provider. Retry the turn to recover the session."`])
edit(adapter,
  ['"T3 could not confirm Claude bypass permissions here, so Full access is running with approval checks."',
    `"${brand.name} could not confirm Claude bypass permissions here, so Full access is running with approval checks."`])

// Settings: the group "Void Code", its pages and search entries, and the filter behind views made of several of
// T3 Code's pages (void/settings-source.mjs).
applySettings(edit)

// The Void Code design gets a gold inner ring in its two orbs (V10); the blue ring that marks the choice stays.
edit('apps/web/src/components/settings/ThemePreviewCircles.tsx',
  ['                <ThemePreviewCircle colors={preview.colors} mode={mode} />\n',
    '                <ThemePreviewCircle colors={preview.colors} mode={mode} />\n                {previews === STANDARD_THEME_CARDS[0]?.previews ? (\n                  <span\n                    aria-hidden\n                    data-void-theme-ring\n                    className="pointer-events-none absolute inset-2 rounded-full"\n                    style={{ boxShadow: "inset 0 0 0 3px #e0a74e" }}\n                  />\n                ) : null}\n'])
// Product usage data: Void Code sends none (Z5), so T3 Code's sentences that say it collects some now say that
// (void/web/.../void/VoidUsageData.tsx). A managed policy keeps its own sentence. The privacy policy is Void Code's.
edit('apps/web/src/legalLinks.ts',
  ['export const PRIVACY_POLICY_URL = "https://t3.codes/privacy-policy";',
    'export const PRIVACY_POLICY_URL =\n  "https://github.com/Vipex9999/void-code/blob/void/docs/CODE_SIGNING.md#privacy-policy";'])
edit('apps/web/src/components/settings/SettingsPanels.tsx',
  ['import { managedTelemetryOffMessage, usePrimaryManagedPolicy } from "../../state/managedPolicy";\n',
    'import { managedTelemetryOffMessage, usePrimaryManagedPolicy } from "../../state/managedPolicy";\nimport { VoidPrivacySentence } from "../void/VoidUsageData";\n'],
  ['            telemetryOff === undefined\n              ? gt`How we handle your data, including the pseudonymous product usage data T3 Code collects.`\n              : gt`How we handle your data. ${{ telemetryOff }}`\n',
    '            telemetryOff === undefined ? (\n              <VoidPrivacySentence />\n            ) : (\n              gt`How we handle your data. ${{ telemetryOff }}`\n            )\n'])
edit('apps/web/src/components/onboarding/WelcomePage.tsx',
  ['import { PRIVACY_POLICY_URL } from "../../legalLinks";\n',
    'import { PRIVACY_POLICY_URL } from "../../legalLinks";\nimport { VoidUsageDataNotice } from "../void/VoidUsageData";\n'],
  ['        <T>\n          T3 Code collects pseudonymous product usage data to improve the app. To opt out, see the{" "}\n          <a\n            className="underline decoration-current/40 underline-offset-2 hover:text-muted-foreground"\n            href={PRIVACY_POLICY_URL}\n            target="_blank"\n            rel="noreferrer noopener"\n          >\n            privacy policy\n          </a>\n          .\n        </T>\n',
    '        <VoidUsageDataNotice />\n'])
// Computer Use asks for apps with an MCP elicitation; Void Code draws its own card for those (app icon, tier, warning).
edit('apps/web/src/components/chat/TimelinePendingApprovalRow.tsx',
  // Under timelineRowContext's import: T3 Code 0.1.16 dropped the WorkLog import we used to sit under.
  ['import { TimelineRowCtx } from "./timelineRowContext";\n',
    'import { TimelineRowCtx } from "./timelineRowContext";\nimport { VoidComputerAccessCard } from "./VoidComputerAccessCard";\nimport { parseVoidComputerCard } from "./voidComputerCard";\n'],
  ['  const canRespond = approval.responseCapability === "live";\n  return (',
    '  const canRespond = approval.responseCapability === "live";\n  const voidCard = approval.requestKind === "mcp-elicitation" ? parseVoidComputerCard(approval.detail) : null;\n  if (voidCard) return <VoidComputerAccessCard approval={approval} card={voidCard} />;\n  return ('])
// Antigravity and the Gemini CLI do not pass that elicitation on; their cards come from the Computer Use service and
// show at the end of the open thread's timeline, where T3 Code shows its own pending approvals.
edit('apps/web/src/components/chat/MessagesTimeline.tsx',
  ['import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";\n',
    'import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";\nimport { VoidComputerWindowCards } from "./VoidComputerWindowCards";\n'],
  ['      {footer}\n      {unmatchedPendingApprovals.length > 0 ? (',
    '      {footer}\n      <VoidComputerWindowCards\n        key={routeThreadKey}\n        threadKey={routeThreadKey}\n        canOperate={canOperateThread}\n      />\n      {unmatchedPendingApprovals.length > 0 ? ('])
// V1/V2: the task list lives above the composer (VoidTaskDock). In the chat it only repeated itself: a grey
// "Tasks 2/5 · …" row per update and Claude's TaskCreate/TaskUpdate calls. Both leave the timeline before anything is
// grouped (void/web/…/void/voidTaskRows.ts), so the rows around them group as if they had never been there. The server
// keeps turning those calls into the list.
edit('apps/web/src/components/chat/MessagesTimeline.logic.ts',
  ['import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";\n',
    'import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";\nimport { withoutVoidTaskRows } from "../void/voidTaskRows";\n'],
  ['  const entries = withoutSupersededBlankReplies(input.timelineEntries);\n',
    '  const entries = withoutSupersededBlankReplies(withoutVoidTaskRows(input.timelineEntries));\n'])
// V3: texts the server writes in English (provider status, thread notices) get the window's words where they show
// (void/web/…/void/serverTexts.ts); the server keeps its English for logs and other clients. Five places: the notice row
// in the chat, the reason after "Run interrupted", the provider status in the banner and the model picker, the model
// picker's sidebar, and the provider summary in Settings.
edit('apps/web/src/session-logic.ts',
  ['import { m, type MessageResolver } from "./i18n/messages";\n',
    'import { m, type MessageResolver } from "./i18n/messages";\nimport { voidServerText } from "./components/void/serverTexts";\n'],
  ['          label: item.summary,\n', '          label: voidServerText(item.summary, input.resolve ?? m),\n'])
edit('apps/web/src/components/chat/V2LifecycleRow.tsx',
  ['import { runStopReasonLabel } from "@t3tools/client-runtime/contract-labels";\n',
    'import { runStopReasonLabel } from "@t3tools/client-runtime/contract-labels";\nimport { voidStopReason } from "../void/serverTexts";\n'],
  ['    const reason = runStopReasonLabel(item.message, m);\n',
    '    const reason = voidStopReason(item.message, m) ?? runStopReasonLabel(item.message, m);\n'])
edit('apps/web/src/components/chat/ProviderStatusBanner.tsx',
  ['import { SharedTooltipTrigger } from "../ui/shared-tooltip";\n',
    'import { SharedTooltipTrigger } from "../ui/shared-tooltip";\nimport { voidServerText } from "../void/serverTexts";\n'],
  ['  if (status.message) return status.message;\n', '  if (status.message) return voidServerText(status.message, resolve);\n'])
edit('apps/web/src/components/chat/ModelPickerSidebar.tsx',
  ['import type { MessageResolver } from "../../i18n/messages";\n',
    'import type { MessageResolver } from "../../i18n/messages";\nimport { voidOptionalServerText } from "../void/serverTexts";\n'],
  ['  const message = entry.snapshot.message?.trim();\n',
    '  const message = voidOptionalServerText(entry.snapshot.message?.trim(), resolve);\n'])
edit('apps/web/src/components/settings/providerStatus.ts',
  ['import { m, type MessageResolver } from "../../i18n/messages";\n',
    'import { m, type MessageResolver } from "../../i18n/messages";\nimport { voidProviderTexts } from "../void/serverTexts";\n'],
  ['export function getProviderSummary(\n  provider: ServerProvider | undefined,\n  resolve: MessageResolver = m,\n) {\n',
    'export function getProviderSummary(\n  serverProvider: ServerProvider | undefined,\n  resolve: MessageResolver = m,\n) {\n  const provider = voidProviderTexts(serverProvider, resolve);\n'])

// V4: the sidebar names a thread's computer only when there are several (void/…/void/voidEnvironmentLabels.ts). The
// rule sits where the labels are made, so rows, search and the "move to" menus follow it alike.
edit('apps/web/src/components/Sidebar.tsx',
  ['import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";\n',
    'import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";\nimport { voidEnvironmentLabels } from "./void/voidEnvironmentLabels";\n'],
  ['  const environmentLabelById = new Map(\n    environments.map((environment) => [environment.environmentId, environment.label] as const),\n  );\n',
    '  const environmentLabelById = voidEnvironmentLabels(environments);\n'])
// T3 Code's own test of the cards knows one computer and its name on every card. Here a second one is connected, so
// the heights it expects stay true; two cases more hold a single computer, where the line without the name folds and
// the height a card reserves off screen has to fold with it.
edit('apps/web/src/components/Sidebar.browser.test.tsx',
  ['    // Threads on two machines show the environment; the long thread lives on the second one.\n',
    '    {\n      name: "one computer, its name not shown",\n      layout: {},\n      heights: [64, 64, 82, 64, 64],\n      oneComputer: true,\n    },\n'
    + '    {\n      name: "one computer, a line for its name only",\n      layout: {\n        top: ["projectIcon", "projectName", "spacer", "time"],\n        middle: ["title"],\n        bottom: ["environment:wide"],\n'
    + '        hidden: ["branch", "terminals", "subagents", "pullRequest", "issues", "agents"],\n      },\n      heights: [64, 64, 64, 64, 64],\n      oneComputer: true,\n    },\n'
    + '    // Threads on two machines show the environment; the long thread lives on the second one.\n'],
  ['    const environments = "environments" in row ? row.environments : 1;\n',
    '    const environments = "environments" in row ? row.environments : 1;\n    const oneComputer = "oneComputer" in row;\n'],
  ['      ...(environments === 2 ? [{ environmentId: remoteId, label: remoteLabel }] : []),\n',
    '      ...(oneComputer ? [] : [{ environmentId: remoteId, label: remoteLabel }]),\n'],
  ['      // The environment shows wherever the layout places it, as on main, even with one machine.\n',
    '      // The environment shows wherever the layout places it, unless there is only one.\n'],
  ['      expect(showsEnvironment, `${state}: environment shown`).toBe(placesEnvironment);\n',
    '      expect(showsEnvironment, `${state}: environment shown`).toBe(\n        placesEnvironment && !oneComputer,\n      );\n'])

// Z5: Void Code sends no product usage data. T3 Code's sending stays off in its server, and neither a setting nor
// T3CODE_TELEMETRY_ENABLED turns it on. Tested in void/web/apps/server/src/telemetry/VoidTelemetryDefault.test.ts.
edit('apps/server/src/telemetry/AnalyticsService.ts',
  ['  const enabledByDefault = !isCiEnvironment(hostEnvironment);\n  const enabledAtStartup = Option.getOrElse(telemetryConfig.enabled, () => enabledByDefault);\n',
    '  const enabledByDefault = (false as boolean) && !isCiEnvironment(hostEnvironment);\n  const enabledAtStartup =\n    (false as boolean) && Option.getOrElse(telemetryConfig.enabled, () => enabledByDefault);\n'])

// Void Code is its own app: its command is `void` (void/identity-source.mjs, texts: void/text-rules.mjs), new worktree branches
// start with void/ (t3/ ones are still recognised), a paired desktop shows as Void Code, and agents never send feedback to T3 Code's team.
edit('apps/web/src/components/settings/BranchNamingSettings.tsx',
  ['import { useSearchableSetting } from "./settingsSearch";\n', 'import { useSearchableSetting } from "./settingsSearch";\nimport { VoidBranchPrefixHint } from "../void/VoidOwnTexts";\n'],
  ['          description={gt`For example, t3 or t3/ produces t3/add-search. Leave empty for no prefix.`}\n', '          description={<VoidBranchPrefixHint />}\n'])
edit('packages/contracts/src/settings.ts',
  ['  branchNamePrefix: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed("t3"))),\n',
    '  branchNamePrefix: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed("void"))),\n'],
  ['          placeholder: "~/.codex-t3/personal",\n', '          placeholder: "~/.codex-void/personal",\n'])
edit('packages/shared/src/git.ts',
  ['export const WORKTREE_BRANCH_PREFIX = "t3";\n', 'export const WORKTREE_BRANCH_PREFIX = "void";\n'],
  ['  `^(?:${WORKTREE_BRANCH_PREFIX}[-/]${TEMP_WORKTREE_HEX_TOKEN}|t3code(',
    '  `^(?:(?:${WORKTREE_BRANCH_PREFIX}|t3)[-/]${TEMP_WORKTREE_HEX_TOKEN}|t3code('])
edit('packages/shared/src/paletteSearch.ts',
  ['  `^(?:(?:${WORKTREE_BRANCH_PREFIX}|t3code)/(?=\\\\S)|${WORKTREE_BRANCH_PREFIX}-(?=[0-9a-f]{8}$))`,\n',
    '  `^(?:(?:${WORKTREE_BRANCH_PREFIX}|t3|t3code)/(?=\\\\S)|(?:${WORKTREE_BRANCH_PREFIX}|t3)-(?=[0-9a-f]{8}$))`,\n'],
  ['  `(^| )${WORKTREE_BRANCH_PREFIX}-(?=[0-9a-f]{1,8}(?: |$))`,\n', '  `(^| )(?:${WORKTREE_BRANCH_PREFIX}|t3)-(?=[0-9a-f]{1,8}(?: |$))`,\n'])
edit('apps/desktop/src/backend/DesktopLocalEnvironmentAuth.ts',
  ['              label: "T3 Code Desktop",\n', '              label: "Void Code Desktop",\n'])
edit('apps/server/src/environment/ServerEnvironment.ts',
  ['      agentFeedback: true,\n', '      agentFeedback: false,\n'])
edit('apps/server/src/orchestration-v2/ProviderSessionManager.ts',
  ['            Effect.map((settings) => settings.agentFeedback.mode),\n', '            Effect.map(() => "off" as const),\n'])
edit('apps/server/src/mcp/McpHttpServer.ts',
  ['      agentFeedback: settings.agentFeedback.mode,\n', '      agentFeedback: "off" as const,\n'])
edit('apps/server/src/cli/feedback.ts',
  ['    if (agentFeedback.mode === "off") return yield* new FeedbackOffError({});\n',
    '    if ((true as boolean) || agentFeedback.mode === "off") return yield* new FeedbackOffError({});\n'])

// The desktop app hands its server what to start as through a pipe. T3 Code waits one second for it; on a slow or busy PC
// that is over too soon, and the server starts as a web server: the browser opens and the app never leaves its first picture.
edit('apps/server/src/cli/config.ts',
  ['readBootstrapEnvelope(DesktopBackendBootstrap, bootstrapFd)\n', 'readBootstrapEnvelope(DesktopBackendBootstrap, bootstrapFd, { timeoutMs: 30_000 })\n'])

// "New in Void Code": once after an update, next to T3 Code's own dialog hosts. Beside it, VoidLimitsRefresh:
// the Token Optimizer bar's ask for fresh usage limits goes to T3 Code's own limit refresh.
// The import sits under CommandPalette's: T3 Code 0.1.15 moved the dialog hosts' imports (LazyRootDialogs).
edit('apps/web/src/routes/__root.tsx',
  ['import { CommandPalette } from "../components/CommandPalette";\n',
    'import { CommandPalette } from "../components/CommandPalette";\nimport { VoidWhatsNew } from "../components/void/VoidWhatsNew";\nimport { VoidLimitsRefresh } from "../components/void/VoidLimitsRefresh";\n'],
  ['      <UseInAnotherAppDialogHost />\n', '      <UseInAnotherAppDialogHost />\n      <VoidWhatsNew />\n      <VoidLimitsRefresh />\n'])

// Project folders: where new projects and No project threads live, and moving them (void/folders-source.mjs).
applyFolders(edit)

// Void Code's own identity next to T3 Code (void/identity-source.mjs), and the T3 names still in sight (void/names-source.mjs).
applyIdentity(edit, editAll)
applyNames(edit)
applyInstaller(edit)
applyLinux(edit, editAll) // Linux: names and packages of its own (void/linux-source.mjs)
for (const [file, text] of linuxFiles()) edits.push([path.join(ROOT, file), text])
;(await import('./sync-source.mjs')).applySync(edit) // Cloud Sync in the server (void/sync-source.mjs)
await import('./phone-source.mjs').then(phone => phone.applyPhone({ edit, editAll, edits, missing, touched, root: ROOT, probe: PROBE }))
applyWelcome(edit)
for (const [file, picture] of welcomePictures()) edits.push([path.join(ROOT, file), picture])

// Our files keep their paths under void/web; none of them may replace a file of T3 Code.
const webFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? webFiles(path.join(dir, e.name)) : [path.join(dir, e.name)])
for (const file of webFiles(path.join(HERE, 'web'))) {
  const target = path.join(ROOT, path.relative(path.join(HERE, 'web'), file))
  if (fs.existsSync(target)) {
    const file = path.relative(ROOT, target).split(path.sep).join('/')
    if (!PROBE) throw new Error(`${file} exists upstream now; rename ours`)
    missing.push({ file, anchor: null, found: 1, note: 'exists upstream now; ours needs another name' })
    continue
  }
  fs.mkdirSync(path.dirname(target), { recursive: true })
  edits.push([target, fs.readFileSync(file, 'utf8')])
}

// The small "T3" drawing at the top left; "Code" next to it is plain text and stays.
// A probe names it as gone when T3 Code drops the file; the build writes ours either way, as always.
if (fs.existsSync(path.join(ROOT, 'apps/web/src/components/T3Wordmark.tsx'))) touched.add('apps/web/src/components/T3Wordmark.tsx')
else if (PROBE) missing.push({ file: 'apps/web/src/components/T3Wordmark.tsx', anchor: null, found: 0 })
edits.push([path.join(ROOT, 'apps/web/src/components/T3Wordmark.tsx'), fs.readFileSync(path.join(HERE, 'assets/Wordmark.tsx'), 'utf8')])

// Icons: same file names as upstream, our pictures.
const icons = path.join(HERE, 'assets/icons')
for (const name of fs.readdirSync(icons)) {
  const target = path.join(ROOT, 'assets/prod', name)
  if (!fs.existsSync(target)) {
    if (!PROBE) throw new Error(`assets/prod/${name} no longer exists upstream`)
    missing.push({ file: `assets/prod/${name}`, anchor: null, found: 0 })
    continue
  }
  touched.add(`assets/prod/${name}`)
  edits.push([target, fs.readFileSync(path.join(icons, name))])
}

// Nothing may still read T3 Code's data folder or its variables: one reader left behind would open the T3 app's data.
missing.push(...checkIdentity(ROOT, edits))

if (PROBE) {
  // Only files that exist in this T3 Code version: a gone one shows up under "missing".
  const files = [...touched].filter(f => !gone.has(f)).sort()
  console.log(JSON.stringify({ files, missing }, null, 2))
} else {
  const lines = missing.map(m => m.note ? `${m.file}: ${m.note}:\n  ${m.anchor}` : `${m.file}: expected the anchor once, found it ${m.found} times:\n  ${m.anchor}`)
  if (missing.length) throw new Error(`${missing.length} anchor(s) not found, nothing written:\n${lines.join('\n')}`)
  for (const [p, content] of edits) fs.writeFileSync(p, content)
  console.log(`Void Code: ${edits.length} files written.`)
}
