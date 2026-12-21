// oxlint-disable effecttsgo/node-builtin-import -- the WSL rule is a shell snippet, so a real shell runs it here.
// Void Code: the desktop app's own port, profile and WSL data folder (void/identity-source.mjs).
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";
import * as NodeChildProcess from "node:child_process";

vi.mock("electron", () => ({}));
vi.mock("@clerk/electron", () => ({ createClerkBridge: vi.fn() }));
vi.mock("@clerk/electron/storage", () => ({ storage: vi.fn() }));
vi.mock("../ipc/DesktopIpcHandlers.ts", () => ({ installDesktopIpcHandlers: () => Effect.void }));
vi.mock("../updates/DesktopRemoteUpdates.ts", () => ({ listen: Effect.void }));
vi.mock("../backend/DesktopBackendRecoveryProcess.ts", () => ({
  make: () => ({ recover: async () => undefined }),
}));
vi.mock("./DesktopStartupRecovery.ts", () => ({ listen: Effect.void }));

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { resolveDesktopSshCliRunner } from "../ssh/DesktopSshEnvironment.ts";
import { T3_HOME_LINE } from "../wsl/DesktopWslEnvironment.ts";
import { resolveDesktopBackendPort } from "./DesktopApp.ts";
import { voidProfileName } from "./DesktopUserData.ts";

it.layer(NodeServices.layer)("Void Code's port", (it) => {
  const taken = (ports: ReadonlyArray<number>) =>
    NetService.NetService.of({
      canListenOnHost: (port: number) => Effect.succeed(!ports.includes(port)),
    } as unknown as NetService.NetService["Service"]);
  const portFor = (home: string, busy: ReadonlyArray<number>, configured?: number) =>
    resolveDesktopBackendPort(Option.fromUndefinedOr(configured), home).pipe(
      Effect.provideService(NetService.NetService, taken(busy)),
      Effect.map((selection) => selection.port),
    );

  it.effect("keeps out of T3 Code's way, except where paired devices know the old address", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "void-port-" });
      assert.equal(yield* portFor(home, []), 3873);
      assert.equal(yield* portFor(home, [3873, 3874]), 3875);

      yield* fs.makeDirectory(path.join(home, "void"));
      yield* fs.writeFileString(path.join(home, "void", "moved-from-t3.json"), "{}");
      assert.equal(yield* portFor(home, []), 3773);
      assert.equal(yield* portFor(home, [3773]), 3774);
      assert.equal(yield* portFor(home, [], 5000), 5000);
    }),
  );
});

describe("Void Code's profile", () => {
  it("is void-code, and VOIDCODE_PROFILE names another folder but never a path", () => {
    assert.equal(voidProfileName({}), "void-code");
    assert.equal(voidProfileName({ VOIDCODE_PROFILE: "  " }), "void-code");
    assert.equal(voidProfileName({ VOIDCODE_PROFILE: "t3code-v2" }), "t3code-v2");
    for (const path of ["..", "../t3code-v2", "C:\\Users", "a/b", "a\\b", "."]) {
      assert.equal(voidProfileName({ VOIDCODE_PROFILE: path }), "void-code", path);
    }
  });
});

describe("SSH hosts", () => {
  it("get the T3 Code release this version is built on", () => {
    const runner = (appVersion: string) =>
      resolveDesktopSshCliRunner(
        {
          appVersion,
          isDevelopment: false,
          devRemoteT3ServerEntryPath: Option.none(),
        } as unknown as DesktopEnvironment.DesktopEnvironment["Service"],
        {},
      );
    assert.deepEqual(runner("0.1.16-void.9"), { archiveVersion: "0.1.16" });
    assert.deepEqual(runner("0.1.16-preview.20260911.4"), {
      archiveVersion: "0.1.16-preview.20260911.4",
    });
  });
});

