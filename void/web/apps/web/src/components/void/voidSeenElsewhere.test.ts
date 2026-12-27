import { describe, expect, it, vi } from "vite-plus/test";

import {
  createThreadNotificationGate,
  type ThreadNotificationObservation,
} from "../ThreadNotificationCoordinator.logic";
import { seenElsewhere } from "./voidSeenElsewhere";

type Shell = Parameters<typeof seenElsewhere>[0];
const ENDED = "2026-12-27T10:00:00.000Z";
const LATER = "2026-12-27T10:05:00.000Z";
const shell = (
  runId: string,
  completedAt: string | null,
  lastVisitedAt: string | null,
  more: Partial<Shell> = {},
) =>
  ({
    latestRun: { runId, completedAt },
    lastVisitedAt,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    ...more,
  }) as unknown as Shell;

describe("seenElsewhere", () => {
  it("knows a turn that came finished and seen", () => {
    expect(seenElsewhere(shell("run-3", ENDED, ENDED), shell("run-2", ENDED, ENDED))).toBe(true);
    expect(seenElsewhere(shell("run-3", ENDED, LATER))).toBe(true);
  });

  it("leaves a turn of this PC alone, also when a phone has read it at once", () => {
    expect(seenElsewhere(shell("run-3", ENDED, null))).toBe(false);
    expect(seenElsewhere(shell("run-3", LATER, ENDED), shell("run-2", ENDED, ENDED))).toBe(false);
    expect(seenElsewhere(shell("run-3", ENDED, LATER), shell("run-3", null, null))).toBe(false);
    expect(seenElsewhere(shell("run-3", null, LATER))).toBe(false);
  });

  it("never keeps a question quiet", () => {
    for (const asks of [
      { hasPendingApprovals: true },
      { hasPendingUserInput: true },
      { pendingSubagentRequest: "approval" as const },
    ]) {
      expect(seenElsewhere(shell("run-3", ENDED, LATER, asks))).toBe(false);
    }
  });
});

describe("the notification gate with a turn from another PC", () => {
  const rest: ThreadNotificationObservation = {
    attention: null,
    requestId: null,
    settled: true,
    completedAt: 1,
    backgroundWake: false,
  };
  const options = { archived: false, quiet: false, snoozed: false };
  const start = () => {
    const notify = vi.fn();
    const gate = createThreadNotificationGate<string>(notify);
    gate.observe("thread", undefined, rest, options);
    return { notify, gate };
  };

  it("says nothing of its end, and nothing when it is marked as unread later", () => {
    const { notify, gate } = start();
    const next = { ...rest, completedAt: 5 };
    gate.observe("thread", rest, next, { ...options, seen: true });
    gate.observe("thread", next, next, options);
    expect(notify).not.toHaveBeenCalled();
    gate.observe("thread", next, { ...rest, completedAt: 9 }, options);
    expect(notify.mock.calls).toEqual([["thread", "completion"]]);
  });

  it("says nothing of a limit or an error it ended with", () => {
    const { notify, gate } = start();
    const limited = { ...rest, settled: false, completedAt: null, attention: "run-3:limited" };
    gate.observe("thread", rest, limited, { ...options, seen: true });
    gate.observe("thread", limited, limited, options);
    expect(notify).not.toHaveBeenCalled();
    gate.observe("thread", limited, { ...limited, attention: "run-4:failed" }, options);
    expect(notify.mock.calls).toEqual([["thread", "input"]]);
  });
});
