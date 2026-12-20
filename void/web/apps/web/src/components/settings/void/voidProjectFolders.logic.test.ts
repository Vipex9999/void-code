import { describe, expect, it } from "vite-plus/test";

import { voidFolderProblem, voidFolderSummary } from "./voidProjectFolders.logic";

const empty = { voidProjectsDirectory: "", voidScratchDirectory: "" };

describe("voidFolderProblem", () => {
  it("accepts full paths and an empty value", () => {
    expect(voidFolderProblem("voidProjectsDirectory", "C:\\Users\\me\\Dev", empty)).toBeNull();
    expect(voidFolderProblem("voidProjectsDirectory", "~/Dev", empty)).toBeNull();
    expect(voidFolderProblem("voidProjectsDirectory", "/home/me/dev", empty)).toBeNull();
    expect(voidFolderProblem("voidProjectsDirectory", "\\\\nas\\dev", empty)).toBeNull();
    expect(voidFolderProblem("voidScratchDirectory", "", empty)).toBeNull();
  });

  it("refuses relative paths", () => {
    expect(voidFolderProblem("voidProjectsDirectory", "Dev", empty)).toBe("relative");
    expect(voidFolderProblem("voidScratchDirectory", "./scratch", empty)).toBe("relative");
  });

  it("lets the No project folder sit inside the projects folder", () => {
    expect(
      voidFolderProblem("voidScratchDirectory", "C:\\Dev\\Kein Projekt", {
        ...empty,
        voidProjectsDirectory: "C:\\Dev",
      }),
    ).toBeNull();
  });

  it("refuses one folder for both, or a No project folder holding the projects", () => {
    expect(
      voidFolderProblem("voidScratchDirectory", "c:/dev/", {
        ...empty,
        voidProjectsDirectory: "C:\\Dev",
      }),
    ).toBe("same");
    expect(
      voidFolderProblem("voidProjectsDirectory", "C:\\Dev\\inner", {
        ...empty,
        voidScratchDirectory: "C:\\Dev",
      }),
    ).toBe("same");
  });
});

describe("voidFolderSummary", () => {
  it("sorts the items by what happened", () => {
    const item = { kind: "project" as const, title: "A", from: "/a", to: "/b" };
    const summary = voidFolderSummary({
      projectsRoot: "/p",
      scratchRoot: "/s",
      customProjects: true,
      customScratch: false,
      items: [
        { ...item, status: "planned" },
        { ...item, status: "moved" },
        { ...item, status: "skipped", reason: "busy" },
      ],
    });
    expect([summary.planned.length, summary.moved.length, summary.skipped.length]).toEqual([
      1, 1, 1,
    ]);
  });
});
