import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { describe, expect, it } from "vite-plus/test";

import {
  readTaskDockFolded,
  resolveTaskDock,
  TASK_DOCK_FOLDED_KEY,
  taskDockProgress,
  writeTaskDockFolded,
} from "./voidTaskDock";

type Status = "pending" | "running" | "completed";

function thread(
  steps: ReadonlyArray<readonly [string, Status]>,
  options: { planRun?: string; runs?: ReadonlyArray<readonly [string, number]> } = {},
): ThreadStructure {
  const runs = options.runs ?? [["run-1", 1]];
  return {
    runs: runs.map(([id, ordinal]) => ({ id, ordinal })),
    plans: [
      {
        id: "plan-1",
        kind: "todo_list",
        status: "active",
        runId: options.planRun ?? "run-1",
        steps: steps.map(([text, status], index) => ({ id: `s${index}`, text, status })),
      },
    ],
  } as unknown as ThreadStructure;
}

describe("resolveTaskDock", () => {
  it("shows no bar without a list, or with an empty one", () => {
    expect(resolveTaskDock(null)).toBeNull();
    expect(resolveTaskDock(thread([]))).toBeNull();
  });

  it("counts the steps and points at the running one", () => {
    const dock = resolveTaskDock(
      thread([
        ["Measure", "completed"],
        ["Build", "running"],
        ["Check", "pending"],
      ]),
    );
    expect(dock).toMatchObject({ done: 1, total: 3, finished: false });
    expect(dock?.current?.text).toBe("Build");
    expect(taskDockProgress(dock!)).toBeCloseTo(1 / 3);
  });

  it("falls back to the next pending step when none is running", () => {
    const dock = resolveTaskDock(
      thread([
        ["Measure", "completed"],
        ["Build", "pending"],
      ]),
    );
    expect(dock?.current?.text).toBe("Build");
  });

  it("keeps an unfinished list across runs, the agent may pick it up again", () => {
    const dock = resolveTaskDock(
      thread([["Build", "pending"]], {
        planRun: "run-1",
        runs: [
          ["run-1", 1],
          ["run-2", 2],
        ],
      }),
    );
    expect(dock?.finished).toBe(false);
  });

  it("keeps a finished list as a quiet line for the run that finished it", () => {
    const dock = resolveTaskDock(thread([["Build", "completed"]]));
    expect(dock).toMatchObject({ finished: true, current: null, done: 1, total: 1 });
    expect(taskDockProgress(dock!)).toBe(1);
  });

  it("drops a finished list once a newer run has started", () => {
    expect(
      resolveTaskDock(
        thread([["Build", "completed"]], {
          runs: [
            ["run-1", 1],
            ["run-2", 2],
          ],
        }),
      ),
    ).toBeNull();
  });

  it("changes its signature with every update, so a hidden bar returns", () => {
    const before = resolveTaskDock(thread([["Build", "completed"]]));
    const after = resolveTaskDock(
      thread([
        ["Build", "completed"],
        ["Ship", "pending"],
      ]),
    );
    expect(before?.signature).not.toBe(after?.signature);
    expect(before?.signature).toBe(resolveTaskDock(thread([["Build", "completed"]]))?.signature);
  });
});

describe("folded choice", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
      data,
    };
  };

  it("is open until the user folds it, then stays folded", () => {
    const storage = memory();
    expect(readTaskDockFolded(storage)).toBe(false);
    writeTaskDockFolded(true, storage);
    expect(storage.data.get(TASK_DOCK_FOLDED_KEY)).toBe("1");
    expect(readTaskDockFolded(storage)).toBe(true);
    writeTaskDockFolded(false, storage);
    expect(readTaskDockFolded(storage)).toBe(false);
    expect(storage.data.size).toBe(0);
  });

  it("survives storage that is missing or throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readTaskDockFolded(null)).toBe(false);
    expect(readTaskDockFolded(broken)).toBe(false);
    expect(() => writeTaskDockFolded(true, broken)).not.toThrow();
    expect(() => writeTaskDockFolded(true, null)).not.toThrow();
  });
});
