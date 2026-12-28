// Where every setting stands. T3 Code's panels stay whole: the wrappers in settingsLayout.tsx and AdvancedSettings.tsx
// (void/settings-source.mjs) ask here what shows. Where a list is divided, one view takes the rest (`except`) and the
// others count up theirs (`only`): what nobody named, or has no id, is never lost.
import type { Msg } from "gt-react";

// Types only: settingsSearch.ts itself reads this file.
import type { SettingsPath, SettingsSearchItem } from "../settingsSearch";
import {
  VOID_AREA_LABELS,
  VOID_MORE_TERMS,
  VOID_SECTION_TITLES,
  VOID_TAB_LABELS,
} from "./voidSettingsLabels";

export type VoidAreaId =
  | "general"
  | "appearance"
  | "chat"
  | "agents"
  | "projects"
  | "connections"
  | "system";

/** Every settings page is a tab, except one opened from another page and the one Void Code's own replaced. */
export type VoidTabPath = Exclude<SettingsPath, "/settings/diagnostics" | "/settings/about">;

export interface VoidTab {
  readonly path: VoidTabPath;
  /** Shows only where some environment has the MCP gateway on, or its server offers secret providers. */
  readonly needs?: "tools" | "secrets";
  readonly switch?: VoidSwitchId;
}

/** What the user switches on: a feature by its folder in void/features, or a switch of T3 Code's. */
export type VoidSwitchId =
  | "computer-use"
  | "telegram"
  | "cloud-sync"
  | "token-optimizer"
  | "snap-shot"
  | "devices";

/** The names of Lucide symbols. */
export type VoidAreaIcon =
  | "Settings2Icon"
  | "PaletteIcon"
  | "MessageSquareTextIcon"
  | "BotIcon"
  | "FolderGit2Icon"
  | "NetworkIcon"
  | "WrenchIcon";

export interface VoidArea {
  readonly id: VoidAreaId;
  readonly icon: VoidAreaIcon;
  readonly tabs: readonly VoidTab[];
}

/** The menu, in its order. An area opens its first tab. */
export const VOID_AREAS: readonly VoidArea[] = [
  {
    id: "general",
    icon: "Settings2Icon",
    tabs: [
      { path: "/settings/general" },
      { path: "/settings/keybindings" },
      { path: "/settings/voice" },
      { path: "/settings/snap-shot", switch: "snap-shot" },
    ],
  },
  {
    id: "appearance",
    icon: "PaletteIcon",
    tabs: [
      { path: "/settings/appearance" },
      { path: "/settings/typography" },
      { path: "/settings/sidebar" },
    ],
  },
  {
    id: "chat",
    icon: "MessageSquareTextIcon",
    tabs: [
      { path: "/settings/chat" },
      { path: "/settings/threads" },
      { path: "/settings/token-optimizer", switch: "token-optimizer" },
      { path: "/settings/archived" },
    ],
  },
  {
    id: "agents",
    icon: "BotIcon",
    // The fullest area. What is needed least comes last: in a narrow window it is out of sight first.
    tabs: [
      { path: "/settings/providers" },
      { path: "/settings/models" },
      { path: "/settings/skills" },
      { path: "/settings/browser" },
      { path: "/settings/computer-use", switch: "computer-use" },
      { path: "/settings/scheduled-tasks" },
      { path: "/settings/devices", switch: "devices" },
      { path: "/settings/tools", needs: "tools" },
    ],
  },
  {
    id: "projects",
    icon: "FolderGit2Icon",
    tabs: [
      { path: "/settings/projects" },
      { path: "/settings/worktrees" },
      { path: "/settings/source-control" },
      { path: "/settings/diffs" },
    ],
  },
  {
    id: "connections",
    icon: "NetworkIcon",
    tabs: [
      { path: "/settings/access" },
      { path: "/settings/connections" },
      { path: "/settings/telegram", switch: "telegram" },
      { path: "/settings/cloud-sync", switch: "cloud-sync" },
      { path: "/settings/secrets", needs: "secrets" },
    ],
  },
  {
    id: "system",
    icon: "WrenchIcon",
    tabs: [
      { path: "/settings/maintenance" },
      { path: "/settings/labs" },
      { path: "/settings/void-about" },
    ],
  },
];

