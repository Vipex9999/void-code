import { describe, expect, it } from "vite-plus/test";

import {
  FRESH,
  IN_CLOUD,
  project,
  PROJECTS,
  reportOf,
  RUNNING,
  TO_SAVE,
} from "./cloudSyncTestFixtures";
import {
  bytesText,
  cloudStatus,
  dayText,
  fetchable,
  fetchGroups,
  fetchRequest,
  gitHost,
  isNewPassword,
  isProposed,
  mayStartAnew,
  needsFastPoll,
  newPasswordProblem,
  onlyInCloud,
  placeOf,
  placesToTell,
  progressOf,
  proposedPlace,
  saveSummary,
  selectionWith,
  shortPath,
  sortedProjects,
  sourcesOf,
  stepsFor,
  type CloudPlace,
  type CloudSyncState,
} from "./cloudSync.logic";

const state = (parts: Partial<CloudSyncState> = {}): CloudSyncState => ({
  ...FRESH,
  connected: true,
  ...parts,
});
const failed = (code: string) => reportOf({ end: "failed", error: { code, text: code } });

describe("cloudStatus", () => {
  const kind = (value: CloudSyncState | null, unreachable = false) =>
    cloudStatus(value, unreachable).kind;

  it("says how the service itself is first", () => {
    expect(kind(state(), true)).toBe("unreachable");
    expect(kind(null)).toBe("starting");
    expect(kind(state({ state: "waiting" }))).toBe("starting");
    expect(kind(state({ state: "error", error: { code: "other", text: "x" } }))).toBe("broken");
  });

  it("then what runs, what waits, and how the last one ended", () => {
    expect(kind(state({ connected: false }))).toBe("not_connected");
    expect(kind(state())).toBe("never");
    expect(kind(state({ running: RUNNING, unfinished: null, report: reportOf() }))).toBe("running");
    expect(cloudStatus(state({ running: { ...RUNNING, paused: true } }), false).shape).toBe(
      "pause",
    );
    const open = { kind: "save", paused: false, failed: null } as const;
    expect(kind(state({ unfinished: { ...open, paused: true } }))).toBe("paused");
    expect(kind(state({ unfinished: open, report: reportOf() }))).toBe("interrupted");
    expect(kind(state({ report: reportOf({ end: "cancelled" }) }))).toBe("cancelled");
    expect(cloudStatus(state({ report: reportOf() }), false)).toMatchObject({
      kind: "done",
      shape: "dot",
    });
    // No green dot while something is still to follow.
    expect(cloudStatus(state({ report: reportOf({ waits: true }) }), false)).toMatchObject({
      kind: "done",
      shape: "ring",
    });
    // Nor while the other PC may sync with another folder.
    expect(
      cloudStatus(state({ report: reportOf(), twins: ["Void Code (1)"] }), false),
    ).toMatchObject({ kind: "done", shape: "triangle", split: true });
  });

  it("a failed one names its error and whether it goes on where it stopped", () => {
    expect(cloudStatus(state({ report: failed("full") }), false)).toMatchObject({
      kind: "failed",
      run: "sync",
      open: false,
    });
    expect(
      cloudStatus(
        state({
          report: failed("offline"),
          unfinished: { kind: "save", paused: false, failed: "offline" },
        }),
        false,
      ),
    ).toMatchObject({ kind: "failed", run: "save", open: true, error: { code: "offline" } });
  });

  it("the look into a cloud belongs to the setup, not to the page", () => {
    expect(kind(state({ connected: false, running: { ...RUNNING, kind: "look" } }))).toBe(
      "not_connected",
    );
    expect(kind(state({ connected: false, running: { ...RUNNING, kind: "connect" } }))).toBe(
      "running",
    );
  });

  it("asks often only while something moves", () => {
    expect(needsFastPoll(state(), false)).toBe(false);
    expect(needsFastPoll(state(), true)).toBe(true);
    expect(needsFastPoll(null, false)).toBe(true);
    expect(needsFastPoll(state({ running: RUNNING }), false)).toBe(true);
    expect(needsFastPoll(state({ login: { state: "waiting", error: null } }), false)).toBe(true);
    expect(needsFastPoll(state({ login: { state: "granted", error: null } }), false)).toBe(false);
  });
});

