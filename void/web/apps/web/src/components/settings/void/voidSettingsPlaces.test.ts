import { mFallback } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import {
  getSettingsSearchTargetScope,
  isSettingsSearchScopeAvailable,
  movedSettingsPath,
  searchSettings,
  SETTINGS_SECTION_LABELS,
  settingsNavGroups,
  T3_SETTINGS_SEARCH_ITEMS,
  type SettingsPath,
  type SettingsSearchItem,
} from "../settingsSearch";
import de from "../../../i18n/translations/de.json";
import en from "../../../i18n/translations/en.json";
import { SETTINGS_DEVICE_ONLY_PATHS } from "../SettingsScopeSentence";
import { VOID_AREA_LABELS, VOID_SECTION_TITLES, VOID_TAB_LABELS } from "./voidSettingsLabels";
import {
  foldShown,
  rowShown,
  sectionRule,
  VOID_AREAS,
  VOID_MOVED_ROWS,
  VOID_MOVED_SECTIONS,
  VOID_SUBPAGES,
  VOID_VIEWS,
  voidAreas,
  voidPlacedItems,
  voidPlaceOf,
  type VoidPanelRule,
  type VoidSectionRule,
  type VoidViewPart,
} from "./voidSettingsPlaces";

const BEFORE: readonly SettingsSearchItem[] = T3_SETTINGS_SEARCH_ITEMS;
const AFTER = voidPlacedItems(BEFORE, SETTINGS_SECTION_LABELS);
const TABS = VOID_AREAS.flatMap((area) => area.tabs);
const PATHS: readonly string[] = TABS.map((tab) => tab.path);
/** Every setting with the page it had in T3 Code and the one it has now. */
const PLACED = BEFORE.map((item, index) => ({
  id: item.id,
  // What a link to the setting names: some are found at the section around them.
  anchor: item.targetId ?? item.id,
  from: item.to,
  to: AFTER[index]!.to,
}));
const MOVED = PLACED.filter(({ from, to }) => from !== to);

describe("the menu", () => {
  it("has seven areas with 29 tabs, two of them more where a server offers what they are for", () => {
    expect(VOID_AREAS).toHaveLength(7);
    expect(TABS.filter((tab) => tab.needs === undefined)).toHaveLength(29);
    expect(TABS.flatMap((tab) => (tab.needs ? [tab.path] : []))).toEqual([
      "/settings/tools",
      "/settings/secrets",
    ]);
    expect(new Set(PATHS).size).toBe(PATHS.length);
  });

  it("has every page of T3 Code and of ours exactly once", () => {
    const t3 = settingsNavGroups(true, true).flatMap((group) => group.paths);
    for (const path of t3) {
      // About Void Code took its settings over.
      if (path !== "/settings/about") expect(PATHS, path).toContain(path);
    }
    const pages = Object.keys(SETTINGS_SECTION_LABELS).filter(
      (path) => path !== "/settings/about" && !(path in VOID_SUBPAGES),
    );
    expect(PATHS.toSorted()).toEqual(pages.toSorted());
  });

  it("leaves out a tab nobody has anything for, and nothing else", () => {
    const shown = (offered: Parameters<typeof voidAreas>[0]) =>
      voidAreas(offered).flatMap((area) => area.tabs.map((tab) => tab.path));
    const all: readonly string[] = PATHS;
    expect(shown({ tools: true, secrets: true })).toEqual(all);
    expect(shown({ tools: false, secrets: true })).toEqual(
      all.filter((path) => path !== "/settings/tools"),
    );
    expect(shown({ tools: true, secrets: false })).toEqual(
      all.filter((path) => path !== "/settings/secrets"),
    );
    // No area is ever empty: its button opens the first tab.
    for (const area of voidAreas({ tools: false, secrets: false })) {
      expect(area.tabs[0]?.needs, area.id).toBeUndefined();
    }
  });

  it("names every area and tab, and no two in one area alike", () => {
    for (const area of VOID_AREAS) {
      expect(mFallback(VOID_AREA_LABELS[area.id])).not.toBe("");
      const names = area.tabs.map((tab) => mFallback(VOID_TAB_LABELS[tab.path]));
      expect(new Set(names).size, area.id).toBe(area.tabs.length);
    }
  });

  it("knows the place of a page, also of one opened from another page", () => {
    const place = (path: string) => {
      const found = voidPlaceOf(path);
      return found && [found.area.id, found.tab.path];
    };
    expect(place("/settings/computer-use")).toEqual(["agents", "/settings/computer-use"]);
    expect(place("/settings/general/")).toEqual(["general", "/settings/general"]);
    expect(place("/settings/diagnostics")).toEqual(["system", "/settings/maintenance"]);
    expect(place("/settings/open-source-licenses")).toEqual(["system", "/settings/void-about"]);
    expect(place("/settings/extensions")).toBeNull();
  });
});

