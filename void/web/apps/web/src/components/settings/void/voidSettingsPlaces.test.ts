import { describe, expect, it } from "vite-plus/test";

import {
  foldShown,
  orderRows,
  rowShown,
  sectionRule,
  type VoidPanelRule,
  type VoidSectionRule,
} from "./voidSettingsPlaces";

const idOf = (row: { readonly id?: string }) => row.id;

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
    const rule: VoidSectionRule = { rows: { only: ["sidebar-row-layout"] }, title: "Thread rows" };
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
    expect(foldShown({ first: ["panel-animations"] }, targets)).toBe(true);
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

describe("orderRows", () => {
  const rows = [{ id: "usage" }, {}, { id: "language" }, { id: "new" }, { id: "time-format" }];

  it("brings the named rows to the top in the order named and keeps the others in theirs", () => {
    expect(orderRows(rows, ["time-format", "language"], idOf)).toEqual([
      { id: "time-format" },
      { id: "language" },
      { id: "usage" },
      {},
      { id: "new" },
    ]);
  });

  it("changes nothing without names, and ignores a name no row has", () => {
    expect(orderRows(rows, [], idOf)).toEqual(rows);
    expect(orderRows(rows, ["gone", "language"], idOf).map(idOf)).toEqual([
      "language",
      "usage",
      undefined,
      "new",
      "time-format",
    ]);
  });

  it("leaves the list it got alone", () => {
    const before = [...rows];
    orderRows(rows, ["time-format"], idOf);
    expect(rows).toEqual(before);
  });
});
