// Void Code: nothing the command line offers may fetch or install a release of T3 Code (VoidReleases.ts).
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import { cli } from "../binCli.ts";
import { VOID_COMMAND_FROM_APP, VOID_NO_SERVICE, VOID_UPDATES_IN_APP } from "./VoidReleases.ts";

const layerCli = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
  TestConsole.layer,
);

/** What a command says, with a home of its own and a network that fails the test when it is used. */
const run = Effect.fn(function* (args: ReadonlyArray<string>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "void-releases-" });
  const requests: Array<string> = [];
  const fetchNothing = ((input: unknown) => {
    requests.push(String(input));
    return Promise.reject(new TypeError("no network in this test"));
  }) as typeof globalThis.fetch;
  const exit = yield* Command.runWith(cli, { version: "0.0.0" })([
    ...args,
    "--base-dir",
    `${home}/.void`,
  ]).pipe(
    Effect.provideService(FetchHttpClient.Fetch, fetchNothing),
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, { PATH: "" }),
    Effect.exit,
  );
  const said = [
    ...(yield* TestConsole.logLines).map(String),
    ...(Exit.isFailure(exit) ? [Cause.pretty(exit.cause)] : []),
  ].join("\n");
  return {
    failed: Exit.isFailure(exit),
    said,
    requests,
    left: yield* fileSystem.readDirectory(home),
  };
});

it.layer(layerCli)("Void Code's command line", (it) => {
  it.effect("does not update itself from T3 Code's releases", () =>
    Effect.gen(function* () {
      for (const args of [["update"], ["update", "--channel", "nightly"]]) {
        const result = yield* run(args);
        assert.isTrue(result.failed, args.join(" "));
        assert.include(result.said, VOID_UPDATES_IN_APP);
        assert.deepEqual(result.requests, []);
      }
    }),
  );

  it.effect("sets up no background service, because that would run T3 Code's releases", () =>
    Effect.gen(function* () {
      const install = yield* run(["service", "install"]);
      assert.isTrue(install.failed);
      assert.include(install.said, VOID_NO_SERVICE);
      assert.deepEqual(install.requests, []);
      const status = yield* run(["service", "status"]);
      assert.isFalse(status.failed);
      assert.include(status.said, VOID_NO_SERVICE);
    }),
  );
});

it.effect("installs its command from the app only", () =>
  Effect.gen(function* () {
    const exit = yield* Command.runWith(cli, { version: "0.0.0" })(["install"]).pipe(Effect.exit);
    assert.isTrue(Exit.isFailure(exit));
    if (Exit.isFailure(exit)) assert.include(Cause.pretty(exit.cause), VOID_COMMAND_FROM_APP);
  }).pipe(Effect.provide(layerCli)),
);
