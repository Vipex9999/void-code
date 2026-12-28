import type { ExpoConfig } from "expo/config";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_RELAY_URL: "https://relay.example.com",
    T3CODE_MOBILE_VERSION: "0.1.16-void.10",
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(build: string | undefined, variant?: string): Promise<ExpoConfig> {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  vi.stubEnv("VOID_PHONE_BUILD", build);
  return (await import("./app.config.ts")).default;
}

describe("the app this source builds", () => {
  it.each([
    [undefined, "Void Code Test", "dev.vpex.voidcode.mobile.test"],
    ["test", "Void Code Test", "dev.vpex.voidcode.mobile.test"],
    ["release", "Void Code", "dev.vpex.voidcode.mobile"],
  ])("VOID_PHONE_BUILD=%j is %s", async (build, name, id) => {
    const config = await loadConfig(build);
    expect(config.name).toBe(name);
    expect(config.android?.package).toBe(id);
    expect(config.ios?.bundleIdentifier).toBe(id);
    expect(config.scheme).toBe("voidcode");
    expect(config.version).toBe("0.1.16-void.10");
  });

  it("refuses an unknown build and an unknown variant", async () => {
    await expect(loadConfig("prod")).rejects.toThrow("VOID_PHONE_BUILD must be test or release.");
    await expect(loadConfig("test", "prod")).rejects.toThrow(
      "APP_VARIANT must be development, preview, or production.",
    );
  });

  it.each(["test", "release"])("%s names nothing of T3 Code's app", async (build) => {
    const config = await loadConfig(build);
    // The plugins' own option names aside, no value may name T3's app, account or addresses.
    expect(JSON.stringify(config)).not.toMatch(
      /T3 Code|t3code:|"t3code|com\.t3tools|t3\.codes|expo\.dev|pingdotgg|d763fcb8|ARK85ZXQ4Z/,
    );
    expect(config.owner).toBeUndefined();
    expect(config.android?.intentFilters).toBeUndefined();
    expect(config.ios?.associatedDomains).toBeUndefined();
  });

  it("loads no code later, sends no reports and registers no push address", async () => {
    const config = await loadConfig("release");
    expect(config.updates).toEqual({ enabled: false, checkAutomatically: "NEVER" });
    expect(config.runtimeVersion).toBeUndefined();
    // The name is no project at Expo: its module for reports keeps the app from starting without one.
    expect(config.extra?.eas).toEqual({
      projectId: "void-code",
      observe: { endpointUrl: "https://observe.invalid" },
    });
    expect(config.extra?.pushRelay).toBe(false);
  });
});