describe("the pages made of parts", () => {
  const parts = Object.entries(VOID_VIEWS).flatMap(([path, view]) =>
    (view as readonly VoidViewPart[]).flatMap((part) =>
      "panel" in part ? [{ path, ...part }] : [],
    ),
  );
  const named = (pick: VoidPanelRule["sections"]) =>
    pick === undefined ? [] : "only" in pick ? pick.only : pick.except;
  /** The pages that show this row of this section of this panel. */
  const pagesOf = (panel: string, section: string | undefined, row: string | undefined) =>
    parts.flatMap((part) => {
      if (part.panel !== panel) return [];
      const rule = sectionRule(part.rule ?? {}, section);
      return rule !== null && rowShown(rule, row) ? [part.path] : [];
    });

  it("show every row of every section on exactly one page, known or not", () => {
    for (const panel of new Set(parts.map((part) => part.panel))) {
      const rules = parts.flatMap((part) =>
        part.panel === panel && part.rule !== undefined ? [part.rule] : [],
      );
      const divided = rules.flatMap((rule) => Object.values(rule.parts ?? {}));
      const sections = [
        ...rules.flatMap((rule) => [...named(rule.sections), ...Object.keys(rule.parts ?? {})]),
        "section-of-a-later-fix",
        undefined,
      ];
      const rows = [
        ...divided.flatMap((rule) => named(rule.rows)),
        "row-of-a-later-fix",
        undefined,
      ];
      for (const section of sections) {
        for (const row of rows) {
          expect(pagesOf(panel, section, row), `${panel}#${section} > ${row}`).toHaveLength(1);
        }
      }
    }
  });

  it("have one page for whatever a later fix adds", () => {
    const later = "of-a-later-fix";
    expect(pagesOf("general", later, later)).toEqual(["/settings/general"]);
    expect(pagesOf("general", "display", later)).toEqual(["/settings/general"]);
    expect(pagesOf("appearance", later, later)).toEqual(["/settings/appearance"]);
    expect(pagesOf("appearance", "appearance-interface", later)).toEqual(["/settings/chat"]);
    expect(pagesOf("threads", later, later)).toEqual(["/settings/threads"]);
    expect(pagesOf("about", later, later)).toEqual(["/settings/void-about"]);
    // "Organization" has no id.
    expect(pagesOf("about", "about", undefined)).toEqual(["/settings/void-about"]);
  });
});