// The rule only runs in a distro's shell; Windows has none of its own.
describe.skipIf(process.platform === "win32")("Void Code's data folder in a WSL distro", () => {
  const homeAfter = (setup: string, env = "") => {
    const result = NodeChildProcess.spawnSync(
      "bash",
      [
        "-c",
        [
          "set -eu",
          "work=$(mktemp -d)",
          `trap 'rm -rf "$work"' EXIT`,
          'export HOME="$work/home"',
          "unset VOIDCODE_HOME T3CODE_HOME",
          'mkdir -p "$HOME"',
          'client() { mkdir -p "$1/wsl-runtime/sha256-a/client" "$1/userdata"; echo "<title>$2</title>" > "$1/wsl-runtime/sha256-a/client/index.html"; }',
          setup,
          env,
          T3_HOME_LINE,
          'printf "home:%s\\n" "$HOME"',
        ].join("\n"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const home = /^home:(.*)$/m.exec(result.stdout)?.[1] ?? "";
    // The last answer: a setup may ask once before.
    return [...result.stdout.matchAll(/^t3Home:(.*)$/gm)].at(-1)?.[1]?.replace(home, "~");
  };
  const FORMER = 'client "$HOME/.t3" "Void Code"; : > "$HOME/.t3/userdata/statev2.sqlite"';

  it("is the default one in a fresh distro", () => {
    assert.equal(homeAfter(""), "");
  });
  it("stays where Void Code's data already is", () => {
    assert.equal(homeAfter(FORMER), "~/.t3");
    assert.equal(
      homeAfter(
        'client "$HOME/custom" "Void Code"; : > "$HOME/custom/userdata/state.sqlite"',
        'export T3CODE_HOME="$HOME/custom"',
      ),
      "~/custom",
    );
  });
  it("is still known after T3 Code cleaned up the runtime in the shared folder", () => {
    // The first start writes the note; then T3 Code's update removes Void Code's runtime and keeps its own.
    const later = `${FORMER}; ${T3_HOME_LINE}; rm -rf "$HOME/.t3/wsl-runtime"; client "$HOME/.t3" "T3 Code"`;
    assert.equal(homeAfter(later), "~/.t3");
    assert.equal(homeAfter(later, 'export VOIDCODE_HOME="$HOME/mine"'), "~/mine");
    const own = 'mkdir -p "$HOME/.void/userdata"; : > "$HOME/.void/userdata/state.sqlite"';
    assert.equal(homeAfter(`${later}; ${own}`), "");
    // A folder that is gone, or an empty note, is no folder.
    assert.equal(homeAfter(`${later}; rm -rf "$HOME/.t3/userdata"`), "");
    assert.equal(homeAfter(`${later}; : > "$HOME/.void/former-home"`), "");
    // A custom former home is remembered without its variable.
    const custom = `client "$HOME/custom" "Void Code"; : > "$HOME/custom/userdata/state.sqlite"; T3CODE_HOME="$HOME/custom"; ${T3_HOME_LINE}; unset T3CODE_HOME; rm -rf "$HOME/custom/wsl-runtime"`;
    assert.equal(homeAfter(custom), "~/custom");
  });
  it("writes no note where there is nothing to remember, and does not fail where it cannot write", () => {
    const noted = '[ ! -e "$HOME/.void" ] || echo "t3Home:noted"';
    assert.equal(homeAfter(`${T3_HOME_LINE} >/dev/null; ${noted}`), "");
    assert.equal(homeAfter(`${FORMER}; : > "$HOME/.void"`), "~/.t3");
  });
  it("never is T3 Code's", () => {
    assert.equal(
      homeAfter('client "$HOME/.t3" "T3 Code"; : > "$HOME/.t3/userdata/statev2.sqlite"'),
      "",
    );
    // A runtime of ours without a database is an installation that never ran.
    assert.equal(homeAfter('client "$HOME/.t3" "Void Code"'), "");
  });
  it("is the own folder once that has data, and VOIDCODE_HOME always wins", () => {
    const own = 'mkdir -p "$HOME/.void/userdata"; : > "$HOME/.void/userdata/statev2.sqlite"';
    assert.equal(homeAfter(`${FORMER}; ${own}`), "");
    assert.equal(homeAfter(FORMER, 'export VOIDCODE_HOME="$HOME/mine"'), "~/mine");
  });
});
