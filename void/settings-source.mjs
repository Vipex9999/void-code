// Void Code: the settings menu. Read by apply-source.mjs, which calls it with its edit(). Our pages and search entries are
// data in settings-pages.mjs, the areas and tabs in void/web/…/settings/void/voidSettingsPlaces.ts; everything that puts
// them into T3 Code's files is here.
import { VOID_PAGES, VOID_SEARCH } from './settings-pages.mjs'

export function applySettings(edit) {
  // Our own pages (void/web): three made of parts of T3 Code's pages, one per feature, Skills & Plugins, and About Void
  // Code. They stand in no group of T3 Code's menu: void/web/…/voidSettingsPlaces.ts says where every page belongs.
  // Written the way T3 Code's formatter wants it (100 columns): the terms on one line while they fit.
  const voidSearchTerms = terms => {
    const line = `    searchTerms: [${terms.map(t => `msg(${JSON.stringify(t)})`).join(', ')}],`
    return line.length <= 100 ? `${line}\n` : `    searchTerms: [\n${terms.map(t => `      msg(${JSON.stringify(t)}),\n`).join('')}    ],\n`
  }
  const voidSearchItem = item => `  {\n    id: ${JSON.stringify(item.id)},\n    title: msg(${JSON.stringify(item.title)}),\n    to: "/settings/${item.page}",\n${voidSearchTerms(item.terms)}  },\n`
  edit('apps/web/src/components/settings/settingsSearch.ts',
    ['import type { ResolvedSettingsScope } from "./settingsScope";\n',
      'import type { ResolvedSettingsScope } from "./settingsScope";\nimport {\n  VOID_MOVED_SECTIONS,\n  VOID_RENAMED_PATHS,\n  voidPlacedItems,\n} from "./void/voidSettingsPlaces";\n'],
    ['  | "/settings/labs"\n', `${VOID_PAGES.map(({ path: p }) => `  | "/settings/${p}"\n`).join('')}  | "/settings/labs"\n`],
    ['  "/settings/labs": msg("Labs"),', `${VOID_PAGES.map(({ path: p, label }) => `  "/settings/${p}": msg(${JSON.stringify(label)}),\n`).join('')}  "/settings/labs": msg("Labs"),`],
    ['  "/settings/labs": null,', `${VOID_PAGES.map(({ path: p }) => `  "/settings/${p}": null,\n`).join('')}  "/settings/labs": null,`],
    // T3 Code's list stays as it is and keeps giving the ids their type; what the app searches is that list with every
    // setting at its place in the menu.
    ['const SETTINGS_SEARCH_ITEMS = [\n', `export const T3_SETTINGS_SEARCH_ITEMS = [\n${VOID_SEARCH.map(voidSearchItem).join('')}`],
    ['export type SettingsSearchItemId = (typeof SETTINGS_SEARCH_ITEMS)[number]["id"];\n',
      `export type SettingsSearchItemId = (typeof T3_SETTINGS_SEARCH_ITEMS)[number]["id"];

/** Void Code: the settings where the menu has them (void/voidSettingsPlaces.ts). */
const SETTINGS_SEARCH_ITEMS = voidPlacedItems(T3_SETTINGS_SEARCH_ITEMS, SETTINGS_SECTION_LABELS);
`],
    // Old links.
    ['  ["/settings/beta", "/settings/labs"],\n', '  ["/settings/beta", "/settings/labs"],\n  ...VOID_RENAMED_PATHS,\n'],
    ['  ...RENAMED_SETTINGS_PATHS.keys(),\n', '  // Void Code: its settings stand in several places now.\n  "/settings/threads",\n  ...RENAMED_SETTINGS_PATHS.keys(),\n'],
    ['  ["about", "/settings/about"],\n', '  ["about", "/settings/about"],\n  // Void Code: the last entry of a name counts.\n  ...VOID_MOVED_SECTIONS,\n'])
  // T3 Code's own check of the search names the page it had the fallback model on.
  edit('apps/web/src/components/settings/settingsSearch.test.ts',
    ['        id: "fallback-model",\n        to: "/settings/threads",\n', '        id: "fallback-model",\n        to: "/settings/models",\n'])
  // InfoIcon is there already.
  edit('apps/web/src/components/settings/SettingsSidebarNav.tsx',
    ['  FlaskConicalIcon,\n', `  FlaskConicalIcon,\n${VOID_PAGES.map(page => page.icon).filter(icon => icon !== 'InfoIcon').toSorted().map(icon => `  ${icon},\n`).join('')}`],
    ['  "/settings/labs": FlaskConicalIcon,', `${VOID_PAGES.map(({ path: p, icon }) => `  "/settings/${p}": ${icon},\n`).join('')}  "/settings/labs": FlaskConicalIcon,`],
    // The licence list opens from About Void Code.
    ['  "/settings/open-source-licenses": "/settings/about",\n', '  "/settings/open-source-licenses": "/settings/void-about",\n'])
  edit('apps/web/src/components/settings/SettingsScopeSentence.tsx',
    ['  "/settings/open-source-licenses",\n]);', `  "/settings/open-source-licenses",\n  // Void Code's pages act on this computer only.\n${VOID_PAGES.filter(page => !page.scoped).map(({ path: p }) => `  "/settings/${p}",\n`).join('')}]);`])

  // Pages made of parts of several of T3 Code's pages: which part shows where is data (VOID_VIEWS in
  // voidSettingsPlaces.ts); the route only hands over the panels.
  const viewImport = 'import { VoidSettingsPage } from "../components/settings/void/VoidSettingsPage";\n'
  edit('apps/web/src/routes/_chat.settings.general.tsx',
    ['import { GeneralSettingsPanel } from "../components/settings/SettingsPanels";\n', `import { GeneralSettingsPanel } from "../components/settings/SettingsPanels";\n${viewImport}`],
    ['  return <GeneralSettingsPanel />;\n', '  return (\n    <VoidSettingsPage path="/settings/general" panels={{ general: <GeneralSettingsPanel /> }} />\n  );\n'])
  edit('apps/web/src/routes/_chat.settings.appearance.tsx',
    ['import { AppearanceSettingsPanel } from "../components/settings/AppearanceSettingsPanel";\n', `import { AppearanceSettingsPanel } from "../components/settings/AppearanceSettingsPanel";\n${viewImport}`],
    ['  return <AppearanceSettingsPanel />;\n', '  return (\n    <VoidSettingsPage\n      path="/settings/appearance"\n      panels={{ appearance: <AppearanceSettingsPanel /> }}\n    />\n  );\n'])
  edit('apps/web/src/routes/_chat.settings.chat.tsx',
    ['import { ChatSettingsPanel } from "../components/settings/SettingsPanels";\n', `import { AppearanceSettingsPanel } from "../components/settings/AppearanceSettingsPanel";\nimport { ChatSettingsPanel } from "../components/settings/SettingsPanels";\n${viewImport}`],
    ['export const Route = createFileRoute("/_chat/settings/chat")({ component: ChatSettingsPanel });\n', `function SettingsChatRoute() {
  return (
    <VoidSettingsPage
      path="/settings/chat"
      panels={{ chat: <ChatSettingsPanel />, appearance: <AppearanceSettingsPanel /> }}
    />
  );
}

export const Route = createFileRoute("/_chat/settings/chat")({ component: SettingsChatRoute });
`])
  edit('apps/web/src/routes/_chat.settings.threads.tsx',
    ['import { ThreadsSettingsPanel } from "../components/settings/SettingsPanels";\n', `import { ThreadsSettingsPanel } from "../components/settings/SettingsPanels";\n${viewImport}`],
    ['export const Route = createFileRoute("/_chat/settings/threads")({\n  component: ThreadsSettingsPanel,\n', `function SettingsThreadsRoute() {
  return (
    <VoidSettingsPage path="/settings/threads" panels={{ threads: <ThreadsSettingsPanel /> }} />
  );
}

export const Route = createFileRoute("/_chat/settings/threads")({
  component: SettingsThreadsRoute,
`])
  edit('apps/web/src/routes/_chat.settings.worktrees.tsx',
    ['import { WorktreesSettingsPanel } from "../components/settings/WorktreesSettings";\n', `import { ThreadsSettingsPanel } from "../components/settings/SettingsPanels";\n${viewImport}import { WorktreesSettingsPanel } from "../components/settings/WorktreesSettings";\n`],
    ['export const Route = createFileRoute("/_chat/settings/worktrees")({\n  component: WorktreesSettingsPanel,\n', `function SettingsWorktreesRoute() {
  return (
    <VoidSettingsPage
      path="/settings/worktrees"
      panels={{ threads: <ThreadsSettingsPanel />, worktrees: <WorktreesSettingsPanel /> }}
    />
  );
}

export const Route = createFileRoute("/_chat/settings/worktrees")({
  component: SettingsWorktreesRoute,
`])
  edit('apps/web/src/routes/_chat.settings.access.tsx',
    ['import { ConnectionsSettings } from "../components/settings/ConnectionsSettings";\n', `import { ConnectionsSettings } from "../components/settings/ConnectionsSettings";\nimport { AboutSettingsPanel } from "../components/settings/SettingsPanels";\n${viewImport}`],
    ['  return <ConnectionsSettings view="access" />;\n', '  return (\n    <VoidSettingsPage\n      path="/settings/access"\n      panels={{ access: <ConnectionsSettings view="access" />, about: <AboutSettingsPanel /> }}\n    />\n  );\n'])

  // The filter behind views made of several of T3 Code's pages (void/web/…/settings/void/VoidSettingsView.tsx). T3 Code's
  // components go on under another name; the ones its panels import ask the view first which sections and rows are its
  // own. Outside a view there is nothing to ask and they hand everything through, so every page looks as before.
  edit('apps/web/src/components/settings/settingsLayout.tsx',
    ['import { SettingsScopeSentence } from "./SettingsScopeSentence";\n',
      'import { SettingsScopeSentence } from "./SettingsScopeSentence";\nimport { rowShown, sectionRule } from "./void/voidSettingsPlaces";\nimport {\n  useSectionTitle,\n  VoidPanelRuleContext,\n  VoidSectionRuleContext,\n} from "./void/voidSettingsRules";\n'],
    ['export function SettingsSection({\n', 'function T3SettingsSection({\n'],
    ['export function SettingsRow({\n', 'function T3SettingsRow({\n'],
    ['export function SettingsPageContainer({\n', 'function T3SettingsPageContainer({\n'],
    ['export function scrollToSettingsTarget(\n', `/** Void Code: T3 Code's section, unless the view around it leaves the section out. */
export function SettingsSection(props: ComponentPropsWithoutRef<typeof T3SettingsSection>) {
  const panel = useContext(VoidPanelRuleContext);
  const rule = panel === null ? null : sectionRule(panel, props.id);
  const title = useSectionTitle(rule, props.title);
  if (panel === null) return <T3SettingsSection {...props} />;
  if (rule === null) return null;
  // The view decides about the panel's own sections, not about what a shown one holds.
  return (
    <VoidPanelRuleContext value={null}>
      <VoidSectionRuleContext value={rule}>
        <T3SettingsSection {...props} title={title} />
      </VoidSectionRuleContext>
    </VoidPanelRuleContext>
  );
}

/** Void Code: T3 Code's row, unless the view shows it on another page. */
export function SettingsRow(props: ComponentPropsWithoutRef<typeof T3SettingsRow>) {
  const rule = useContext(VoidSectionRuleContext);
  if (rule === null) return <T3SettingsRow {...props} />;
  if (!rowShown(rule, props.id)) return null;
  // Rows inside a shown row, such as those of a dialog it opens, belong to it.
  return (
    <VoidSectionRuleContext value={null}>
      <T3SettingsRow {...props} />
    </VoidSectionRuleContext>
  );
}

/** Void Code: inside a view only the view itself scrolls and handles search jumps. */
export function SettingsPageContainer(
  props: ComponentPropsWithoutRef<typeof T3SettingsPageContainer>,
) {
  const panel = useContext(VoidPanelRuleContext);
  return panel === null ? <T3SettingsPageContainer {...props} /> : props.children;
}

export function scrollToSettingsTarget(
`])
  edit('apps/web/src/components/settings/AdvancedSettings.tsx',
    ['import { createContext, type ReactNode, use, useState } from "react";\n',
      'import { type ComponentPropsWithoutRef, createContext, type ReactNode, use, useState } from "react";\n'],
    ['import { useSettingsSearchTargetId } from "./settingsLayout";\n',
      'import { useSettingsSearchTargetId } from "./settingsLayout";\nimport { foldShown } from "./void/voidSettingsPlaces";\nimport { VoidSectionRuleContext } from "./void/voidSettingsRules";\n'],
    ['/**\n * Folds power-user rows at the end of a section.', `/** Void Code: T3 Code's fold, unless the view shows all of its rows on another page. */
export function AdvancedSettings(props: ComponentPropsWithoutRef<typeof T3AdvancedSettings>) {
  return foldShown(use(VoidSectionRuleContext), props.targetIds) ? (
    <T3AdvancedSettings {...props} />
  ) : null;
}

/**
 * Folds power-user rows at the end of a section.`],
    ['export function AdvancedSettings({\n', 'function T3AdvancedSettings({\n'])
}
