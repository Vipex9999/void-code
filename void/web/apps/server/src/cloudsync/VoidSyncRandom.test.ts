/**
 * Two PCs that work on the same threads in a random order: they go on, fork, open side chats, go
 * back, rename, save and fetch, are cut off while they do, and restart. After every step both show
 * exactly what was said in each thread, and in the end both have the same threads with every word.
 *
 * What decides here which package comes in stands in for the engine of the extension. The seed is
 * fixed; VOID_SYNC_SEED and VOID_SYNC_STEPS try others.
 */
import { assert, it } from "@effect/vitest";
import { type OrchestrationV2ThreadProjection, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { inSnapshot, listOf } from "./VoidSyncExport.ts";
import { VoidSyncImportRefused, type VoidSyncImportStep } from "./VoidSyncImport.ts";
import {
  addProject,
  bringIn,
  type ClaudePc,
  createThread,
  effectsDone,
  type Exported,
  exportThread,
  foldersOf,
  json,
  layerNode,
  makePc,
  nativeIds,
  nextCommandId,
  onPc,
  PROJECTION,
  projectionOf,
  run,
  sendMessage,
  SUBAGENT_PROMPT,
} from "./VoidSyncTestkit.ts";

/** With an even one side chats are deleted as well. */
const SEEDS = (process.env.VOID_SYNC_SEED ?? "7,8").split(",").map(Number);
const STEPS = Number(process.env.VOID_SYNC_STEPS ?? 45);

/** Always the same numbers for the same seed. */
const makeDice = (seed: number) => {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (share: number) => next() < share,
    pick: <A>(values: ReadonlyArray<A>) => values[Math.floor(next() * values.length)]!,
  };
};

type Vector = Readonly<Record<string, number>>;
const covers = (one: Vector, other: Vector) =>
  Object.entries(other).every(([pc, version]) => (one[pc] ?? 0) >= version);
const merged = (one: Vector, other: Vector): Vector =>
  Object.fromEntries(
    [...new Set([...Object.keys(one), ...Object.keys(other)])].map((pc) => [
      pc,
      Math.max(one[pc] ?? 0, other[pc] ?? 0),
    ]),
  );

type Said = ReadonlyMap<string, ReadonlyArray<string>>;
/** A version of a thread as it lies in the cloud, and what was said in each of its threads. */
interface Version {
  readonly exported: Exported;
  readonly vector: Vector;
  readonly said: Said;
  readonly sessions: ReadonlyMap<string, string>;
}
interface Side {
  readonly name: string;
  readonly pc: ClaudePc;
  readonly versions: Map<string, Version>;
  /** What the thread shows on this PC now: every message of the user, in order. */
  readonly said: Map<string, ReadonlyArray<string>>;
  /** Side chats and subagents. Nothing is forked from them. */
  readonly nested: Set<string>;
  /** Side chats and subagents that were deleted here. They do not come back by themselves. */
  readonly dropped: Set<string>;
  /** Versions that are here only as a copy. */
  readonly copied: Array<Exported>;
  sent: number;
}

type Server =
  | Effect.Services<ReturnType<typeof bringIn<never, never>>>
  | FileSystem.FileSystem
  | Orchestrator.OrchestratorV2
  | Path.Path;

const visible = (projection: OrchestrationV2ThreadProjection) =>
  projection.visibleTurnItems.flatMap(({ item }) =>
    item.type === "user_message" ? [item.text] : [],
  );
const reasonOf = (error: unknown) =>
  error instanceof VoidSyncImportRefused ? `${error.reason} ${error.detail ?? ""}`.trim() : null;
const messageOf = (exported: Exported) =>
  new Map(
    exported.package
      .get(`${PROJECTION}runs`)!
      .map((row) => [String(row.run_id), json(row.payload_json).userMessageId ?? null]),
  );