/** Pages opened from another page: its tab stays the active one. */
export const VOID_SUBPAGES: Readonly<Record<string, VoidTabPath>> = {
  "/settings/diagnostics": "/settings/maintenance",
  "/settings/open-source-licenses": "/settings/void-about",
};

/** The menu where some tabs have nothing to show, as no server offers what they are for. */
export function voidAreas(offered: {
  readonly tools: boolean;
  readonly secrets: boolean;
}): readonly VoidArea[] {
  return VOID_AREAS.map((area) => ({
    ...area,
    tabs: area.tabs.filter((tab) => tab.needs === undefined || offered[tab.needs]),
  }));
}

/** A choice from a list of ids: these ones, or all but these ones. */
export type VoidSettingsPick =
  | { readonly only: readonly string[] }
  | { readonly except: readonly string[] };

/** What a view shows of one section. Empty: all of it, as T3 Code has it. */
export interface VoidSectionRule {
  readonly rows?: VoidSettingsPick;
  /** Another heading. */
  readonly title?: string | Msg;
}

/** What a view shows of one panel. Empty: all of it, as T3 Code has it. */
export interface VoidPanelRule {
  readonly sections?: VoidSettingsPick;
  /** Rules for sections of which the view shows only a part, by section id. */
  readonly parts?: Readonly<Record<string, VoidSectionRule>>;
}

/** The panels that pages are made of: T3 Code's by their page there, and two of ours. */
export type VoidPanelName =
  | "general"
  | "appearance"
  | "chat"
  | "threads"
  | "worktrees"
  | "access"
  | "about"
  | "token-optimizer"
  | "void-about";

export type VoidViewPart =
  | { readonly panel: VoidPanelName; readonly rule?: VoidPanelRule }
  /** A section of ours among T3 Code's (VoidSettingsPage.tsx). */
  | { readonly section: VoidOwnSectionId }
  /** A quiet sentence that leads to a page where one might look as well (VoidSeeAlso.tsx). */
  | { readonly seeAlso: VoidSeeAlsoId };

export type VoidOwnSectionId = "thread-card";

export type VoidSeeAlsoId = "phone-notifications" | "limits-reached" | "limits-used";

const THEME_ROWS = [
  "setting-appearance-contrast",
  "setting-glass-opacity",
  "panel-animations",
  "environment-identification",
];

