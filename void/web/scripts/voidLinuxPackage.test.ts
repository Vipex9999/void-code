// oxlint-disable effecttsgo/node-builtin-import -- Applies real file modes in a temporary app folder.
// Void Code's names in what the Linux build makes (void/linux-source.mjs).
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { createBuildConfig } from "./build-desktop-artifact.ts";
import { shareServerCompileCache } from "./linux-after-pack.ts";

const linuxConfig = createBuildConfig(
  "linux",
  "AppImage",
  "0.1.16-void.10",
  false,
  false,
  undefined,
  undefined,
).pipe(
  Effect.provide(NodeServices.layer),
  Effect.provide(
    ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: { T3CODE_DESKTOP_UPDATE_REPOSITORY: "Vipex9999/void-code" },
      }),
    ),
  ),
);

it.effect("both packages carry Void Code's names, and T3 Code's nowhere", () =>
  Effect.gen(function* () {
    const config = yield* linuxConfig;
    const linux = config.linux as Record<string, unknown>;
    assert.deepEqual(linux.target, ["AppImage", "deb"]);
    assert.equal(linux.executableName, "void-code");
    assert.deepEqual(linux.protocols, [{ name: "Void Code", schemes: ["voidcode"] }]);
    assert.deepEqual(linux.desktop, { entry: { StartupWMClass: "dev.vpex.voidcode" } });
    assert.notMatch(
      JSON.stringify([linux.maintainer, linux.protocols, linux.desktop, linux.executableName]),
      /t3/i,
    );
  }),
);

it.effect("the AppImage keeps its name from version to version, the .deb names its own", () =>
  Effect.gen(function* () {
    const config = yield* linuxConfig;
    // A name with a version makes the updater put the new file beside the old one.
    assert.deepEqual(config.appImage, { artifactName: "Void-Code-${arch}.${ext}" });
    assert.equal(config.artifactName, "Void-Code-${version}-${arch}.${ext}");
    assert.equal(config.detectUpdateChannel, false);
  }),
);

it.effect("the .deb brings our description and the licences, from files that are there", () =>
  Effect.gen(function* () {
    const config = yield* linuxConfig;
    const { fpm } = config.deb as { fpm: ReadonlyArray<string> };
    assert.deepEqual(
      fpm.map((entry) => entry.split("=")[1]),
      ["/usr/share/metainfo/dev.vpex.voidcode.metainfo.xml", "/usr/share/doc/void-code/copyright"],
    );
    const [metainfo, copyright] = fpm.map((entry) =>
      NodeFS.readFileSync(entry.split("=")[0] ?? "", "utf8"),
    );
    assert.include(metainfo, "<id>dev.vpex.voidcode</id>");
    assert.match(copyright ?? "", /^Void Code License\n/);
    assert.include(copyright, "Copyright (c) 2026 T3 Tools Inc.");
  }),
);

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "everyone may read the prepared server cache of an installed app",
  async () => {
    const app = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "void-after-pack-"));
    try {
      await shareServerCompileCache(app);
      const cache = NodePath.join(app, "resources", "server-compile-cache");
      NodeFS.mkdirSync(cache, { recursive: true, mode: 0o700 });
      NodeFS.writeFileSync(NodePath.join(cache, "manifest.json"), "{}", { mode: 0o600 });
      NodeFS.writeFileSync(NodePath.join(app, "resources", "other"), "", { mode: 0o600 });
      await shareServerCompileCache(app);
      const mode = (...file: ReadonlyArray<string>) =>
        NodeFS.statSync(NodePath.join(app, "resources", ...file)).mode & 0o777;
      assert.equal(mode("server-compile-cache"), 0o755);
      assert.equal(mode("server-compile-cache", "manifest.json"), 0o644);
      assert.equal(mode("other"), 0o600);
    } finally {
      NodeFS.rmSync(app, { recursive: true, force: true });
    }
  },
);