const makeWorld = Effect.fn("makeWorld")(function* (seed: number) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { chance, pick } = makeDice(seed);
  const log: Array<string> = [];
  const drops = seed % 2 === 0;
  const texts: Array<string> = [];
  /** What the user deleted. */
  const thrown: Array<string> = [];
  let threads = 0;
  const makeSide = Effect.fnUntraced(function* (name: string) {
    const pc = yield* makePc(`random-${seed}-${name}`);
    yield* onPc(pc, addProject(pc));
    return {
      name,
      pc,
      versions: new Map(),
      said: new Map(),
      nested: new Set(),
      dropped: new Set(),
      copied: [],
      sent: 0,
    } satisfies Side as Side;
  });
  const a = yield* makeSide("a");
  const b = yield* makeSide("b");

  const takeOut = (side: Side, id: string) =>
    Effect.andThen(effectsDone, exportThread(ThreadId.make(id), foldersOf(side.pc)));
  const sessionsOf = Effect.fnUntraced(function* (side: Side, exported: Exported) {
    const found = new Map<string, string>();
    for (const id of nativeIds(exported.package)) {
      const file = side.pc.claude.sessionFile(side.pc.workspace, id);
      if (yield* fs.exists(file)) found.set(id, yield* fs.readFileString(file));
    }
    return found;
  });
  const saidIn = Effect.fnUntraced(function* (side: Side, exported: Exported) {
    const said = new Map<string, ReadonlyArray<string>>();
    const gone = exported.package
      .get(`${PROJECTION}threads`)!
      .flatMap((row) => (row.deleted_at === null ? [] : [row.thread_id]));
    for (const id of exported.threadIds) {
      if (gone.includes(id)) continue;
      // An agent wrote to its subagents, and nobody ever will again.
      if (!side.said.has(id)) {
        side.said.set(id, visible(yield* projectionOf(ThreadId.make(id))));
        side.nested.add(id);
      }
      said.set(id, side.said.get(id)!);
    }
    return said;
  });

  /** What the thread is on this PC now, as the version `vector` says it is. */
  const note = Effect.fnUntraced(function* (side: Side, id: string, vector: Vector) {
    const exported = yield* takeOut(side, id);
    const sessions = yield* sessionsOf(side, exported);
    side.versions.set(id, { exported, vector, said: yield* saidIn(side, exported), sessions });
  });
  const save = Effect.fnUntraced(function* (side: Side) {
    for (const { threadId, revision } of yield* inSnapshot(listOf())) {
      const known = side.versions.get(threadId);
      if (known?.exported.revision === revision) continue;
      yield* note(side, threadId, known?.vector ?? {});
      const now = side.versions.get(threadId)!;
      if (now.exported.fingerprint === known?.exported.fingerprint) continue;
      const vector = { ...now.vector, [side.name]: (now.vector[side.name] ?? 0) + 1 };
      side.versions.set(threadId, { ...now, vector });
    }
  });

  /** All of the version is what this PC shows now. */
  const show = (side: Side, { exported, said }: Version) => {
    for (const [id, texts] of said) {
      if (side.dropped.has(id)) continue;
      side.said.set(id, texts);
      if (id !== exported.threadId) side.nested.add(id);
    }
  };

  /** Brings a version in. A fork whose source is here as a copy goes to that copy. */
  const apply = Effect.fnUntraced(function* (
    side: Side,
    version: Version,
    options: Parameters<typeof bringIn<never, never>>[2] = {},
  ) {
    const placeSessions = () =>
      Effect.gen(function* () {
        if (chance(0.3)) return;
        for (const [id, text] of version.sessions) {
          const file = side.pc.claude.sessionFile(side.pc.workspace, id);
          yield* fs.makeDirectory(path.dirname(file), { recursive: true });
          yield* fs.writeFileString(file, text);
        }
      }).pipe(Effect.orDie);
    const attempt = (sources: ReadonlyArray<Exported>) =>
      bringIn(side.pc, version.exported, { placeSessions, ...options, sources });
    let result = yield* Effect.exit(attempt([]));
    for (const source of side.copied.toReversed()) {
      if (Exit.isSuccess(result)) break;
      const error = yield* Effect.flip(Effect.suspend(() => result as typeof result));
      if (reasonOf(error)?.startsWith("source_missing") !== true) break;
      result = yield* Effect.exit(attempt([source]));
    }
    const placed = yield* Effect.suspend(() => result as typeof result);
    for (const [index, id] of version.exported.threadIds.entries()) {
      const said = version.said.get(id);
      // Deleted there.
      if (said === undefined) continue;
      // The names a copy gives the threads below it are its own business.
      const here =
        options.copy === undefined
          ? id
          : index === 0
            ? placed.threadId
            : (yield* takeOut(side, placed.threadId)).threadIds[index]!;
      if (side.dropped.has(here) || (side.said.has(here) && options.copy !== undefined)) continue;
      side.said.set(here, said);
      if (index > 0) side.nested.add(here);
    }
    return placed;
  });

  const bringCopy = Effect.fnUntraced(function* (side: Side, version: Version) {
    if (side.copied.some(({ fingerprint }) => fingerprint === version.exported.fingerprint)) return;
    const title = `${String(version.exported.info.title)} (copy)`;
    const { threadId, rows } = yield* apply(side, version, { copy: { title } });
    side.copied.push(version.exported);
    // Both PCs may make this copy, and it is the same one: so it is the same version as well, one
    // that has nothing to do with those of the thread. What they count there may differ by now, and
    // a message in the copy would then look like one the other PC has already.
    if (rows > 0 || !side.versions.has(threadId)) yield* note(side, threadId, { copy: 1 });
    log.push(`${side.name} keeps a copy ${threadId}`);
  });

  const dispatch = (command: Parameters<Orchestrator.OrchestratorV2Shape["dispatch"]>[0]) =>
    Orchestrator.OrchestratorV2.use((orchestrator) => orchestrator.dispatch(command));
  const drop = Effect.fnUntraced(function* (side: Side, id: string) {
    const threadId = ThreadId.make(id);
    yield* dispatch({ type: "thread.delete", commandId: nextCommandId(), threadId });
    yield* effectsDone;
    // Its subagents go with it.
    for (const other of side.said.keys()) {
      if ((yield* projectionOf(ThreadId.make(other))).thread.deletedAt === null) continue;
      side.said.delete(other);
      side.dropped.add(other);
    }
  });

  /** The version here goes on as a copy, with the forks that show its turns. */
  const makeRoom = Effect.fnUntraced(function* (side: Side, id: string, theirs: Version) {
    const mine = side.versions.get(id)!;
    yield* bringCopy(side, mine);
    const kept = messageOf(theirs.exported);
    const own = messageOf(mine.exported);
    for (const [forkId, fork] of side.versions) {
      const shown = Object.entries(fork.exported.shown).filter(([runId]) => own.has(runId));
      if (shown.every(([runId, message]) => kept.get(runId) === message)) continue;
      yield* bringIn(side.pc, fork.exported, { base: fork.exported, sources: [mine.exported] });
      // The other PC may have it at an older copy of this version.
      const vector = { ...fork.vector, [side.name]: (fork.vector[side.name] ?? 0) + 1 };
      yield* note(side, forkId, vector);
      log.push(`${side.name} moves the fork ${forkId}`);
    }
    // Its side chats and subagents went into the copy too, and the other version has no place for
    // them: a side chat would show a turn that is gone.
    const only = [...mine.said.keys()].filter((own) => !theirs.exported.threadIds.includes(own));
    for (const nested of only) if (side.said.has(nested)) yield* drop(side, nested);
    if (only.length === 0) return;
    yield* note(side, id, mine.vector);
    log.push(`${side.name} has ${only.length} threads of ${id} only in the copy now`);
  });

  const replace = Effect.fnUntraced(function* (
    side: Side,
    id: string,
    theirs: Version,
    end?: VoidSyncImportStep,
  ) {
    const mine = side.versions.get(id);
    const onStep = (step: VoidSyncImportStep) => (step === end ? Effect.interrupt : Effect.void);
    const attempt = Effect.suspend(() =>
      apply(side, theirs, { base: side.versions.get(id)?.exported ?? null, onStep }),
    );
    const result = yield* attempt.pipe(
      Effect.catchIf(
        (error) => reasonOf(error) === "changed fork",
        () => Effect.andThen(makeRoom(side, id, theirs), attempt),
      ),
      Effect.exit,
    );
    if (Exit.isFailure(result)) {
      if (end === undefined) return yield* Effect.failCause(result.cause);
      // Cut off: all of it is here, or nothing.
      log.push(`${side.name} was cut off after "${end}"`);
      const now = yield* Effect.exit(takeOut(side, id));
      const fingerprint = Exit.isSuccess(now) ? now.value.fingerprint : undefined;
      if (["written", "sessions"].includes(end)) {
        // With threads below it that only one PC has it is another one.
        if (
          !drops &&
          Exit.isSuccess(now) &&
          now.value.threadIds.length === theirs.exported.threadIds.length
        ) {
          assert.equal(fingerprint, theirs.exported.fingerprint);
        }
        show(side, theirs);
      } else assert.equal(fingerprint, mine?.exported.fingerprint);
      return;
    }
    // With more in it than the other PC has, it is a version of this one.
    const own = result.value.onlyHere.length === 0 ? 0 : 1;
    yield* note(side, id, {
      ...theirs.vector,
      ...(own === 0 ? {} : { [side.name]: (theirs.vector[side.name] ?? 0) + 1 }),
    });
    const now = side.versions.get(id)!.exported;
    assert.equal(now.revision, result.value.revision);
    if (result.value.same) assert.equal(now.fingerprint, theirs.exported.fingerprint);
  });

  const fetchThread = Effect.fnUntraced(function* (
    side: Side,
    id: string,
    theirs: Version,
    end?: VoidSyncImportStep,
  ) {
    const mine = side.versions.get(id);
    if (mine === undefined) return yield* replace(side, id, theirs, end);
    if (covers(mine.vector, theirs.vector)) return;
    if (mine.exported.fingerprint === theirs.exported.fingerprint) {
      side.versions.set(id, { ...mine, vector: merged(mine.vector, theirs.vector) });
      return;
    }
    if (covers(theirs.vector, mine.vector)) return yield* replace(side, id, theirs, end);
    // Both went on. The thread stays the one of PC A on both, and that of PC B becomes the copy.
    log.push(`${side.name}: both went on with ${id}`);
    const vector = merged(mine.vector, theirs.vector);
    if (side.name === "a") {
      yield* bringCopy(side, theirs);
      side.versions.set(id, { ...side.versions.get(id)!, vector });
      return;
    }
    yield* makeRoom(side, id, theirs);
    yield* replace(side, id, { ...theirs, vector });
  });

  /** What is in the cloud from the other PC, sources before their forks. */
  const inOrder = (versions: ReadonlyMap<string, Version>) => {
    const ordered = new Map<string, Version>();
    const add = (id: string) => {
      const version = versions.get(id);
      if (version === undefined || ordered.has(id)) return;
      for (const need of version.exported.needs) add(need);
      ordered.set(id, version);
    };
    for (const id of versions.keys()) add(id);
    return ordered;
  };

  /** Where the user can write: not to a subagent, whose copy does not say what it is. */
  const ours = (side: Side) =>
    [...side.said.keys()].filter(
      (id) => !side.nested.has(id) || /^thread:random-.-side-\d+$/.test(id),
    );
  const say = (side: Side, id: string, more = "") => {
    const text = `Word ${texts.length} from ${side.name}.${more}`;
    texts.push(text);
    side.sent += 1;
    return text;
  };
  const send = (id: string, text: string) =>
    run(ThreadId.make(id), sendMessage(ThreadId.make(id), text)).pipe(Effect.tap(effectsDone));

  const actions: Record<
    string,
    (side: Side, other: Side) => Effect.Effect<unknown, unknown, Server>
  > = {
    start: (side) =>
      Effect.gen(function* () {
        const id = ThreadId.make(`thread:random-${side.name}-${(threads += 1)}`);
        const text = say(side, id);
        yield* run(id, createThread(id), sendMessage(id, text));
        yield* effectsDone;
        side.said.set(id, [text]);
      }),
    goOn: (side) =>
      Effect.gen(function* () {
        if (side.said.size === 0) return;
        const id = pick(ours(side));
        const before = side.said.get(id)!;
        // The recorded subagents have the same ids every time, so only one thread can have them.
        const agents = chance(0.2) && !texts.some((text) => text.endsWith(SUBAGENT_PROMPT));
        const text = say(side, id, agents ? ` ${SUBAGENT_PROMPT}` : "");
        yield* send(id, text);
        side.said.set(id, [...before, text]);
      }),
    fork: (side) =>
      Effect.gen(function* () {
        const sources = ours(side).filter((id) => !side.nested.has(id));
        if (sources.length === 0) return;
        const sourceId = pick(sources);
        const { runs } = yield* projectionOf(ThreadId.make(sourceId));
        const left = runs.filter(({ status }) => status !== "rolled_back");
        if (left.length === 0) return;
        const said = side.said.get(sourceId)!;
        const last = pick(left);
        const before = said.slice(0, said.length - left.length + left.indexOf(last) + 1);
        const sideChat = chance(0.4);
        const id = ThreadId.make(
          `thread:random-${side.name}-${sideChat ? "side" : "fork"}-${(threads += 1)}`,
        );
        const text = say(side, id);
        yield* run(
          id,
          {
            type: "thread.fork",
            createdBy: "user",
            creationSource: "web",
            commandId: nextCommandId(),
            sourceThreadId: ThreadId.make(sourceId),
            targetThreadId: id,
            sourcePoint: { type: "run", runId: last.id },
            title: `Fork ${threads}`,
            sideChat,
          },
          sendMessage(id, text),
        );
        yield* effectsDone;
        // A side chat shows only what was said in it.
        side.said.set(id, sideChat ? [text] : [...before, text]);
        if (sideChat) side.nested.add(id);
      }),
    rename: (side) =>
      Effect.gen(function* () {
        if (side.said.size === 0) return;
        const threadId = ThreadId.make(pick([...side.said.keys()]));
        const title = `Name ${log.length}`;
        yield* dispatch({
          type: "thread.metadata.update",
          commandId: nextCommandId(),
          threadId,
          title,
        });
      }),
    /** Takes the last turns of a thread back, which stay in its forks. */
    goBack: (side) =>
      Effect.gen(function* () {
        const roots = ours(side).filter((id) => !side.nested.has(id));
        if (roots.length === 0) return;
        const threadId = ThreadId.make(pick(roots));
        const { runs, checkpoints } = yield* projectionOf(threadId);
        const left = runs.filter(({ status }) => status !== "rolled_back");
        if (left.length < 2) return;
        const target = pick(left.slice(0, -1));
        const checkpoint = checkpoints.find(({ id }) => id === target.checkpointId);
        if (checkpoint === undefined) return;
        const said = side.said.get(threadId)!;
        const last = said.length - left.length + left.indexOf(target) + 1;
        yield* run(threadId, {
          type: "checkpoint.rollback",
          commandId: nextCommandId(),
          threadId,
          scopeId: checkpoint.scopeId,
          checkpointId: checkpoint.id,
          restoreFiles: false,
        });
        yield* effectsDone;
        const now = visible(yield* projectionOf(threadId));
        log.push(`${side.name} went back in ${threadId} to ${last}, shows ${now.length}`);
        side.said.set(threadId, said.slice(0, last));
      }),
    /** Deletes a side chat, which the other PC may still have. */
    drop: (side) =>
      Effect.gen(function* () {
        const chats = ours(side).filter((id) => side.nested.has(id));
        if (chats.length === 0) return;
        const before = new Map(side.said);
        yield* drop(side, pick(chats));
        for (const [id, said] of before) if (!side.said.has(id)) thrown.push(...said);
      }),
    save: (side) => save(side),
    fetch: (side, other) =>
      Effect.gen(function* () {
        yield* save(side);
        for (const [id, theirs] of inOrder(other.versions)) {
          const end = chance(0.15)
            ? pick(["checked", "files", "quiet", "written", "sessions"] as const)
            : undefined;
          yield* fetchThread(side, id, theirs, end);
          // What a later one needs is not here.
          if (end !== undefined) return;
        }
      }),
    /** The same version twice at the same moment, while the user writes in the thread. */
    race: (side, other) =>
      Effect.gen(function* () {
        yield* save(side);
        const open = [...inOrder(other.versions)].find(([id, theirs]) => {
          const mine = side.versions.get(id);
          return (
            mine !== undefined &&
            covers(theirs.vector, mine.vector) &&
            !covers(mine.vector, theirs.vector) &&
            mine.exported.fingerprint !== theirs.exported.fingerprint
          );
        });
        if (open === undefined) return;
        const [id, theirs] = open;
        const mine = side.versions.get(id)!;
        const text = say(side, id);
        const before = side.said.get(id)!;
        const one = Effect.exit(bringIn(side.pc, theirs.exported, { base: mine.exported }));
        const pause = Effect.sleep(`${pick([0, 5, 20, 40])} millis`);
        const [first, second] = yield* Effect.all(
          [one, one, Effect.andThen(pause, send(id, text))],
          { concurrency: "unbounded" },
        );
        const came = Exit.isSuccess(first) || Exit.isSuccess(second);
        log.push(`${side.name} wrote in ${id} meanwhile, ${came ? "after" : "before"} it came`);
        if (came) show(side, theirs);
        side.said.set(id, [...(came ? side.said.get(id)! : before), text]);
      }),
  };

  const check = Effect.fnUntraced(function* (side: Side, last: string) {
    for (const [id, said] of side.said) {
      const projection = yield* projectionOf(ThreadId.make(id));
      assert.deepEqual(visible(projection), said, `${side.name} ${id} after ${last}`);
      assert.isTrue(
        projection.runs.every(({ status }) => status === "completed" || status === "rolled_back"),
      );
    }
    yield* effectsDone;
    for (const id of side.said.keys()) {
      const { runs } = yield* projectionOf(ThreadId.make(id));
      const open = runs.filter(
        (entry) => entry.status === "completed" && entry.checkpointId === null,
      );
      if (!side.nested.has(id))
        assert.lengthOf(open, 0, `${side.name} ${id} checkpoint after ${last}`);
    }
    // Nothing that came in was started by itself.
    assert.lengthOf(side.pc.claude.prompts, side.sent, `${side.name} after ${last}`);
  });
  const stored = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly text: string }>`
      SELECT json_extract(payload_json, '$.text') AS text FROM ${sql(`${PROJECTION}messages`)}
    `;
    return rows.map(({ text }) => text);
  });
  return {
    drops,
    stored,
    thrown,
    a,
    b,
    log,
    texts,
    actions,
    check,
    save,
    fetchThread,
    inOrder,
    chance,
    pick,
  };
});