/** The pages made of parts, each part in its order. A page that is not here is one panel, whole. */
export const VOID_VIEWS = {
  "/settings/general": [
    {
      panel: "general",
      rule: {
        sections: { only: ["display"] },
        parts: { display: { rows: { except: ["usage-limits-show-used"] } } },
      },
    },
    { panel: "general", rule: { sections: { except: ["display", "sidebar"] } } },
    { seeAlso: "phone-notifications" },
  ],
  "/settings/appearance": [
    {
      panel: "appearance",
      rule: {
        sections: { except: ["typography"] },
        parts: { "appearance-interface": { rows: { only: THEME_ROWS } } },
      },
    },
  ],
  "/settings/typography": [{ panel: "appearance", rule: { sections: { only: ["typography"] } } }],
  "/settings/sidebar": [
    { panel: "general", rule: { sections: { only: ["sidebar"] } } },
    {
      panel: "appearance",
      rule: {
        sections: { only: ["appearance-interface"] },
        parts: {
          "appearance-interface": {
            rows: { only: ["sidebar-row-layout"] },
            title: VOID_SECTION_TITLES.threadRows,
          },
        },
      },
    },
  ],
  "/settings/chat": [
    { panel: "chat" },
    {
      panel: "appearance",
      rule: {
        sections: { only: ["appearance-interface"] },
        parts: {
          "appearance-interface": {
            rows: { except: [...THEME_ROWS, "sidebar-row-layout"] },
            title: VOID_SECTION_TITLES.chatDisplay,
          },
        },
      },
    },
  ],
  "/settings/threads": [
    {
      panel: "threads",
      rule: { sections: { except: ["new-projects", "project-defaults", "text-generation"] } },
    },
    { seeAlso: "limits-used" },
  ],
  "/settings/token-optimizer": [
    { panel: "token-optimizer" },
    { section: "thread-card" },
    {
      panel: "general",
      rule: {
        sections: { only: ["display"] },
        parts: {
          display: {
            rows: { only: ["usage-limits-show-used"] },
            title: VOID_SECTION_TITLES.usageBars,
          },
        },
      },
    },
    { seeAlso: "limits-reached" },
  ],
  "/settings/models": [
    { panel: "threads", rule: { sections: { only: ["project-defaults", "text-generation"] } } },
  ],
  "/settings/worktrees": [
    { panel: "threads", rule: { sections: { only: ["new-projects"] } } },
    { panel: "worktrees" },
  ],
  "/settings/access": [
    { panel: "access" },
    {
      panel: "about",
      rule: {
        sections: { only: ["about"] },
        parts: {
          about: { rows: { only: ["mobile-app"] }, title: VOID_SECTION_TITLES.phone },
        },
      },
    },
  ],
  // The version and the button for updates first, then what is new, the source and the licences.
  "/settings/void-about": [
    {
      panel: "about",
      rule: {
        sections: { only: ["about"] },
        parts: { about: { rows: { except: ["mobile-app"] } } },
      },
    },
    { panel: "void-about" },
    { panel: "about", rule: { sections: { except: ["about"] } } },
  ],
} as const satisfies Readonly<Partial<Record<VoidTabPath, readonly VoidViewPart[]>>>;

export type VoidViewPath = keyof typeof VOID_VIEWS;

/** The panels a page is made of; its route hands them over (VoidSettingsPage.tsx). */
export type VoidViewPanel<P extends VoidViewPath> = Extract<
  (typeof VOID_VIEWS)[P][number],
  { readonly panel: VoidPanelName }
>["panel"];

/**
 * The search ids of the rows that stand on another page than T3 Code has them, by that page. The search and old links
 * lead there. A row missing here is found on its old page: voidSettingsPages.browser.test.tsx says so. VOID_VIEWS moves
 * them all but one: void/settings-source.mjs puts "Keep running in tray" beside the other row about quitting.
 */
export const VOID_MOVED_ROWS: Readonly<Partial<Record<VoidViewPath, readonly string[]>>> = {
  "/settings/general": ["keep-running-in-tray"],
  "/settings/sidebar": [
    "navigation-entries",
    "project-grouping",
    "project-order",
    "working-shelf",
    "sidebar-row-layout",
  ],
  "/settings/typography": [
    "interface-font",
    "prompt-font",
    "code-font",
    "terminal-font",
    "separate-fonts",
    "font-smoothing",
    "word-wrap",
  ],
  "/settings/chat": [
    "chat-width",
    "html-preview-width",
    "thread-details-items",
    "effort-display",
    "math-rendering",
    "composer-context",
  ],
  "/settings/token-optimizer": ["usage-limits-show-used"],
  "/settings/models": [
    "project-defaults",
    "default-model",
    "fallback-model",
    "default-permissions",
    "new-threads",
    "text-generation-model",
    "prompt-suggestions",
    "thread-title-instructions",
    "response-streaming",
  ],
  "/settings/worktrees": ["add-project-starts-in", "ghq-clone-layout"],
  "/settings/access": ["mobile-app"],
};

/** Pages that are gone, with the page an old link opens instead when its anchor says nothing more. */
export const VOID_RENAMED_PATHS = [
  ["/settings/about", "/settings/void-about"],
  // The former overview of Void Code's own features. Hints without a closer way there were Computer Use's.
  ["/settings/extensions", "/settings/computer-use"],
] as const satisfies readonly (readonly [string, VoidTabPath])[];

