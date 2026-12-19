import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import { isVoidTaskListWork, VOID_TASK_LIST_TOOLS, withoutVoidTaskRows } from "./voidTaskRows";

function work(id: string, fields: Record<string, unknown>): TimelineEntry {
  return {
    id,
    kind: "work",
    createdAt: "2026-12-19T10:00:00.000Z",
    entry: { id, createdAt: "2026-12-19T10:00:00.000Z", label: id, tone: "tool", ...fields },
  } as unknown as TimelineEntry;
}

const tool = (id: string, toolName: string | null) =>
  work(id, {
    itemType: "dynamic_tool",
    projectedItem: { item: { type: "dynamic_tool", toolName } },
  });

/** The work log entry of a work row; anything else is a mistake in the test. */
function listWork(entry: TimelineEntry): boolean {
  if (entry.kind !== "work") throw new Error(`${entry.id} is no work row`);
  return isVoidTaskListWork(entry.entry);
}

const message = (id: string): TimelineEntry =>
  ({
    id,
    kind: "message",
    createdAt: "2026-12-19T10:00:00.000Z",
    message: { id },
  }) as unknown as TimelineEntry;

describe("isVoidTaskListWork", () => {
  it("knows the grey list rows of every provider", () => {
    expect(listWork(work("t", { itemType: "todo_list" }))).toBe(true);
  });

  it("knows Claude's calls that only fill the list", () => {
    for (const name of ["TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "TodoWrite"]) {
      expect(VOID_TASK_LIST_TOOLS.has(name)).toBe(true);
      expect(listWork(tool(name, name))).toBe(true);
    }
  });

  it("keeps every other tool, also ones whose name only looks alike", () => {
    for (const name of [
      "Bash",
      "Agent",
      "mcp__t3-code__task_status",
      "TaskStop",
      "TaskOutput",
      "taskcreate",
    ]) {
      expect(listWork(tool(name, name))).toBe(false);
    }
    expect(listWork(tool("x", null))).toBe(false);
    const command = work("c", {
      itemType: "command_execution",
      projectedItem: { item: { type: "command_execution" } },
    });
    expect(listWork(command)).toBe(false);
  });
});

describe("withoutVoidTaskRows", () => {
  it("leaves the list rows out and keeps the order of everything else", () => {
    const entries = [
      message("m1"),
      tool("read", "Read"),
      tool("create", "TaskCreate"),
      work("list", { itemType: "todo_list" }),
      tool("bash", "Bash"),
      tool("update", "TaskUpdate"),
      message("m2"),
    ];
    expect(withoutVoidTaskRows(entries).map((entry) => entry.id)).toEqual([
      "m1",
      "read",
      "bash",
      "m2",
    ]);
  });

  it("returns the same array when nothing is left out, so memoized rows stay as they are", () => {
    const entries = [message("m1"), tool("bash", "Bash")];
    expect(withoutVoidTaskRows(entries)).toBe(entries);
  });
});
