import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  FIRST_STEPS,
  FirstStepsState,
  firstStepsVisible,
  nextFirstStep,
  NO_FIRST_STEPS,
  reopenFirstSteps,
  startFirstSteps,
  stepsSeen,
  tickFirstSteps,
} from "./voidFirstSteps";

const NOW = new Date("2026-12-28T10:00:00.000Z");
const started = startFirstSteps(NO_FIRST_STEPS, NOW);

describe("who sees the list", () => {
  it("nobody who was here before, whatever they have done already", () => {
    expect(firstStepsVisible(NO_FIRST_STEPS, "a")).toBe(false);
    // Nothing is remembered either, so a later version cannot show it by accident.
    expect(tickFirstSteps(NO_FIRST_STEPS, FIRST_STEPS, "a")).toBe(NO_FIRST_STEPS);
  });

  it("everyone after a first start, until they hide it", () => {
    expect(firstStepsVisible(started, "a")).toBe(true);
    expect(firstStepsVisible({ ...started, hidden: true }, "b")).toBe(false);
  });

  it("starting it again keeps what is there", () => {
    const hidden = { ...started, hidden: true };
    expect(startFirstSteps(hidden, new Date("2027-01-05T10:00:00.000Z"))).toBe(hidden);
  });

  it("a finished list shows until the app starts again", () => {
    const finished = tickFirstSteps(started, FIRST_STEPS, "a");
    expect(firstStepsVisible(finished, "a")).toBe(true);
    expect(firstStepsVisible(finished, "b")).toBe(false);
  });

  it("whoever opens it in the settings, also when it is finished", () => {
    const opened = reopenFirstSteps(NO_FIRST_STEPS, "a");
    expect(firstStepsVisible(opened, "b")).toBe(true);
    expect(opened.done).toEqual([]);
    const finished = { ...tickFirstSteps(started, FIRST_STEPS, "a"), hidden: true, folded: true };
    const again = reopenFirstSteps(finished, "b");
    expect(firstStepsVisible(again, "b")).toBe(true);
    expect(firstStepsVisible(again, "c")).toBe(false);
    expect(again.folded).toBe(false);
    expect(again.done).toEqual(FIRST_STEPS);
  });
});

describe("ticks", () => {
  it("stay, in the order of the list, and count once", () => {
    const two = tickFirstSteps(started, ["tour", "agent"], "a");
    expect(two.done).toEqual(["agent", "tour"]);
    expect(tickFirstSteps(two, ["tour"], "a")).toBe(two);
    expect(nextFirstStep(two)).toBe("project");
    expect(nextFirstStep(tickFirstSteps(two, FIRST_STEPS, "a"))).toBeNull();
  });

  const seen = (lastMessageAt: string | null, since: string | null = started.since) =>
    stepsSeen({
      since,
      readyAgents: 0,
      projectCount: 0,
      lastMessageAt: lastMessageAt === null ? null : Date.parse(lastMessageAt),
    });

  it("an imported thread is no first task, a message after the start is", () => {
    expect(seen(null)).toEqual([]);
    expect(seen("2026-11-02T08:00:00.000Z")).toEqual([]);
    expect(seen("2026-12-28T10:00:01.000Z")).toEqual(["task"]);
  });

  it("for someone who opens the list later, an old message counts", () => {
    const { since } = reopenFirstSteps(NO_FIRST_STEPS, "a");
    expect(seen("2026-11-02T08:00:00.000Z", since)).toEqual(["task"]);
  });

  it("an agent and a project the app can see", () => {
    expect(stepsSeen({ since: null, readyAgents: 1, projectCount: 2, lastMessageAt: 1 })).toEqual([
      "agent",
      "project",
    ]);
  });
});

it("is stored and read the same", () => {
  const state = tickFirstSteps(started, ["tour"], "a");
  const codec = Schema.fromJsonString(FirstStepsState);
  expect(Schema.decodeSync(codec)(Schema.encodeSync(codec)(state))).toEqual(state);
});