describe("the step that helps", () => {
  it("fits the error", () => {
    expect(stepsFor("no_space_for_backup")).toEqual(["retry", "without_backup"]);
    for (const code of ["wrong_password", "denied", "other_vault", "decrypt_failed"])
      expect(stepsFor(code)).toEqual(["connect"]);
    for (const code of ["offline", "busy", "full", "disk_full", "truncated", "constructor"])
      expect(stepsFor(code)).toEqual(["retry"]);
    expect(stepsFor("too_new")).toEqual(["update"]);
    expect(stepsFor("blocked")).toEqual([]);
  });

  it("offers a new start only where the key in the cloud stays closed", () => {
    expect(mayStartAnew("wrong_password")).toBe(true);
    expect(mayStartAnew("vault_missing")).toBe(true);
    expect(mayStartAnew("offline")).toBe(false);
  });
});

describe("a new password", () => {
  it("is long enough and typed twice, and nobody is told off while typing", () => {
    expect(newPasswordProblem("", "")).toBeNull();
    expect(newPasswordProblem("short", "")).toBe("short");
    expect(newPasswordProblem("four words in a row", "four wor")).toBeNull();
    expect(newPasswordProblem("four words in a row", "for wor")).toBe("different");
    expect(newPasswordProblem("four words in a row", "four words in a rows")).toBe("different");
    expect(isNewPassword("four words in a row", "four words in a row")).toBe(true);
    expect(isNewPassword("four words in a row", "four words in a ro")).toBe(false);
    expect(isNewPassword("too short", "too short")).toBe(false);
  });
});

describe("where a project goes on", () => {
  const [website, docs, garden] = PROJECTS.projects;

  it("is only what was confirmed, or the same project", () => {
    expect(placeOf(project("a", "A"))).toEqual({
      kind: "folder",
      folder: "D:\\Projects\\A",
      known: true,
    });
    expect(placeOf(website!)).toEqual({ kind: "ask" });
    expect(placeOf({ ...website!, chosen: { folder: null } })).toEqual({ kind: "none" });
    expect(
      placeOf({
        ...website!,
        chosen: { folder: "E:\\x" },
        suggestions: [{ kind: "mapped", folder: "E:\\x", projectId: null }],
      }),
    ).toEqual({ kind: "folder", folder: "E:\\x", known: true });
    // The folder is gone, but nobody has to choose while the project itself is there.
    expect(placeOf({ ...website!, chosen: { folder: "E:\\x" } })).toEqual({
      kind: "gone",
      folder: "E:\\x",
    });
    expect(placeOf(project("a", "A", { suggestions: [{ kind: "choose" }] }))).toEqual({
      kind: "here",
    });
  });

  it("is proposed when threads are fetched, the likeliest first", () => {
    expect(proposedPlace(website!)).toMatchObject({
      kind: "folder",
      folder: "D:\\Projects\\Website",
    });
    expect(proposedPlace(docs!)).toMatchObject({ kind: "clone", folder: "D:\\Projects\\Docs" });
    expect(proposedPlace(docs!, false)).toEqual({ kind: "ask" });
    expect(proposedPlace(garden!)).toEqual({ kind: "ask" });
  });

  it("puts the ones without a folder first, unless they stay out", () => {
    const list = [project("b", "Beta"), project("a", "alpha"), garden!];
    expect(sortedProjects(list, "en").map(({ title }) => title)).toEqual([
      "Garden plan",
      "alpha",
      "Beta",
    ]);
    expect(
      sortedProjects([...list.slice(0, 2), { ...garden!, selected: false }], "en").map(
        ({ title }) => title,
      ),
    ).toEqual(["alpha", "Beta", "Garden plan"]);
  });

  it("switches one project and keeps the others as they are", () => {
    expect(selectionWith(PROJECTS, "docs", false)).toEqual({
      projects: ["website", "garden", null],
    });
    expect(selectionWith(PROJECTS, null, false)).toEqual({
      projects: ["website", "docs", "garden"],
    });
    expect(selectionWith(PROJECTS, "docs", true)).toEqual({
      projects: ["website", "garden", null, "docs"],
    });
  });

  it("names the place it comes from", () => {
    expect(gitHost("https://github.com/ada/docs")).toBe("GitHub");
    expect(gitHost("git@gitlab.com:ada/docs.git")).toBe("GitLab");
    expect(gitHost("ssh://git@git.example.com:22/docs")).toBe("git.example.com");
  });
});