describe("the search and old links", () => {
  it("lead every setting to a tab or a page opened from one", () => {
    for (const { id, to } of PLACED) expect(voidPlaceOf(to), `${id} on ${to}`).not.toBeNull();
  });

  it("know every moved row, and move no other", () => {
    const ids = Object.values(VOID_MOVED_ROWS).flat();
    expect(new Set(ids).size).toBe(ids.length);
    // One that T3 Code has dropped would only be left over here.
    for (const id of ids) {
      expect(
        PLACED.some((item) => item.id === id),
        id,
      ).toBe(true);
    }
    expect(MOVED.filter(({ from }) => from !== "/settings/about").map(({ id }) => id)).toEqual(
      expect.arrayContaining(ids.filter((id) => id !== "mobile-app")),
    );
    expect(MOVED).toHaveLength(38);
  });

  it("bring an old link to the row's new page, and leave one that is still right", () => {
    for (const { id, anchor, from, to } of PLACED) {
      for (const hash of new Set([id, anchor])) {
        expect(movedSettingsPath(from, hash), `${from}#${hash}`).toBe(from === to ? null : to);
      }
    }
  });

  it("bring an old link to a section to its new page", () => {
    const from: Readonly<Record<string, SettingsPath>> = {
      sidebar: "/settings/general",
      typography: "/settings/appearance",
      "new-projects": "/settings/threads",
      "text-generation": "/settings/threads",
      about: "/settings/about",
      legal: "/settings/about",
    };
    expect(VOID_MOVED_SECTIONS.map(([id]) => id).toSorted()).toEqual(Object.keys(from).toSorted());
    for (const [id, to] of VOID_MOVED_SECTIONS) expect(movedSettingsPath(from[id]!, id)).toBe(to);
    // Sections that stayed, although their page was divided.
    expect(movedSettingsPath("/settings/general", "confirmations")).toBeNull();
    expect(movedSettingsPath("/settings/threads", "usage-limits")).toBeNull();
    expect(movedSettingsPath("/settings/appearance", "appearance-interface")).toBeNull();
    // Links that were old before.
    expect(movedSettingsPath("/settings/general", "about")).toBe("/settings/void-about");
    expect(movedSettingsPath("/settings/beta", "")).toBe("/settings/labs");
  });

  it("bring pages that are gone to the one that took over", () => {
    expect(movedSettingsPath("/settings/about", "")).toBe("/settings/void-about");
    expect(movedSettingsPath("/settings/about", "mobile-app")).toBe("/settings/access");
    expect(movedSettingsPath("/settings/extensions", "")).toBe("/settings/computer-use");
    for (const id of ["telegram", "token-optimizer", "computer-use"]) {
      expect(movedSettingsPath("/settings/extensions", id)).toBe(`/settings/${id}`);
    }
  });

  it("allow the same choice of projects and computers for a setting as before", () => {
    // Before, a setting without a scope of its own had the one of its page; so does the new page's.
    const before = new Map(BEFORE.map((item) => [item.id, item.scope]));
    for (const { id, from, to } of MOVED) {
      // Beta has the choice for its other rows; this one was saved on this device there too.
      if (id === "keep-running-in-tray") continue;
      expect(SETTINGS_DEVICE_ONLY_PATHS.has(to), id).toBe(SETTINGS_DEVICE_ONLY_PATHS.has(from));
      const scope = getSettingsSearchTargetScope(id)!.scope;
      for (const kind of ["all", "environment", "project", "checkout"] as const) {
        // General, Appearance, Threads and About, the pages that were divided, had none.
        expect(isSettingsSearchScopeAvailable(scope, kind), `${id} for ${kind}`).toBe(
          isSettingsSearchScopeAvailable(before.get(id) ?? null, kind),
        );
      }
    }
    expect(new Set(MOVED.map(({ from }) => from))).toEqual(
      new Set([
        "/settings/general",
        "/settings/appearance",
        "/settings/threads",
        "/settings/labs",
        "/settings/about",
      ]),
    );
  });

  it("find a setting by the names of its new place and by the one its page had", () => {
    const ids = (query: string) => searchSettings(query).map((item) => item.id);
    expect(ids("appearance")).toEqual(expect.arrayContaining(["chat-width", "word-wrap", "theme"]));
    expect(ids("fonts")).toEqual(expect.arrayContaining(["code-font", "word-wrap"]));
    expect(ids("labs")).toContain("thread-groups");
    expect(ids("experiments")).toContain("thread-groups");
    expect(ids("about")).toEqual(expect.arrayContaining(["app-version", "mobile-app"]));
    expect(ids("model & permissions")).toContain("default-model");
    // The area's name does not list every key binding.
    expect(ids("general").filter((id) => id.startsWith("keybinding-"))).toEqual([]);
  });

  it("find a setting by everyday words, in English and in German", () => {
    const german = de as Readonly<Record<string, unknown>>;
    const words = new Map(
      Object.entries(en).flatMap(([key, text]) =>
        typeof text === "string" && typeof german[key] === "string"
          ? [[text, german[key]] as const]
          : [],
      ),
    );
    const translate = (message: Parameters<typeof mFallback>[0]) => {
      const text = String(mFallback(message));
      return words.get(text) ?? text;
    };
    // Some rows show only in the desktop app on Windows; the search is asked for them all the same.
    const everywhere = AFTER.map((item) => ({ ...item, desktopOnly: false, windowsOnly: false }));
    const looked: Readonly<Record<string, readonly string[]>> = {
      "keep-running-in-tray": [
        "tray",
        "taskbar",
        "close window",
        "background",
        "Infobereich",
        "Taskleiste",
        "Fenster schließen",
        "im Hintergrund",
        "minimieren",
      ],
      "quit-confirmation": ["quit", "close app", "beenden", "Fenster schließen"],
      "keep-awake-while-agents-work": [
        "sleep",
        "hibernate",
        "standby",
        "schlafen",
        "Ruhezustand",
        "Ruhemodus",
        "Energiesparmodus",
        "Energie sparen",
        "wach",
      ],
      "cloud-sync": [
        "sync",
        "second pc",
        "laptop",
        "backup",
        "abgleichen",
        "Abgleich",
        "zweiter PC",
        "OneDrive",
        "Google Drive",
        "Dropbox",
        "Nextcloud",
        "Sicherung",
        "Threads sichern",
        "synchronisieren",
      ],
      "void-about": ["what's new", "changes", "Neuigkeiten", "Neuerungen"],
      "thread-notifications": ["mute", "stumm", "Benachrichtigungen", "Meldungen"],
      "notifications-only-when-needed": ["silent", "lautlos", "weniger Meldungen", "nicht stören"],
      "resize-image-attachments": ["picture size", "photo", "Bilder", "Fotos", "volle Größe"],
      archive: ["search archive", "old chats", "Archiv durchsuchen", "alte Chats"],
    };
    for (const [id, queries] of Object.entries(looked)) {
      for (const query of queries) {
        const found = searchSettings(query, everywhere, translate).map((item) => item.id);
        expect(found, `${query} finds ${id}`).toContain(id);
      }
    }
  });

  it("find Void Code's own features by the word for the former overview", () => {
    const features = ["skills", "computer-use", "telegram", "cloud-sync", "token-optimizer"];
    for (const query of ["extensions", "add-ons"]) {
      expect(searchSettings(query).map((item) => item.id)).toEqual(
        expect.arrayContaining(features),
      );
    }
    expect(searchSettings("extensions").map((item) => item.id)).not.toContain("extensions");
  });
});

