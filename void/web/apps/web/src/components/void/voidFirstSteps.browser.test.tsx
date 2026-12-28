// "First steps" in the whole app with an invented environment: who sees the list, what a click does, the tour and
// "Pick features", in both languages, in a narrow window and with the keyboard.
import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts";
import type { ExtensionView } from "~/components/settings/void/extensions.logic";
import { getClientSettings } from "~/hooks/useSettings";
import { startI18n } from "~/i18n/runtime";
import {
  answerRpc,
  CODEX_PROVIDER,
  type FakeDriver,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { fakeExtensionHost, openSettings } from "../../../test/voidSettingsApp";
import { FIRST_STEPS_KEY, type FirstStep, type FirstStepsState } from "./voidFirstSteps";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- as in voidSettingsDesktop.browser.test.tsx: the desktop app
vi.mock("~/env", async (original) => ({
  ...(await original<typeof import("~/env")>()),
  isElectron: true,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- see above
vi.mock("~/environments/primary/auth", { spy: true });
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- see above
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

/** The first page of a run fetches its code first, which takes longer on a busy computer. */
const STARTING = { timeout: 10_000 };

const list = () => document.querySelector<HTMLElement>("[data-void-first-steps]");
const count = () => list()?.dataset.voidFirstSteps;
const step = (name: FirstStep) =>
  document.querySelector<HTMLElement>(`[data-void-first-step="${name}"]`)!;
const field = () => document.querySelector<HTMLElement>('[data-testid="composer-editor"]');
const card = () => document.querySelector<HTMLElement>("[data-void-tour-card]");
const stored = () =>
  JSON.parse(localStorage.getItem(FIRST_STEPS_KEY) ?? "null") as FirstStepsState | null;

/** As after someone's first start; the invented environment has an agent and a project, which tick themselves. */
function startList(state: Partial<FirstStepsState> = {}) {
  localStorage.setItem(
    FIRST_STEPS_KEY,
    JSON.stringify({
      since: "2026-12-28T10:00:00.000Z",
      hidden: false,
      folded: false,
      done: [],
      finishedIn: null,
      ...state,
    } satisfies FirstStepsState),
  );
}

const feature = (id: string, name: string): ExtensionView => ({
  id,
  name,
  description: { en: `What ${name} does.`, de: `Was ${name} kann.` },
  author: null,
  license: null,
  homepage: null,
  version: null,
  enabled: false,
  ready: false,
  loadError: null,
  operation: null,
  checkedAt: null,
  checks: [],
  actions: [],
});

describe("who was here before", () => {
  it("has no list and no examples, and nothing is remembered about them", async () => {
    const { app } = await openSettings("/", { threads: [threadWithHistory("old", 1)] });
    await using _app = app;
    await expect.poll(field, STARTING).not.toBeNull();
    expect(list()).toBeNull();
    expect(document.querySelector("[data-void-examples]")).toBeNull();
    expect(stored()).toBeNull();
  });

  it("gets none either by opening the Welcome page again", async () => {
    const { app, router } = await openSettings("/welcome");
    await using _app = app;
    const start = page.getByRole("button", { name: /^Start/ });
    await expect.element(start.first()).toBeVisible();
    await start.first().click();
    await expect.poll(() => router.state.location.pathname, STARTING).not.toBe("/welcome");
    expect(list()).toBeNull();
    expect(stored()).toBeNull();
  });

  it("can open it on the page About Void Code", async () => {
    const { app } = await openSettings("/settings/void-about", {
      threads: [threadWithHistory("old", 1)],
    });
    await using _app = app;
    await expect
      .poll(() => document.querySelector("[data-void-open-first-steps]"), STARTING)
      .not.toBeNull();
    document.querySelector<HTMLElement>("[data-void-open-first-steps]")!.click();
    // Agent, project and a message are there already; the tour and the features are left.
    await expect.poll(() => stored()?.done).toEqual(["agent", "project", "task"]);
    expect(step("tour").getAttribute("aria-current")).toBe("step");
  });
});

describe("the list", () => {
  it("ticks what is there, and an example only fills the field", async () => {
    let sent = 0;
    using _dispatch = answerRpc(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, () => {
      sent += 1;
    });
    startList();
    // The thread is older than the list, like an imported one.
    const { app } = await openSettings("/", { threads: [threadWithHistory("imported", 1)] });
    await using _app = app;
    await expect.poll(count, STARTING).toBe("2/5");
    expect(step("task").dataset.done).toBeUndefined();

    const example = page.getByRole("button", { name: "Explain this project to me" });
    await example.click();
    await expect.poll(() => field()?.textContent).toBe("Explain this project to me");
    // Another one takes its place, and what someone wrote themselves is never replaced.
    await page.getByRole("button", { name: "Look for a bug and suggest a fix" }).click();
    await expect.poll(() => field()?.textContent).toBe("Look for a bug and suggest a fix");
    await userEvent.type(field()!, " please");
    await expect.poll(() => document.querySelector("[data-void-examples]")).toBeNull();
    expect(sent).toBe(0);
    expect(count()).toBe("2/5");
  });

  it("folds, goes away and says where it is", async () => {
    startList();
    const { app } = await openSettings("/");
    await using _app = app;
    await expect.poll(count, STARTING).toBe("2/5");
    await page.getByRole("button", { name: "Fold first steps" }).click();
    await expect.poll(() => step("agent")).toBeNull();
    await page.getByRole("button", { name: "Hide first steps" }).click();
    await expect.poll(list).toBeNull();
    await expect
      .element(page.getByText("You find the list under Settings → System → About Void Code."))
      .toBeVisible();
    expect(stored()).toMatchObject({ hidden: true, done: ["agent", "project"] });
  });

  it("says once that all is done", async () => {
    startList({ done: ["agent", "project", "task", "features"] });
    const { app } = await openSettings("/");
    await using _app = app;
    await expect.poll(count, STARTING).toBe("4/5");
    step("tour").click();
    await expect.poll(card).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(count).toBe("5/5");
    expect(list()!.textContent).toContain("All done");
  });

  it("fits into a window of 320 pixels", async () => {
    startList();
    const { app } = await openSettings("/", { width: 320, height: 568 });
    await using _app = app;
    await expect.poll(field, STARTING).not.toBeNull();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
    // The examples are part of the page here and scroll with it.
    for (const button of document.querySelectorAll("[data-void-examples] button")) {
      const { left, right } = button.getBoundingClientRect();
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(320);
    }
    document.querySelector<HTMLElement>('[data-sidebar="trigger"]')!.click();
    await expect.poll(count).toBe("2/5");
    await expect.poll(() => list()!.getBoundingClientRect().left).toBeGreaterThanOrEqual(0);
    expect(list()!.scrollWidth).toBeLessThanOrEqual(list()!.clientWidth);
    // A step takes the drawer away, or the tour would point at what is under it.
    step("tour").click();
    await expect.poll(card).not.toBeNull();
    const { left, right, bottom } = card()!.getBoundingClientRect();
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(320);
    expect(bottom).toBeLessThanOrEqual(568);
  });
});

describe("the tour", () => {
  it("goes through its four places with the keyboard and ticks its step", async () => {
    startList();
    const { app } = await openSettings("/");
    await using _app = app;
    await expect.poll(count, STARTING).toBe("2/5");
    step("tour").focus();
    await userEvent.keyboard("{Enter}");
    const seen: (string | undefined)[] = [];
    for (const place of ["threads", "tasks", "panels", "settings"]) {
      await expect.poll(() => card()?.dataset.voidTourCard).toBe(place);
      // The gold line is there too: the place was found in the real app.
      await expect
        .poll(
          () => document.querySelector<HTMLElement>("[data-void-tour-ring]")?.dataset.voidTourRing,
        )
        .toBe(place);
      expect(card()!.contains(document.activeElement)).toBe(true);
      seen.push(card()!.querySelector("h2")!.textContent);
      if (place !== "settings") await userEvent.keyboard("{ArrowRight}");
    }
    expect(seen).toEqual(["Your threads", "Give tasks here", "Beside the chat", "Settings"]);
    await userEvent.keyboard("{ArrowLeft}");
    await expect.poll(() => card()?.dataset.voidTourCard).toBe("panels");
    await userEvent.keyboard("{ArrowRight}");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect.poll(card).toBeNull();
    await expect.poll(count).toBe("3/5");
  });
});

describe("the features", () => {
  it("leave out what this system does not have yet", async () => {
    startList();
    const host = fakeExtensionHost([
      feature("token-optimizer", "Token Optimizer"),
      { ...feature("computer-use", "Computer Use"), unsupported: true },
      { ...feature("telegram", "Telegram Remote"), unsupported: true },
    ]);
    const { app } = await openSettings("/", { host });
    await using _app = app;
    await expect.poll(count, STARTING).toBe("2/5");
    step("features").click();
    await expect
      .poll(() =>
        [...document.querySelectorAll<HTMLElement>("[data-void-feature]")].map(
          ({ dataset }) => dataset.voidFeature,
        ),
      )
      .toEqual(["token-optimizer", "snap-shot", "skills", "tray"]);
  });

  it("turns nothing on by itself", async () => {
    startList();
    const host = fakeExtensionHost([
      feature("token-optimizer", "Token Optimizer"),
      feature("computer-use", "Computer Use"),
      feature("telegram", "Telegram Remote"),
    ]);
    const before = getClientSettings();
    const { app } = await openSettings("/", { host });
    await using _app = app;
    await expect.poll(count, STARTING).toBe("2/5");
    step("features").click();
    const dialog = page.getByRole("dialog", { name: "Pick features" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText("What Telegram Remote does.")).toBeVisible();
    expect(
      [...document.querySelectorAll<HTMLElement>("[data-void-feature]")].map(
        ({ dataset }) => dataset.voidFeature,
      ),
    ).toEqual(["token-optimizer", "computer-use", "telegram", "snap-shot", "skills", "tray"]);
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await expect.poll(count).toBe("3/5");
    const { snapShotEnabled, keepRunningInTray } = getClientSettings();
    expect({ snapShotEnabled, keepRunningInTray }).toEqual({
      snapShotEnabled: before.snapShotEnabled,
      keepRunningInTray: before.keepRunningInTray,
    });
    // The extension host was only ever asked, never told to switch.
    const { extensions } = await host.answer(new URL("http://127.0.0.1/extensions")).json();
    expect(extensions.every((extension: ExtensionView) => !extension.enabled)).toBe(true);
  });

  it("opens the setup the settings have, and turns on only what is clicked", async () => {
    startList();
    const host = fakeExtensionHost([feature("telegram", "Telegram Remote")]);
    const { app } = await openSettings("/", {
      host,
      environment: { providers: [CODEX_PROVIDER] },
    });
    await using _app = app;
    await expect.poll(count, STARTING).toBe("2/5");
    step("features").click();
    await page.getByRole("switch", { name: "Keep running in tray" }).click();
    await expect.poll(() => getClientSettings().keepRunningInTray).toBe(true);
    await page.getByRole("button", { name: "Set up Telegram Remote" }).click();
    // The setup lies over the list of features; that one stays for the next choice.
    await expect.poll(() => document.querySelectorAll('[role="dialog"]').length).toBe(2);
    expect(document.querySelector('[data-void-feature="telegram"]')!.hasAttribute("data-on")).toBe(
      false,
    );
  });
});

// Last, since the page keeps its language from here on.
describe("the language", () => {
  it("speaks German", async () => {
    startList();
    startI18n();
    const { app } = await openSettings("/", { client: { language: "de" } });
    await using _app = app;
    // The app reads its language again.
    window.dispatchEvent(new Event("languagechange"));
    await expect
      .poll(() => list()?.querySelector("h2")?.textContent, STARTING)
      .toBe("Erste Schritte");
    expect(
      [...list()!.querySelectorAll("li button > span:first-of-type")].map(
        (label) => label.textContent,
      ),
    ).toEqual([
      "Agenten verbinden",
      "Projekt öffnen",
      "Kurz umsehen",
      "Ersten Auftrag geben",
      "Funktionen aussuchen",
    ]);
  });
});
