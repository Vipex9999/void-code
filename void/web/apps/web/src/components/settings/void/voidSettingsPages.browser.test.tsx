// The pages made of parts, in the whole app with an invented environment: T3 Code's panels, rows and folds are the real
// ones, and what the search promises has to be there.
import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "~/appearanceFonts";
import type { FakeDriver } from "../../../../test/fakeEnvironment";
import { openSettings } from "../../../../test/voidSettingsApp";
import { SETTINGS_SECTION_LABELS, T3_SETTINGS_SEARCH_ITEMS } from "../settingsSearch";
import {
  VOID_VIEWS,
  voidPlacedItems,
  type VoidSeeAlsoId,
  type VoidViewPath,
} from "./voidSettingsPlaces";

// Only what lies outside the app is swapped, the way T3 Code's own tests of the whole app do it: the sign-in and the
// connection to an environment.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- see above
vi.mock("~/environments/primary/auth", { spy: true });
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- see above
vi.mock("../../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const PLACED = voidPlacedItems(T3_SETTINGS_SEARCH_ITEMS, SETTINGS_SECTION_LABELS);

/** Settings that this environment has no row for, by their page. On no other page either: the test says so. */
const NO_ROW_HERE: Readonly<Partial<Record<VoidViewPath, readonly string[]>>> = {
  // Only in the desktop app.
  "/settings/general": ["keep-running-in-tray", "quit-confirmation"],
  "/settings/access": ["wsl-backend"],
  "/settings/void-about": ["update-track", "cli-command"],
  // Only on a Mac.
  "/settings/typography": ["font-smoothing"],
  // Only with a server that offers it.
  "/settings/worktrees": ["storage-worktrees-location"],
};

/** The settings that have a place on the page, with all of its "Advanced" folds open. */
function shownSettings(): readonly string[] {
  for (const fold of document.querySelectorAll<HTMLElement>(
    '[data-slot="collapsible-trigger"][aria-expanded="false"]',
  )) {
    if (fold.textContent === "Advanced") fold.click();
  }
  return PLACED.filter(({ id, targetId }) => document.getElementById(targetId ?? id)).map(
    ({ id }) => id,
  );
}

describe("a page made of parts", () => {
  const paths = Object.keys(VOID_VIEWS) as VoidViewPath[];
  it.each(paths)(
    "%s shows what the search finds there, and nothing of another page",
    async (path) => {
      localStorage.setItem(TYPOGRAPHY_ADVANCED_STORAGE_KEY, "true");
      const { app } = await openSettings(path);
      await using _app = app;
      const expected = PLACED.filter(
        ({ id, to }) => to === path && !NO_ROW_HERE[path]?.includes(id),
      );
      await expect.poll(shownSettings, { timeout: 10_000 }).toEqual(expected.map(({ id }) => id));
    },
  );

  it("has a heading for a part that stands apart from its section", async () => {
    const { app } = await openSettings("/settings/chat");
    await using _app = app;
    const heading = (name: string) => page.getByRole("heading", { name, exact: true });
    await expect.element(heading("Display in the chat")).toBeVisible();
    // Only the heading is new: T3 Code calls the section this.
    expect(heading("Interface").query()).toBeNull();
  });
});

describe("About Void Code", () => {
  it("has the version first, then what is new, then the licences", async () => {
    const { app } = await openSettings("/settings/void-about");
    await using _app = app;
    const headings = () =>
      [...document.querySelectorAll("[data-settings-page-scroll] section h2")].map((heading) =>
        heading.textContent?.trim(),
      );
    await expect.poll(headings).toEqual(["App", "About Void Code", "Licenses", "Legal"]);
    expect(document.querySelector("section#about #app-version")).not.toBeNull();
  });
});

describe("a setting for the whole computer", () => {
  const section = () => document.querySelector("section#new-projects")?.textContent;
  const why = "This applies to the whole computer, not to a single project.";

  it("says why it is greyed out while a project is chosen", async () => {
    const { app } = await openSettings(
      "/settings/worktrees?project=environment-render:/workspace/render",
    );
    await using _app = app;
    await expect.poll(section).toContain(why);
  });

  it("says nothing of it for all projects", async () => {
    const { app } = await openSettings("/settings/worktrees");
    await using _app = app;
    await expect.poll(section).toContain("Add project starts in");
    expect(section()).not.toContain(why);
  });
});

describe("the limits in the card beside the chat", () => {
  it("are switched where one looks for limits, and T3 Code's own row knows", async () => {
    const { app, router } = await openSettings("/settings/token-optimizer");
    await using _app = app;
    const limits = page.getByRole("switch", { name: "Limits in the card beside the chat" });
    await expect.element(limits).not.toBeChecked();
    await limits.click();
    await expect.element(limits).toBeChecked();
    await router.navigate({ to: "/settings/chat" });
    await expect
      .element(page.getByRole("button", { name: /^Thread details: 12 of 15 on$/ }))
      .toBeVisible();
  });
});

describe("the quiet sentences", () => {
  const sentences: Readonly<Record<VoidSeeAlsoId, readonly [VoidViewPath, string]>> = {
    "phone-notifications": ["/settings/general", "/settings/telegram"],
    "limits-reached": ["/settings/token-optimizer", "/settings/threads"],
    "limits-used": ["/settings/threads", "/settings/token-optimizer"],
  };
  it.each(Object.entries(sentences))("%s leads to the other page", async (id, [from, to]) => {
    const { app, router } = await openSettings(from);
    await using _app = app;
    const link = () => document.querySelector<HTMLElement>(`[data-void-see-also="${id}"] a`);
    await expect.poll(link).not.toBeNull();
    link()!.click();
    await expect.poll(() => router.state.location.pathname).toBe(to);
  });
});

describe("an old link", () => {
  it.each([
    ["/settings/threads#default-model", "/settings/models", "default-model"],
    ["/settings/appearance#typography", "/settings/typography", "typography"],
    ["/settings/extensions#telegram", "/settings/telegram", "telegram"],
    ["/settings/extensions", "/settings/computer-use", null],
    ["/settings/about", "/settings/void-about", null],
  ])("%s opens %s and points at %s", async (from, to, id) => {
    const { app, router } = await openSettings(from);
    await using _app = app;
    await expect.poll(() => router.state.location.pathname).toBe(to);
    // The settings give what a link names the focus and then drop it from the address.
    if (id !== null) await expect.poll(() => document.activeElement?.id).toBe(id);
  });

  it("keeps the computer it was opened for, and so does the next tab", async () => {
    const { app, router } = await openSettings(
      "/settings/threads?machine=environment-render#default-model",
    );
    await using _app = app;
    const at = () => `${router.state.location.pathname}${router.state.location.searchStr}`;
    await expect.poll(at).toBe("/settings/models?machine=environment-render");
    document.querySelector<HTMLElement>('[data-settings-tab="/settings/providers"]')!.click();
    await expect.poll(at).toBe("/settings/providers?machine=environment-render");
  });
});
