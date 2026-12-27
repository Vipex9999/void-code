// The pages made of parts, in the whole app with an invented environment: T3 Code's panels, rows and folds are the real
// ones, and what the search promises has to be there.
import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "~/appearanceFonts";
import * as primaryAuth from "~/environments/primary/auth";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../../test/fakeEnvironment";
import { render, stubGlobal } from "../../../../test/render";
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

async function openSettings(path: string) {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([]));
  stack.use(
    answerRpc(WS_METHODS.voidPlanFolders, () =>
      Effect.succeed({
        projectsRoot: "/home/render/Projects",
        scratchRoot: "/home/render/Scratch",
        customProjects: false,
        customScratch: false,
        items: [],
      }),
    ),
  );
  // Only the invented environment answers: Void Code's own services belong to a real app on this computer.
  const answer = globalThis.fetch;
  stack.use(
    stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.origin !== location.origin) throw new TypeError("Failed to fetch");
      return answer(input, init);
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  await page.viewport(1280, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  // AppRoot owns the application router.
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
  return { app: stack.move(), router, screen };
}

const PLACED = voidPlacedItems(T3_SETTINGS_SEARCH_ITEMS, SETTINGS_SECTION_LABELS);

/** Settings that this environment has no row for, by their page. On no other page either: the test says so. */
const NO_ROW_HERE: Readonly<Partial<Record<VoidViewPath, readonly string[]>>> = {
  // Only in the desktop app.
  "/settings/general": ["quit-confirmation"],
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
});