describe("sectionRule", () => {
  it("shows every section of a panel without rules, whole", () => {
    expect(sectionRule({}, "sidebar")).toEqual({});
    expect(sectionRule({}, undefined)).toEqual({});
  });

  it("shows only the sections named", () => {
    const panel: VoidPanelRule = { sections: { only: ["sidebar"] } };
    expect(sectionRule(panel, "sidebar")).toEqual({});
    expect(sectionRule(panel, "display")).toBeNull();
    expect(sectionRule(panel, undefined)).toBeNull();
  });

  it("gives the rest every section nobody named, also one without an id", () => {
    const panel: VoidPanelRule = { sections: { except: ["sidebar"] } };
    expect(sectionRule(panel, "sidebar")).toBeNull();
    expect(sectionRule(panel, "new-in-a-fix")).toEqual({});
    expect(sectionRule(panel, undefined)).toEqual({});
  });

  it("hands a divided section its own rule", () => {
    const rule: VoidSectionRule = {
      rows: { only: ["sidebar-row-layout"] },
      title: VOID_SECTION_TITLES.threadRows,
    };
    const panel: VoidPanelRule = {
      sections: { only: ["appearance-interface"] },
      parts: { "appearance-interface": rule, typography: rule },
    };
    expect(sectionRule(panel, "appearance-interface")).toBe(rule);
    // A rule alone does not bring a section back.
    expect(sectionRule(panel, "typography")).toBeNull();
  });
});

describe("rowShown", () => {
  it("shows every row outside a view and in a whole section", () => {
    for (const rule of [null, {}]) {
      expect(rowShown(rule, "chat-width")).toBe(true);
      expect(rowShown(rule, undefined)).toBe(true);
    }
  });

  it("shows only the rows named, none without an id", () => {
    const rule: VoidSectionRule = { rows: { only: ["mobile-app"] } };
    expect(rowShown(rule, "mobile-app")).toBe(true);
    expect(rowShown(rule, "app-version")).toBe(false);
    expect(rowShown(rule, undefined)).toBe(false);
  });

  it("gives the rest every other row, also one without an id", () => {
    const rule: VoidSectionRule = { rows: { except: ["mobile-app"] } };
    expect(rowShown(rule, "mobile-app")).toBe(false);
    expect(rowShown(rule, "app-version")).toBe(true);
    expect(rowShown(rule, undefined)).toBe(true);
  });

  it("puts every row of a divided section in exactly one place", () => {
    const named = ["contrast", "panel-animations"];
    const parts: VoidSectionRule[] = [{ rows: { only: named } }, { rows: { except: named } }];
    for (const id of ["contrast", "panel-animations", "chat-width", undefined]) {
      expect(parts.filter((rule) => rowShown(rule, id))).toHaveLength(1);
    }
  });
});

describe("foldShown", () => {
  const targets = ["panel-animations", "composer-context"];

  it("stays outside a view and in a whole section", () => {
    expect(foldShown(null, targets)).toBe(true);
    expect(foldShown({}, targets)).toBe(true);
  });

  it("stays while one of its rows is here", () => {
    expect(foldShown({ rows: { only: ["contrast", "panel-animations"] } }, targets)).toBe(true);
    expect(foldShown({ rows: { except: ["panel-animations"] } }, targets)).toBe(true);
  });

  it("goes when all of its rows are somewhere else", () => {
    expect(foldShown({ rows: { only: ["contrast"] } }, targets)).toBe(false);
    expect(foldShown({ rows: { except: targets } }, targets)).toBe(false);
  });

  it("stays when it names no rows", () => {
    expect(foldShown({ rows: { only: ["contrast"] } }, [])).toBe(true);
  });
});
