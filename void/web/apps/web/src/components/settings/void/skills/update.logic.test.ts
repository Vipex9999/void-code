import { describe, expect, it } from "vite-plus/test";

import { diffLines, orderedChanges, versionDates } from "./update.logic";

describe("what a newer version changes", () => {
  it("shows the lines that differ, and none of what is the same further away", () => {
    const before = ["one", "two", "three", "four", "five", "six", "seven", "eight"];
    const after = before.with(1, "TWO").with(7, "EIGHT");
    expect(diffLines(before.join("\n"), after.join("\n"))).toEqual([
      { kind: "same", text: "one" },
      { kind: "removed", text: "two" },
      { kind: "added", text: "TWO" },
      { kind: "same", text: "three" },
      { kind: "gap", text: "" },
      { kind: "same", text: "seven" },
      { kind: "removed", text: "eight" },
      { kind: "added", text: "EIGHT" },
    ]);
  });

  it("does not take another kind of line end for a change", () => {
    expect(diffLines("one\r\ntwo\r\n", "one\ntwo\n")).toEqual([]);
  });

  it("leaves nothing out of a long one", () => {
    const long = Array.from({ length: 1000 }, (_, at) => `line ${at}`).join("\n");
    expect(diffLines("", long)).toHaveLength(1000);
  });

  it("puts new and changed scripts first", () => {
    const files = [
      { path: "a.md", was: "a.md", kind: "removed" },
      { path: "B.md", was: "b.md", kind: "renamed" },
      { path: "SKILL.md", was: "SKILL.md", kind: "changed" },
      { path: "c.md", was: null, kind: "added" },
      { path: "z.py", was: null, kind: "added" },
      { path: "y.py", was: "y.py", kind: "changed" },
    ] as const;
    const order = orderedChanges({ files, scripts: ["z.py"], changedScripts: ["y.py"] });
    expect(order.map(({ path }) => path)).toEqual([
      "z.py",
      "y.py",
      "SKILL.md",
      "c.md",
      "B.md",
      "a.md",
    ]);
  });

  it("says the year once", () => {
    const day = (text: string) => new Date(`${text}T12:00:00`).getTime();
    expect(versionDates(day("2026-11-06"), day("2026-11-14"), "de")).toEqual({
      from: "6. November",
      to: "14. November 2026",
    });
    expect(versionDates(day("2025-11-06"), day("2026-11-14"), "de").from).toBe("6. November 2025");
    expect(versionDates(null, day("2026-11-14"), "de").from).toBeNull();
  });
});
