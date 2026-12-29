import { describe, expect, it } from "vite-plus/test";

import fixtures from "./fixtures/skills.json";
import type { SkillsOperation, SkillsView } from "./skills.logic";
import {
  asksByItself,
  choicesOf,
  proposalOf,
  rowTick,
  setupStep,
  suggestedKeys,
  type SetupAnswer,
  type SetupItem,
} from "./skillsSetup.logic";

const view = fixtures["GET /v1/skills"] as unknown as SkillsView;
const setup = fixtures["GET /v1/skills/setup"] as unknown as SetupAnswer;
const nothing: ReadonlySet<string> = new Set();
const proposal = proposalOf(setup, view, nothing);
const names = (kind: string, from = proposal) =>
  [...from.adopt, ...from.off]
    .filter((row) => row.kind === kind)
    .map((row) => row.entries.map(({ name }) => name));
const only = (...items: Partial<SetupItem>[]) =>
  proposalOf(
    {
      groups: [
        {
          source: "claude-own",
          items: items.map((item) => ({
            id: `${item.source}:${item.name}`,
            name: "a",
            source: "claude-own",
            on: true,
            uses: 0,
            suggestion: "adopt",
            reason: "own",
            conflict: null,
            keep: null,
            ...item,
          })),
        },
      ],
    },
    view,
    nothing,
  );

describe("the proposal", () => {
  it("puts every skill and plugin in exactly one place", () => {
    expect(proposal.adopt.map(({ kind }) => kind)).toEqual(["own", "conflict", "cloud"]);
    expect(proposal.off.map(({ kind }) => kind)).toEqual(["plugins", "cloud-off", "hide"]);
    expect(names("conflict")).toEqual([["bird-calls"]]);
    expect(names("cloud")).toEqual([["club-newsletter"]]);
    expect(names("plugins")).toEqual([["bookshop"]]);
    expect(names("hide")).toEqual([["chrome-browser"]]);
    const placed =
      [...proposal.adopt, ...proposal.off].flatMap((row) => row.entries.flatMap(({ ids }) => ids))
        .length +
      proposal.kept.skills.length +
      proposal.kept.plugins.length;
    expect(placed).toBe(setup.groups.flatMap(({ items }) => items).length);
  });

  it("offers a replaced skill without a tick", () => {
    expect(names("own")[0]).toContain("find-skills");
    const ticked = suggestedKeys(proposal);
    expect(ticked.has("claude-own:find-skills")).toBe(false);
    expect(ticked.has("claude-own:route-notes")).toBe(true);
    expect(rowTick(proposal.adopt[0]!.entries, ticked)).toMatchObject({ all: false, some: true });
  });

  it("makes one entry of the same skill in two places, and says no word about it", () => {
    const copy = { name: "a", conflict: "same", keep: "codex:a" } as const;
    const same = only({ ...copy, source: "codex" }, { ...copy, source: "opencode" });
    expect(same.adopt).toHaveLength(1);
    expect(same.adopt[0]!.entries).toHaveLength(1);
    expect(choicesOf(same, suggestedKeys(same), new Map())).toEqual([
      { id: "codex:a", action: "adopt" },
      { id: "opencode:a", action: "adopt" },
    ]);
  });

  it("lets the library's version win a conflict too", () => {
    const copy = { name: "a", conflict: "different", keep: "codex:a" } as const;
    const { adopt } = only(
      { ...copy, source: "codex" },
      { ...copy, source: "library", suggestion: "keep", reason: "in-library" },
    );
    expect(adopt[0]).toMatchObject({ kind: "conflict", newest: "codex" });
    expect(adopt[0]!.kind === "conflict" && adopt[0]!.others.map(({ id }) => id)).toEqual([
      "library:a",
    ]);
    expect(adopt[0]!.entries[0]!.ids).toEqual(["codex:a"]);
  });

  it("does not ask to choose when the other version cannot be chosen", () => {
    const copy = { name: "a", conflict: "different", keep: "opencode:a" } as const;
    const { adopt } = only(
      { ...copy, source: "codex" },
      { ...copy, source: "opencode", suggestion: "keep", reason: "linked" },
    );
    expect(adopt.map(({ kind }) => kind)).toEqual(["own"]);
  });

  it("leaves out what is hidden or off already", () => {
    expect(
      names("hide", proposalOf(setup, view, new Set(["claude-cloud:chrome-browser"]))),
    ).toEqual([]);
    const off = only({ name: "b", source: "claude-cloud", suggestion: "hide", on: false });
    expect(off.off).toEqual([]);
    expect(off.kept.skills).toEqual(["b"]);
  });
});

describe("the choices", () => {
  it("name every copy, and a version only when one was chosen", () => {
    const ticked = suggestedKeys(proposal);
    const plain = choicesOf(proposal, ticked, new Map());
    expect(plain.filter(({ id }) => id.endsWith("bird-calls"))).toEqual([
      { id: "claude-own:bird-calls", action: "adopt" },
      { id: "antigravity:bird-calls", action: "adopt" },
    ]);
    const chosen = choicesOf(
      proposal,
      ticked,
      new Map([["claude-own:bird-calls", "antigravity:bird-calls"]]),
    );
    expect(chosen.filter(({ keep }) => keep === "antigravity:bird-calls")).toHaveLength(2);
    expect(plain).toContainEqual({ id: "bookshop@synced", action: "off" });
    expect(plain).toContainEqual({ id: "claude-cloud:chrome-browser", action: "hide" });
  });

  it("are empty when nothing is ticked", () => {
    expect(choicesOf(proposal, nothing, new Map())).toEqual([]);
  });
});

describe("what the dialog shows", () => {
  const done = fixtures[
    "GET /v1/skills (the uses could not be counted, after a take-over of which one failed)"
  ].operation as SkillsOperation;
  const running = { ...done, phase: "running" } as SkillsOperation;

  it("follows a take-over to its result, and shows that once", () => {
    expect(setupStep(null, null, null).step).toBe("choose");
    expect(setupStep(running, null, null).step).toBe("running");
    expect(setupStep(done, done.startedAt, null).step).toBe("finished");
    expect(setupStep(done, null, done.startedAt).step).toBe("choose");
  });

  it("notices when the service was restarted in the middle", () => {
    expect(setupStep(null, running.startedAt, null).step).toBe("interrupted");
    expect(setupStep({ ...running, startedAt: 1 }, running.startedAt, null).step).toBe("running");
  });

  it("asks by itself until it is answered, and never about nothing", () => {
    const at = (state: SkillsView["setup"]["state"]) => ({
      ...view,
      setup: { state, backupAt: null },
    });
    expect(asksByItself(at("open"))).toBe(true);
    expect(asksByItself(at("later"))).toBe(true);
    for (const state of ["done", "declined", "running"] as const)
      expect(asksByItself(at(state))).toBe(false);
    const managed = view.plugins.filter((plugin) => plugin.managed);
    expect(asksByItself({ ...at("open"), skills: [], plugins: managed })).toBe(false);
    const inLibrary = view.skills.filter(({ source }) => source === "library");
    expect(inLibrary.length).toBeGreaterThan(0);
    expect(asksByItself({ ...at("open"), skills: inLibrary, plugins: managed })).toBe(false);
    expect(asksByItself({ ...at("open"), skills: view.skills, plugins: managed })).toBe(true);
  });
});
