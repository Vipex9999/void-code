// Void Code: the settings menu. Read by apply-source.mjs, which calls it with its edit(). The pages and search entries
// of the group "Void Code" are data in settings-pages.mjs; everything that puts them into T3 Code's files is here.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { VOID_GROUP, VOID_PAGES, VOID_SEARCH as VOID_SEARCH_ITEMS } from './settings-pages.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export function applySettings(edit) {
  // Settings → group "Void Code" below T3 Code's "Agents" (V7): the extensions overview, one page per extension, and
  // About Void Code, all our own pages (void/web). Search finds each page, the extensions also by name. The pages talk
  // to void/extensions/host.mjs and act on this computer only, so they show no scope menu (V6).
  const extensionNames = fs.readdirSync(path.join(HERE, 'features'), { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => JSON.parse(fs.readFileSync(path.join(HERE, 'features', e.name, 'feature.json'), 'utf8')).name)
  const VOID_SEARCH = VOID_SEARCH_ITEMS.map(item => item.id === 'extensions' ? { ...item, terms: [...item.terms, ...extensionNames] } : item)
  // Written the way T3 Code's formatter wants it (100 columns): the terms on one line while they fit.
  const voidSearchTerms = terms => {
    const line = `    searchTerms: [${terms.map(t => `msg(${JSON.stringify(t)})`).join(', ')}],`
    return line.length <= 100 ? `${line}\n` : `    searchTerms: [\n${terms.map(t => `      msg(${JSON.stringify(t)}),\n`).join('')}    ],\n`
  }
  const voidSearchItem = item => `  {\n    id: ${JSON.stringify(item.id)},\n    title: msg(${JSON.stringify(item.title)}),\n    to: "/settings/${item.page}",\n${voidSearchTerms(item.terms)}  },\n`
  edit('apps/web/src/components/settings/settingsSearch.ts',
    ['  | "/settings/labs"\n', `${VOID_PAGES.map(({ path: p }) => `  | "/settings/${p}"\n`).join('')}  | "/settings/labs"\n`],
    ['  "/settings/labs": msg("Labs"),', `${VOID_PAGES.map(({ path: p, label }) => `  "/settings/${p}": msg(${JSON.stringify(label)}),\n`).join('')}  "/settings/labs": msg("Labs"),`],
    ['      "/settings/scheduled-tasks",\n    ],\n  },\n',
      `      "/settings/scheduled-tasks",\n    ],\n  },\n  {\n    heading: msg(${JSON.stringify(VOID_GROUP)}),\n    paths: [\n${VOID_PAGES.map(({ path: p }) => `      "/settings/${p}",\n`).join('')}    ],\n  },\n`],
    // Exported up to T3 Code 0.1.13, module-private since 0.1.14.
    ['SETTINGS_SEARCH_ITEMS = [\n', `SETTINGS_SEARCH_ITEMS = [\n${VOID_SEARCH.map(voidSearchItem).join('')}`],
    ['  "/settings/labs": null,', `${VOID_PAGES.map(({ path: p }) => `  "/settings/${p}": null,\n`).join('')}  "/settings/labs": null,`])
  edit('apps/web/src/components/settings/SettingsSidebarNav.tsx',
    ['  FlaskConicalIcon,\n', '  FlaskConicalIcon,\n  GaugeIcon,\n  MousePointerIcon,\n  PuzzleIcon,\n  SendIcon,\n'],
    ['  "/settings/labs": FlaskConicalIcon,', `${VOID_PAGES.map(({ path: p, icon }) => `  "/settings/${p}": ${icon},\n`).join('')}  "/settings/labs": FlaskConicalIcon,`])
  edit('apps/web/src/components/settings/SettingsScopeSentence.tsx',
    ['  "/settings/open-source-licenses",\n]);', `  "/settings/open-source-licenses",\n  // Void Code's pages act on this computer only.\n${VOID_PAGES.map(({ path: p }) => `  "/settings/${p}",\n`).join('')}]);`])

  // The filter behind views made of several of T3 Code's pages (void/web/…/settings/void/VoidSettingsView.tsx). T3 Code's
  // components go on under another name; the ones its panels import ask the view first which sections and rows are its
  // own. Outside a view there is nothing to ask and they hand everything through, so every page looks as before.
  edit('apps/web/src/components/settings/settingsLayout.tsx',
    ['import { SettingsScopeSentence } from "./SettingsScopeSentence";\n',
      'import { SettingsScopeSentence } from "./SettingsScopeSentence";\nimport { rowShown, sectionRule } from "./void/voidSettingsPlaces";\nimport {\n  orderedRows,\n  VoidPanelRuleContext,\n  VoidSectionRuleContext,\n} from "./void/voidSettingsRules";\n'],
    ['export function SettingsSection({\n', 'function T3SettingsSection({\n'],
    ['export function SettingsRow({\n', 'function T3SettingsRow({\n'],
    ['export function SettingsPageContainer({\n', 'function T3SettingsPageContainer({\n'],
    ['export function scrollToSettingsTarget(\n', `/** Void Code: T3 Code's section, unless the view around it leaves the section out. */
export function SettingsSection(props: ComponentPropsWithoutRef<typeof T3SettingsSection>) {
  const panel = useContext(VoidPanelRuleContext);
  if (panel === null) return <T3SettingsSection {...props} />;
  const rule = sectionRule(panel, props.id);
  if (rule === null) return null;
  // The view decides about the panel's own sections, not about what a shown one holds.
  return (
    <VoidPanelRuleContext value={null}>
      <VoidSectionRuleContext value={rule}>
        <T3SettingsSection {...props} title={rule.title ?? props.title}>
          {orderedRows(rule, props.children)}
        </T3SettingsSection>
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