for (const seed of SEEDS) {
  it.live(
    `two PCs lose nothing, whatever happens in which order (seed ${seed})`,
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld(seed);
        const { drops, a, b, log, texts, actions, check, chance, pick } = world;
        let step = 0;
        // What led to a failure is the only way to understand it.
        yield* Effect.addFinalizer((exit) =>
          Exit.isFailure(exit) ? Effect.logError(log.join("\n")) : Effect.void,
        );
        const names = [
          "start",
          "goOn",
          "goOn",
          "goOn",
          "goOn",
          "fork",
          "rename",
          "goBack",
          "save",
          "fetch",
          "fetch",
          "fetch",
          "race",
          // Then the PCs do not have the same threads in the end.
          ...(drops ? ["drop"] : []),
        ];
        /** Both servers run for a while and then start again, which goes on with what was open. */
        const both = <E, R>(
          body: (
            on: (
              side: Side,
            ) => <A, E1, R1>(effect: Effect.Effect<A, E1, R1>) => Effect.Effect<A, E1, never>,
          ) => Effect.Effect<void, E, R>,
        ) =>
          onPc(
            a.pc,
            Effect.gen(function* () {
              const contextA = yield* Effect.context<never>();
              yield* onPc(
                b.pc,
                Effect.gen(function* () {
                  const contextB = yield* Effect.context<never>();
                  yield* body(
                    (side) => (effect) =>
                      Effect.provideContext(effect, (side === a ? contextA : contextB) as never),
                  );
                }),
                { recoverOnStartup: true },
              );
            }),
            { recoverOnStartup: true },
          );
        while (step < STEPS) {
          yield* both((on) =>
            Effect.gen(function* () {
              const until = Math.min(STEPS, step + 15);
              for (const side of [a, b]) yield* on(side)(check(side, "a restart"));
              for (; step < until; step += 1) {
                const [side, other] = chance(0.5) ? [a, b] : [b, a];
                const name = step === 0 ? "start" : pick(names);
                log.push(`${step} ${side.name} ${name}`);
                yield* on(side)(actions[name]!(side, other));
                yield* on(side)(check(side, `${step} ${name}`));
              }
            }),
          );
        }
        yield* both((on) =>
          Effect.gen(function* () {
            for (let round = 0; round < 4; round += 1) {
              for (const [side, other] of [
                [a, b],
                [b, a],
              ] as const) {
                yield* on(side)(world.save(side));
                for (const [id, theirs] of world.inOrder(other.versions)) {
                  yield* on(side)(world.fetchThread(side, id, theirs));
                }
              }
            }
            for (const side of [a, b]) {
              yield* on(side)(world.save(side));
              yield* on(side)(check(side, "all"));
              // Also what was taken back, which T3 Code only marks. What was said in a side chat
              // after the other PC deleted it is only where it is.
              const said = new Set(yield* on(side)(world.stored));
              if (drops) {
                for (const text of yield* on(side === a ? b : a)(world.stored)) said.add(text);
              }
              assert.deepEqual(
                texts.filter((text) => !said.has(text) && !world.thrown.includes(text)),
                [],
                `${side.name} lost`,
              );
            }
            const state = (side: Side) =>
              Object.fromEntries(
                [...side.versions]
                  .map(([id, { exported }]) => [id, exported.fingerprint] as const)
                  .toSorted(([one], [other]) => (one < other ? -1 : 1)),
              );
            const said = (side: Side, other: Side) =>
              [...side.said].filter(([id]) => !drops || other.said.has(id)).toSorted();
            if (!drops) assert.deepEqual(state(a), state(b));
            assert.deepEqual(said(a, b), said(b, a));
            const roots = (side: Side) => [...side.versions.keys()].toSorted();
            assert.deepEqual(roots(a), roots(b));
          }),
        );
        yield* Effect.logInfo(
          `seed ${seed}: ${texts.length} messages, ${a.said.size} threads, ${a.copied.length + b.copied.length} copies`,
        );
      }).pipe(Effect.provide(layerNode), Effect.scoped),
    600_000,
  );
}
