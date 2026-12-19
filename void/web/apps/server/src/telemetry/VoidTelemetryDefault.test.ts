// Void Code (Z5): Void Code sends no product usage data. T3 Code's sending stays off, even when the environment asks
// for it with T3CODE_TELEMETRY_ENABLED=true.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as AnalyticsService from "./AnalyticsService.ts";

/** How many requests reach the statistics service for one recorded event. */
const requestsFor = (config: Readonly<Record<string, unknown>>, env: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const sent: Array<string> = [];
    const client = HttpClient.make((request) => {
      sent.push(request.url);
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })));
    });
    const layer = AnalyticsService.layer.pipe(
      Layer.provideMerge(
        ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "void-telemetry-" }),
      ),
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            ...config,
            T3CODE_TELEMETRY_KEY: "phc_test_key",
            T3CODE_TELEMETRY_HOST: "http://localhost",
          }),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(HostProcess.Platform, "win32"),
          Layer.succeed(HostProcess.Architecture, "x64"),
          Layer.succeed(HttpClient.HttpClient, client),
          ManagedPolicy.layerTest(),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const analytics = yield* AnalyticsService.AnalyticsService;
      yield* analytics.record("void.test");
      yield* analytics.flush;
    }).pipe(Effect.provide(layer), Effect.provideService(HostProcess.Environment, env));
    return sent.length;
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("Void Code usage data", (it) => {
  it.effect("sends nothing by default", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* requestsFor({}, {}), 0);
    }),
  );

  it.effect("sends nothing even when the environment turns it on", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* requestsFor({ T3CODE_TELEMETRY_ENABLED: true }, {}), 0);
      assert.strictEqual(
        yield* requestsFor({}, { T3CODE_TELEMETRY_ENABLED: "true" }),
        0,
      );
    }),
  );
});
