// The first start (used by apply-source.mjs). First comes our welcome page with its moving picture, the phone app's
// (VoidWelcomeIntro.tsx in void/web/…/void/), then T3 Code's Welcome page, which greets as Void Code (VoidWelcome.tsx);
// that page itself, its guided setup of the agents and its import stay T3 Code's. When it is done, the
// list "First steps" stands at the bottom of the sidebar (VoidFirstSteps.tsx), with examples for a first task under the
// start screen's field (VoidExampleTasks.tsx). Two of its steps open a window of their own: the tour (VoidTour.tsx) and
// "Pick features" (VoidPickFeatures.tsx).
import fs from 'node:fs'

const WELCOME = 'apps/web/src/components/onboarding/WelcomePage.tsx'

/** The pictures of the welcome page: [path in the checkout, content]. They are the phone app's (void/assets/phone). */
export const welcomePictures = () => ['horizon.jpg', 'orbits.png', 'mark.png', 'light.png', 'trail.png', 'spark.png']
  .map(name => [`apps/web/src/assets/void-welcome-${name}`, fs.readFileSync(new URL(`./assets/phone/welcome-${name}`, import.meta.url))])

export function applyWelcome(edit) {
  // The sign-in to T3 Connect no longer stands before everything else: nothing needs it at first, and the step did not
  // say whose account it is. It stays under "Phone" on this page and in the settings.
  edit('apps/web/src/routes/welcome.tsx',
    ['    // Plain first-run setup only: a shortcut into one part of setup goes straight there.\n    <DesktopSignInStep enabled={!reviewProjects && !resumeAgents && setupInstanceId === undefined}>\n',
      '    // Void Code: never a sign-in to T3 Connect before setup; Phone and Settings offer it.\n    <DesktopSignInStep enabled={false}>\n      <VoidWelcomeStart enabled={!reviewProjects && !resumeAgents && setupInstanceId === undefined} />\n'],
    // The end of the page starts the list, but only for someone who sees the page for the first time.
    ['import { useNewThreadHandler } from "../hooks/useHandleNewThread";\n',
      'import { useNewThreadHandler } from "../hooks/useHandleNewThread";\nimport { useVoidWelcomeDone } from "../components/void/useVoidFirstSteps";\nimport { VoidWelcomeStart } from "../components/void/VoidWelcomeIntro";\n'],
    ['  const openNewThread = useNewThreadHandler();\n', '  const openNewThread = useNewThreadHandler();\n  const voidWelcomeDone = useVoidWelcomeDone();\n'],
    ['          setDismissed(true);\n', '          setDismissed(true);\n          voidWelcomeDone();\n'])
  edit(WELCOME,
    ['import { WorkspacePageHeader } from "../WorkspacePageHeader";\n',
      'import { WorkspacePageHeader } from "../WorkspacePageHeader";\nimport { useVoidPhoneAppTitle, VoidPhoneTitle, VoidWelcomeHeadline, VoidWelcomeNext } from "../void/VoidWelcome";\n'],
    // The greeting on this computer. Another computer keeps T3 Code's headline, which names it.
    ['  const gt = useGT();\n  const [bright, muted] =\n',
      '  const gt = useGT();\n  if (label === null) return <VoidWelcomeHeadline readyCount={readyCount} action={action} />;\n  const [bright, muted] =\n'],
    ['          label === null\n            ? gt`Set up your agents.`\n            : gt`Set up your agents on ${{ computer: label }}.`,\n',
      '          gt`Set up your agents on ${{ computer: label }}.`,\n'],
    // What comes after "Start", in the place of T3 Code's empty one.
    ['              {projectsOpen ? (\n                <span />\n', '              {projectsOpen ? (\n                <VoidWelcomeNext />\n'],
    // Reading how much of a limit is used opens the agent's sign-in, so it waits for a yes.
    ['  const [includeUsage, setIncludeUsage] = useState(true);\n', '  const [includeUsage, setIncludeUsage] = useState(false);\n'],
    // The phone app is T3 Code's; rename-texts.mjs would call it Void Code's.
    ['function PhoneSection({ environmentId }: { readonly environmentId: EnvironmentId }) {\n  const gt = useGT();\n',
      'function PhoneSection({ environmentId }: { readonly environmentId: EnvironmentId }) {\n  const gt = useGT();\n  const phoneAppTitle = useVoidPhoneAppTitle();\n'],
    ['          <span className="min-w-0 flex-1 text-sm font-medium text-foreground">\n            <T>Use T3 Code on your phone</T>\n          </span>\n',
      '          <VoidPhoneTitle />\n'],
    ['                title={gt`T3 Code app for iPhone and Android`}\n', '                title={phoneAppTitle}\n'])
  // The list, above the row with Settings.
  edit('apps/web/src/components/sidebar/SidebarChrome.tsx',
    ['import { SharedTooltipTrigger } from "../ui/shared-tooltip";\n',
      'import { SharedTooltipTrigger } from "../ui/shared-tooltip";\nimport { VoidFirstSteps } from "../void/VoidFirstSteps";\n'],
    ['      </div>\n      <SidebarUtilityMenu />\n    </SidebarFooter>\n',
      '      </div>\n      <VoidFirstSteps />\n      <SidebarUtilityMenu />\n    </SidebarFooter>\n'],
    // The tour points at this button; everything else it shows has a name of T3 Code's already (voidTour.ts).
    ['            icon={<SettingsIcon />}\n', '            icon={<SettingsIcon data-void-tour="settings" />}\n'])
  // The two windows, beside "New in Void Code" (apply-source.mjs).
  edit('apps/web/src/routes/__root.tsx',
    ['import { VoidWhatsNew } from "../components/void/VoidWhatsNew";\n',
      'import { VoidWhatsNew } from "../components/void/VoidWhatsNew";\nimport { VoidGuide } from "../components/void/VoidGuide";\n'],
    ['      <VoidWhatsNew />\n', '      <VoidWhatsNew />\n      <VoidGuide />\n'])
  // The examples, below the line with the limits (apply-source.mjs). A notice of T3 Code takes their place too.
  edit('apps/web/src/components/ChatView.tsx',
    ['import { VoidStartLimits } from "./void/VoidTokenBar";\n',
      'import { VoidStartLimits } from "./void/VoidTokenBar";\nimport { VoidExampleTasks } from "./void/VoidExampleTasks";\n'],
    ['                      {isDraftHeroState ? <VoidStartLimits /> : null}\n',
      '                      {isDraftHeroState && composerBannerItems.length === 0 ? (\n                        <VoidExampleTasks target={composerDraftTarget} project={activeProject} />\n                      ) : null}\n                      {isDraftHeroState ? <VoidStartLimits /> : null}\n'])
  // T3 Code's own tests of the page, with our greeting and the box that starts empty.
  edit('apps/web/src/components/onboarding/WelcomePage.agents.browser.test.tsx',
    ['  expect(pageText()).toContain("Set up your agents. Install, sign in, paste a code.");\n',
      '  expect(pageText()).toContain("Welcome to Void Code. Connect an agent first.");\n'],
    ['  expect(pageText()).toContain("You\'re set. 1 agent ready.");\n',
      '  expect(pageText()).toContain("Welcome to Void Code. 1 agent ready.");\n'])
  edit('apps/web/src/components/onboarding/WelcomePage.import.browser.test.tsx',
    ['  expect(state.scan).not.toHaveBeenCalled();\n\n  await click("Find my projects");\n  expect(state.scan).toHaveBeenCalledWith({ environmentId: primaryId });\n',
      '  expect(state.scan).not.toHaveBeenCalled();\n\n  // Void Code: usage stats only once the user ticks the box.\n  const usage = document.querySelector<HTMLElement>(\'[role="checkbox"]\')!;\n  expect(usage.getAttribute("aria-checked")).toBe("false");\n  await act(async () => usage.click());\n  await click("Find my projects");\n  expect(state.scan).toHaveBeenCalledWith({ environmentId: primaryId });\n'])
}
