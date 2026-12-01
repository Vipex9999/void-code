// Copied into T3 Code's web app by apply-source.mjs.
import {
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import {
  deriveTimelineEntriesFromVisibleTurnItems,
  deriveTimelineEntriesFromVisibleTurnItemsWithState,
} from "./session-logic";

const now = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
const threadId = ThreadId.make("thread-void");

function notice(id: string, server?: string): OrchestrationV2ProjectedTurnItem {
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: TurnItemId.make(id),
    item: {
      id: TurnItemId.make(id),
      threadId,
      runId: RunId.make("run-void"),
      nodeId: null,
      providerThreadId: ProviderThreadId.make("provider-thread-void"),
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: "Notice",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "system_notice",
      message: `The ${server} MCP server needs a sign-in before Claude can use it.`,
      ...(server === undefined ? {} : { mcpSignIn: { server } }),
    },
  };
}

const base = { optimisticMessages: [], anchoredMessages: [], visibleTurnItems: [] };

it("hides sign-in notices of plugin servers and keeps every other notice", () => {
  const entries = deriveTimelineEntriesFromVisibleTurnItems({
    ...base,
    visibleTurnItems: [
      notice("plugin-slack", "plugin:productivity:slack"),
      notice("own-server", "linear"),
      notice("plain-notice"),
      notice("plugin-figma", "plugin:design:figma"),
    ],
  });
  expect(entries.map((entry) => entry.id)).toEqual(["own-server", "plain-notice"]);
});

it("keeps them hidden when a live thread appends or updates items", () => {
  const first = { ...base, visibleTurnItems: [notice("own-server", "linear")] };
  const before = deriveTimelineEntriesFromVisibleTurnItemsWithState(first);
  const second = {
    ...first,
    visibleTurnItems: [...first.visibleTurnItems, notice("plugin-slack", "plugin:legal:slack")],
  };
  const appended = deriveTimelineEntriesFromVisibleTurnItemsWithState(second, before);
  expect(appended.entries.map((entry) => entry.id)).toEqual(["own-server"]);
  const third = {
    ...second,
    visibleTurnItems: [
      first.visibleTurnItems[0]!,
      notice("plugin-slack", "plugin:legal:slack"),
      notice("plain-notice"),
    ],
  };
  const updated = deriveTimelineEntriesFromVisibleTurnItemsWithState(third, appended);
  expect(updated.entries.map((entry) => entry.id)).toEqual(["own-server", "plain-notice"]);
});