describe("fetching", () => {
  const groups = fetchGroups(IN_CLOUD, PROJECTS, "en");
  const proposed = new Set(IN_CLOUD.filter(isProposed).map(({ id }) => id));
  const places = new Map<string, CloudPlace>(
    PROJECTS.projects.map((one) => [one.id, proposedPlace(one)]),
  );

  it("lists what is new by project, those without one last", () => {
    expect(groups.map(({ title, threads, same }) => [title, threads.length, same])).toEqual([
      ["Docs", 1, 0],
      ["Garden plan", 1, 0],
      ["Website", 12, 1],
      ["", 2, 0],
    ]);
    expect(groups[2]!.threads.slice(0, 3).map(({ id }) => id)).toEqual([
      "thread:1",
      "thread:2",
      "thread:3",
    ]);
  });

  it("proposes everything but what is here or was deleted here", () => {
    expect(proposed.has("thread:20")).toBe(false);
    expect(proposed.has("thread:7")).toBe(false);
    expect(proposed.size).toBe(IN_CLOUD.length - 2);
  });

  it("knows what a new start would throw away, also what was deleted here", () => {
    const gone = onlyInCloud(IN_CLOUD).map(({ id }) => id);
    expect(gone).toHaveLength(IN_CLOUD.length - 1);
    expect(gone).toContain("thread:7");
    expect(gone).not.toContain("thread:20");
  });

  it("leaves out what has no folder yet", () => {
    const chosen = fetchable(groups, proposed, places);
    expect(chosen.some(({ id }) => id === "thread:5")).toBe(false);
    expect(chosen).toHaveLength(proposed.size - 1);
    // So it is no longer everything, and the run gets a list.
    expect(fetchRequest(groups, chosen).threads).toHaveLength(chosen.length);
    const all = fetchable(groups, proposed, new Map([...places, ["garden", { kind: "none" }]]));
    expect(fetchRequest(groups, all)).toEqual({ kind: "fetch" });
    expect(fetchRequest(groups, [...all, IN_CLOUD.at(-1)!]).threads).toContain("thread:7");
  });

  it("tells the service only the places it does not know", () => {
    const told = (more: readonly (readonly [string, CloudPlace])[]) =>
      placesToTell(groups, new Map([...places, ...more])).map(({ project: { id }, place }) => [
        id,
        place.kind,
      ]);
    expect(told([])).toEqual([
      ["docs", "clone"],
      ["website", "folder"],
    ]);
    expect(told([["garden", { kind: "none" }]])).toContainEqual(["garden", "none"]);
    const settled = fetchGroups(
      IN_CLOUD,
      { ...PROJECTS, projects: [project("website", "Website")] },
      "en",
    );
    expect(
      placesToTell(settled, new Map([["website", placeOf(project("website", "Website"))]])),
    ).toEqual([]);
  });

  it("knows the computers, the one with most threads first", () => {
    const [first] = IN_CLOUD;
    expect(sourcesOf([{ ...first!, from: "Laptop" }, ...IN_CLOUD])).toEqual([
      "Office PC",
      "Laptop",
    ]);
  });
});

describe("figures", () => {
  it("sums up what a save takes along", () => {
    expect(saveSummary(TO_SAVE)).toEqual({ count: 146, bytes: 146 * 8 * 1024 * 1024, waiting: 1 });
  });

  it("writes sizes the way Windows does", () => {
    expect(bytesText(0, "de")).toBe("0 KB");
    expect(bytesText(12, "de")).toBe("1 KB");
    expect(bytesText(640 * 1024 * 1024, "de")).toBe("640 MB");
    expect(bytesText(1.24 * 1024 ** 3, "de")).toBe("1,2 GB");
    expect(bytesText(1023 * 1024 * 1024, "en")).toBe("1 GB");
  });

  it("writes days the way one says them", () => {
    const now = new Date(2026, 11, 20, 9, 30).getTime();
    const at = (day: number, month = 11, year = 2026) =>
      new Date(year, month, day, 22, 41).getTime();
    expect(dayText(new Date(2026, 11, 20, 0, 5).getTime(), now, "de")).toBe("heute");
    expect(dayText(at(19), now, "de")).toBe("gestern");
    expect(dayText(at(16), now, "de")).toBe("Mittwoch");
    expect(dayText(at(3, 9), now, "de")).toBe("3. Oktober");
    expect(dayText(at(3, 9, 2025), now, "de")).toBe("3. Oktober 2025");
    // A clock that is ahead.
    expect(dayText(at(21), now, "en")).toBe("today");
  });

  it("knows how far a run is, once it knows how much there is", () => {
    expect(progressOf({ done: 0, total: 0 })).toBeNull();
    expect(progressOf({ done: 1, total: 4 })).toBe(0.25);
  });

  it("shortens a path at the front", () => {
    expect(shortPath("D:\\Projects\\Website")).toBe("D:\\Projects\\Website");
    expect(shortPath("C:\\Users\\ada\\Documents\\Work\\Clients\\Website")).toBe(
      "…\\Clients\\Website",
    );
    expect(shortPath("/home/ada/Documents/work/clients/website")).toBe("…/clients/website");
  });
});
