/**
 * What an import does to a PC's database, with two PCs that each run a server of their own. Every
 * CLI is scripted, every folder is temporary and all data is invented.
 */
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  addProject,
  allRows,
  elsewhere,
  exportThread,
  bringIn,
  foldersOf,
  forkThreadId,
  layerSource,
  mainThreadId,
  makePc,
  onPc,
  projectionOf,
  searchHits,
  Source,
  storedKeys,
} from "./VoidSyncTestkit.ts";

it.layer(layerSource, { concurrent: true, excludeTestServices: true, timeout: "60 seconds" })(
  "an import of Cloud Sync",
  (it) => {
    it.effect(
      "brings a thread and its fork to a PC that has neither",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const [main, fork] = yield* onPc(
            source.pc,
            Effect.all([
              exportThread(mainThreadId, foldersOf(source.pc)),
              exportThread(forkThreadId, foldersOf(source.pc)),
            ]),
          );
          const b = yield* makePc("new");
          yield* onPc(
            b,
            Effect.gen(function* () {
              yield* addProject(b);
              const first = yield* bringIn(b, main);
              assert.isTrue(first.same);
              yield* bringIn(b, fork);
              assert.deepEqual(yield* storedKeys(source.threadIds), source.keys);
              const again = yield* exportThread(mainThreadId, foldersOf(b));
              assert.equal(again.fingerprint, main.fingerprint);
              assert.equal((yield* bringIn(b, main)).rows, 0);
              const before = yield* allRows;
              const refused = yield* Effect.flip(bringIn(b, { ...main, schema: 9999 }));
              assert.equal((refused as { reason: string }).reason, "too_new");
              assert.deepEqual(yield* allRows, before);
              const { checkpoints, turnItems } = yield* projectionOf(mainThreadId);
              assert.deepEqual(turnItems, elsewhere(source.projections[0]!).turnItems);
              assert.isTrue(checkpoints.every(({ status }) => status === "missing"));
              assert.sameMembers(yield* searchHits("zebrafish"), [mainThreadId]);
            }),
          );
        }),
      60_000,
    );
  },
);
