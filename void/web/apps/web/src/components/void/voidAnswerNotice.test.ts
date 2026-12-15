import { describe, expect, it } from "vite-plus/test";

import { answeredWhileBackgroundWorks } from "./voidAnswerNotice";

const workflow = { taskId: "wsosmw219", kind: "subagent" as const };
const devServer = { taskId: "b1", kind: "command" as const };

describe("answeredWhileBackgroundWorks", () => {
  it("announces the user's run while a workflow keeps the thread busy", () => {
    expect(
      answeredWhileBackgroundWorks(
        { latestRunBackgroundWake: false, pendingBackgroundTasks: [workflow] },
        "idle",
      ),
    ).toBe(true);
    expect(answeredWhileBackgroundWorks({ pendingBackgroundTasks: [workflow] }, "idle")).toBe(true);
  });

  it("leaves wake runs to T3, which announces them once the work is done", () => {
    expect(
      answeredWhileBackgroundWorks(
        { latestRunBackgroundWake: true, pendingBackgroundTasks: [workflow] },
        "idle",
      ),
    ).toBe(false);
  });

  it("ignores work that does not hold the thread and runs that are still going", () => {
    expect(
      answeredWhileBackgroundWorks(
        { latestRunBackgroundWake: false, pendingBackgroundTasks: [devServer] },
        "idle",
      ),
    ).toBe(false);
    expect(
      answeredWhileBackgroundWorks(
        { latestRunBackgroundWake: false, pendingBackgroundTasks: [] },
        "idle",
      ),
    ).toBe(false);
    expect(
      answeredWhileBackgroundWorks(
        { latestRunBackgroundWake: false, pendingBackgroundTasks: [workflow] },
        "running",
      ),
    ).toBe(false);
    expect(
      answeredWhileBackgroundWorks(
        { latestRunBackgroundWake: false, pendingBackgroundTasks: [workflow] },
        null,
      ),
    ).toBe(false);
  });

  it("follows a command the agent marked as awaited", () => {
    expect(
      answeredWhileBackgroundWorks(
        {
          latestRunBackgroundWake: false,
          pendingBackgroundTasks: [{ ...devServer, awaited: true }],
        },
        "idle",
      ),
    ).toBe(true);
  });
});