/** Sections that stand on another page now, for links to the section itself. */
export const VOID_MOVED_SECTIONS = [
  ["sidebar", "/settings/sidebar"],
  ["typography", "/settings/typography"],
  ["new-projects", "/settings/worktrees"],
  ["text-generation", "/settings/models"],
  ["about", "/settings/void-about"],
  ["legal", "/settings/void-about"],
] as const satisfies readonly (readonly [string, VoidTabPath])[];

export interface VoidPlace {
  readonly area: VoidArea;
  readonly tab: VoidTab;
}

const PLACES: ReadonlyMap<string, VoidPlace> = new Map(
  VOID_AREAS.flatMap((area) => area.tabs.map((tab) => [tab.path, { area, tab }] as const)),
);

/** The area and the tab of a page, also of one opened from another page; null for an unknown one. */
export function voidPlaceOf(pathname: string): VoidPlace | null {
  const path = pathname.replace(/\/+$/, "");
  return PLACES.get(VOID_SUBPAGES[path] ?? path) ?? null;
}

const NEW_PAGE_OF_PAGE: ReadonlyMap<string, SettingsPath> = new Map(VOID_RENAMED_PATHS);
const NEW_PAGE_OF_ROW: ReadonlyMap<string, SettingsPath> = new Map(
  Object.entries(VOID_MOVED_ROWS).flatMap(([path, ids]) =>
    ids.map((id) => [id, path as VoidViewPath] as const),
  ),
);

/**
 * T3 Code's settings with each one at its place in the menu, for the search, the command palette and old links. A setting
 * is also found by the names of its area and its tab, by the name its page has in T3 Code, and by a few more words.
 */
export function voidPlacedItems(
  items: readonly SettingsSearchItem[],
  t3Pages: Readonly<Record<SettingsPath, string>>,
): readonly SettingsSearchItem[] {
  return items.map((item) => {
    const to = NEW_PAGE_OF_ROW.get(item.id) ?? NEW_PAGE_OF_PAGE.get(item.to) ?? item.to;
    const place = voidPlaceOf(to);
    const more = VOID_MORE_TERMS[item.id];
    const names = [
      ...(more === undefined ? [] : [more]),
      ...(to === item.to ? [] : [t3Pages[item.to]]),
      ...(place === null
        ? []
        : [
            // Each key binding is an entry of its own; an area's name would list them all.
            ...(item.secondary ? [] : [VOID_AREA_LABELS[place.area.id]]),
            VOID_TAB_LABELS[place.tab.path],
          ]),
    ];
    return { ...item, to, searchTerms: [...(item.searchTerms ?? []), ...names] };
  });
}

const WHOLE_SECTION: VoidSectionRule = {};

function picked(pick: VoidSettingsPick | undefined, id: string | undefined): boolean {
  if (pick === undefined) return true;
  if ("only" in pick) return id !== undefined && pick.only.includes(id);
  return id === undefined || !pick.except.includes(id);
}

/** The rule for a section of a panel, or null when this view leaves the section out. */
export function sectionRule(
  panel: VoidPanelRule,
  sectionId: string | undefined,
): VoidSectionRule | null {
  if (!picked(panel.sections, sectionId)) return null;
  return (sectionId !== undefined && panel.parts?.[sectionId]) || WHOLE_SECTION;
}

/** Whether a row shows. No rule means no view around it: T3 Code's page as it is. */
export function rowShown(rule: VoidSectionRule | null, rowId: string | undefined): boolean {
  return picked(rule?.rows, rowId);
}

/**
 * Whether the "Advanced" fold of a section shows. It goes only when every row it names is somewhere else; with the
 * rest it stays when in doubt, as it can hold rows it does not name.
 */
export function foldShown(rule: VoidSectionRule | null, targetIds: readonly string[]): boolean {
  if (rule?.rows === undefined || targetIds.length === 0) return true;
  return targetIds.some((id) => rowShown(rule, id));
}
