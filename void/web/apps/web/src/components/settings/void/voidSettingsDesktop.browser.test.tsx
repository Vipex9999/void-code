// Rows that only the desktop app on Windows has, in the whole app with an invented environment.
import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { getClientSettings } from "~/hooks/useSettings";
import type { FakeDriver } from "../../../../test/fakeEnvironment";
import { openSettings } from "../../../../test/voidSettingsApp";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- as in voidSettingsPages.browser.test.tsx, and the desktop app
vi.mock("~/env", async (original) => ({
  ...(await original<typeof import("~/env")>()),
  isElectron: true,
}));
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

const rows = (section: string) =>
  [...document.querySelectorAll(`section#${section} [data-slot="settings-row"]`)].map(
    (row) => row.id,
  );

describe("the window and quitting", () => {
  it("stand together, with the switch that keeps Void Code running in the tray", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    // The place it had in T3 Code: an old link leads here.
    const { app, router } = await openSettings("/settings/labs#keep-running-in-tray");
    await using _app = app;
    await expect.poll(() => router.state.location.pathname).toBe("/settings/general");
    await expect.poll(() => rows("closing")).toEqual(["quit-confirmation", "keep-running-in-tray"]);
    await expect.poll(() => document.activeElement?.id).toBe("keep-running-in-tray");
    expect(rows("confirmations")).not.toContain("quit-confirmation");
    await page.getByRole("switch", { name: "Keep running in tray" }).click();
    await expect.poll(() => getClientSettings().keepRunningInTray).toBe(true);
  });
});
