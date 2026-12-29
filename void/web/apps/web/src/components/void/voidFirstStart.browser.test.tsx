// The first start of Void Code, in the whole app with an invented environment: who sees the Welcome page, who sees
// "New in Void Code", and that nobody gets both.
import { ProjectId } from "@t3tools/contracts";
import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { getClientSettings } from "~/hooks/useSettings";
import type { FakeDriver } from "../../../test/fakeEnvironment";
import { openSettings } from "../../../test/voidSettingsApp";
import { whatsNewUrl } from "./voidWhatsNew";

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

/** The local service: this version has one point, and nobody has seen it yet. */
function whatsNewService() {
  let asked = 0;
  let seen = false;
  return {
    asked: () => asked,
    seen: () => seen,
    services: (url: URL, init?: RequestInit) => {
      if (url.href === `${whatsNewUrl()}/seen` && init?.method === "POST") {
        seen = true;
        return Response.json({ ok: true });
      }
      if (url.href !== whatsNewUrl()) return undefined;
      asked += 1;
      const item = { title: { en: "A point of this version" } };
      const entries = seen ? [] : [{ version: "0.1.16-void.11", items: [item] }];
      return Response.json({ ok: true, current: "0.1.16-void.11", entries });
    },
  };
}

const news = () => page.getByRole("dialog", { name: "New in Void Code" });
const pathname = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;

// In this order: a first start is remembered as long as the window lives, so it comes last.
describe("who was here before", () => {
  it("sees what is new and no Welcome page", async () => {
    const service = whatsNewService();
    const { app, router } = await openSettings("/", { services: service.services });
    await using _app = app;
    await expect.element(news(), { timeout: 10_000 }).toBeVisible();
    expect(service.seen()).toBe(false);
    expect(pathname(router)).not.toBe("/welcome");
    await page.getByRole("button", { name: "Got it" }).click();
    await expect.poll(() => service.seen()).toBe(true);
  });

  it("the same without T3 Code's mark, as after an old version", async () => {
    const service = whatsNewService();
    const { app, router } = await openSettings("/", {
      services: service.services,
      client: { onboardingCompletedAt: null },
      // Two projects: T3 Code sees someone's work and skips its Welcome page.
      environment: { extraProjects: [{ id: ProjectId.make("project-old"), title: "old" }] },
    });
    await using _app = app;
    await expect.element(news(), { timeout: 10_000 }).toBeVisible();
    expect(pathname(router)).not.toBe("/welcome");
    await expect.poll(() => getClientSettings().onboardingCompletedAt).not.toBeNull();
  });
});

describe("a first start", () => {
  it("greets, without news and without a sign-in to T3 Connect", async () => {
    const service = whatsNewService();
    const { app, router } = await openSettings("/welcome", {
      services: service.services,
      client: { onboardingCompletedAt: null },
      environment: { providers: [] },
    });
    await using _app = app;
    await page.getByRole("button", { name: "Let's go" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Connect an agent first.", exact: true }))
      .toBeVisible();
    // This version counts as seen, so the next update shows its points and not these.
    await expect.poll(() => service.seen()).toBe(true);
    expect(document.body.textContent).not.toContain("Skip for now");

    await page.getByRole("button", { name: "Start without an agent" }).click();
    await expect.poll(() => pathname(router)).not.toBe("/welcome");
    await expect.poll(() => getClientSettings().onboardingCompletedAt).not.toBeNull();
    // The window mounts anew behind the Welcome page; it neither asks nor shows anything.
    expect(service.asked()).toBe(0);
    await expect.element(news()).not.toBeInTheDocument();
  });
});
