/**
 * Two PCs that work on the same threads in a random order: they go on, fork, open side chats, go
 * back, rename, delete, save and fetch, are cut off while they do, and restart. What decides is the
 * engine of the extension itself, against the bridge of two real servers with a database each and
 * one cloud folder between them.
 *
 * After every step each thread shows exactly what was said in it, and nothing that was said is
 * gone. A thread that another state took the place of has to be one that state goes on from, or it
 * is there as a copy. In the end both PCs have the same threads with every word, and have nothing
 * left to send each other.
 *
 * The seed is fixed; VOID_SYNC_SEED and VOID_SYNC_STEPS try others. The engine is not a part of
 * this folder: VOID_OVERLAY says where the folder `void` is, otherwise it is looked for in
 * `overlay` beside the checkout, where a build has it.
 */
import { assert, it } from "@effect/vitest";
import { type OrchestrationV2ThreadProjection, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import {
  addProject,
  bridgeHere,
  type ClaudePc,
  createThread,
  effectsDone,
  exportThread,
  foldersOf,
  json,
  layerNode,
  makePc,
  nextCommandId,
  onPc,
  PROJECTION,
  projectionOf,
  run,
  sendMessage,
  startBridge,
  SUBAGENT_PROMPT,
} from "./VoidSyncTestkit.ts";

/** With an even one side chats and threads are deleted as well. */
const SEEDS = (process.env.VOID_SYNC_SEED ?? "7,8").split(",").map(Number);
const STEPS = Number(process.env.VOID_SYNC_STEPS ?? 45);
const OVERLAY = process.env.VOID_OVERLAY ?? NodePath.resolve("../../../overlay/void");
const PASSWORD = "an invented password";

interface Report {
  readonly end: string;
  readonly error: string | null;
  readonly items: ReadonlyArray<{
    readonly what: string;
    readonly thread: string;
    readonly reason?: string;
    readonly detail?: string | null;
  }>;
  readonly warnings: ReadonlyArray<unknown>;
}
interface Engine {
  readonly connect: (options: object) => Promise<unknown>;
  readonly save: () => Promise<Report>;
  readonly fetch: (options?: object) => Promise<Report>;
  readonly sync: () => Promise<Report>;
  readonly unfinished: () => { readonly kind: "save" | "fetch" | "sync" } | null;
  readonly close: () => Promise<void>;
}
interface Library {
  readonly createEngine: (options: object) => Engine;
  readonly createSecrets: (options: object) => unknown;
}
const loadLibrary = Effect.promise(async (): Promise<Library> => {
  const load = (name: string) =>
    import(
      /* @vite-ignore */ NodeUrl.pathToFileURL(
        NodePath.join(OVERLAY, "features/cloud-sync/lib", name),
      ).href
    ) as Promise<Record<string, unknown>>;
  const [engine, secrets] = [await load("engine.mjs"), await load("secrets.mjs")];
  return { ...engine, ...secrets } as unknown as Library;
});
/** Stands in for the protection of Windows, which is not what this is about. */
const store = {
  name: "test",
  protect: async (plain: Buffer) => Buffer.from(plain).reverse(),
  unprotect: async (sealed: Buffer) => Buffer.from(sealed).reverse(),
};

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
    below: (limit: number) => Math.floor(next() * limit),
  };
};

type Kind = "thread" | "side chat" | "subagent";
interface Shown {
  readonly kind: Kind;
  /** Every message of the user it shows, in order. */
  readonly texts: ReadonlyArray<string>;
}
interface Side {
  readonly name: string;
  readonly pc: ClaudePc;
  /** What each thread shows on this PC now. */
  said: Map<string, Shown>;
  /** What the user deleted here. It does not come back by itself. */
  readonly dropped: Set<string>;
  engine: Engine;
  /** Where the next run is cut off, counted in the places it can be. */
  cut: number | null;
  sent: number;
}

type Server = FileSystem.FileSystem | Orchestrator.OrchestratorV2 | Path.Path | SqlClient.SqlClient;

class CutOff extends Error {}

const visible = (projection: OrchestrationV2ThreadProjection) =>
  projection.visibleTurnItems.flatMap(({ item }) =>
    item.type === "user_message" ? [item.text] : [],
  );
const same = (one: ReadonlyArray<string>, other: ReadonlyArray<string>) =>
  one.length === other.length && one.every((text, index) => text === other[index]);

/** The numbers of the words, for the log. */
const brief = (texts: ReadonlyArray<string>) => texts.map((text) => text.split(" ")[1]).join(" ");

/** Every thread there is on this PC, as the user would see it. */
const lookAround = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly id: string; readonly payload: string }>`
    SELECT thread_id AS id, payload_json AS payload FROM ${sql(`${PROJECTION}threads`)}
    WHERE deleted_at IS NULL ORDER BY rowid
  `;
  const now = new Map<string, Shown>();
  for (const { id, payload } of rows) {
    const { lineage } = json(payload) as {
      lineage?: { relationshipToParent?: string; sideChat?: boolean };
    };
    const kind: Kind =
      lineage?.relationshipToParent === "subagent"
        ? "subagent"
        : lineage?.sideChat === true
          ? "side chat"
          : "thread";
    now.set(id, { kind, texts: visible(yield* projectionOf(ThreadId.make(id))) });
  }
  return now;
});
const stored = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly text: string }>`
    SELECT json_extract(payload_json, '$.text') AS text FROM ${sql(`${PROJECTION}messages`)}
  `;
  return new Set(rows.map(({ text }) => text));
});

const makeWorld = Effect.fn("makeWorld")(function* (seed: number) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const library = yield* loadLibrary;
  const dice = makeDice(seed);
  const { chance, pick } = dice;
  const log: Array<string> = [];
  const drops = seed % 2 === 0;
  const texts: Array<string> = [];
  /** What was said in what the user deleted, on either PC. */
  const thrown = new Set<string>();
  /** Every state a thread ever had on one of the PCs, with all states it goes on from. */
  const states = new Map<string, Set<string>>();
  const key = (shown: ReadonlyArray<string>) => JSON.stringify(shown);
  const goesOn = (
    before: ReadonlyArray<string> | undefined,
    now: ReadonlyArray<string>,
  ): ReadonlyArray<string> => {
    const known = states.get(key(now)) ?? new Set([key(now)]);
    for (const state of before === undefined ? [] : (states.get(key(before)) ?? [])) {
      known.add(state);
    }
    states.set(key(now), known);
    return now;
  };
  const cloud = yield* fs.makeTempDirectoryScoped({ prefix: "void-cloud-sync-" });
  let threads = 0;
  let copies = 0;
  let cuts = 0;

  const makeSide = Effect.fnUntraced(function* (name: string) {
    const pc = yield* makePc(`random-${seed}-${name}`);
    yield* onPc(pc, addProject(pc));
    return {
      name,
      pc,
      said: new Map(),
      dropped: new Set(),
      engine: undefined as never,
      cut: null,
      sent: 0,
    } satisfies Side as Side;
  });
  const a = yield* makeSide("a");
  const b = yield* makeSide("b");

  /** The engine as the app would start it, on the notes the last one left. */
  const startEngine = (side: Side, bridge: NonNullable<ReturnType<typeof bridgeHere>>) => {
    const { config, workspace, claude } = side.pc;
    const dir = path.join(config.baseDir, "cloud-sync");
    return library.createEngine({
      dir,
      bridge,
      host: () => ({
        attachments: config.attachmentsDir,
        scratchRoot: path.join(config.baseDir, "scratch"),
        projectsRoot: path.dirname(workspace),
        accounts: [
          {
            id: "claudeAgent",
            driver: "claudeAgent",
            // The folder that holds `projects`, three above a session's file.
            configDir: path.resolve(claude.sessionFile(workspace, "any"), "../../.."),
          },
        ],
      }),
      secrets: library.createSecrets({ dir, platform: "test", store }),
      patience: { pause: 1 },
      at: (step: string) => {
        if (side.cut === null || side.cut-- > 0) return;
        side.cut = null;
        cuts += 1;
        log.push(`${side.name} is cut off at ${step}`);
        throw new CutOff(step);
      },
    });
  };
  const bridges = new Map<Side, NonNullable<ReturnType<typeof bridgeHere>>>();
  /** Starts the bridge of the server this runs in, and an engine on it. */
  const start = Effect.fnUntraced(function* (side: Side) {
    yield* startBridge(side.pc);
    const bridge = bridgeHere()!;
    bridges.set(side, bridge);
    side.engine = yield* Effect.acquireRelease(
      Effect.sync(() => startEngine(side, bridge)),
      () => Effect.promise(() => side.engine.close()),
    );
  });
  const join = (side: Side) =>
    Effect.promise(() =>
      side.engine.connect({
        access: { kind: "folder", folder: cloud },
        password: PASSWORD,
        deviceName: side.name,
      }),
    );

  /**
   * What came in has to be a state somebody made, and what it took the place of has to be a part of
   * it or be here somewhere else. `typed` was written while it came.
   */
  const arrive = Effect.fnUntraced(function* (side: Side, label: string, typed?: string) {
    const now = yield* lookAround;
    // Also in a copy that the other PC has already gone on with.
    const elsewhere = (id: string, shown: ReadonlyArray<string>) =>
      [...now].some(
        ([other, { texts }]) => other !== id && states.get(key(texts))?.has(key(shown)) === true,
      );
    for (const [id, { texts: shown }] of now) {
      const before = side.said.get(id)?.texts;
      if (before !== undefined && same(before, shown)) continue;
      const where = `${label}: ${side.name} ${id}`;
      assert.isFalse(side.dropped.has(id), `${where} came back`);
      if (typed !== undefined && shown.at(-1) === typed && !states.has(key(shown))) {
        assert.isTrue(states.has(key(shown.slice(0, -1))), `${where} was never like that`);
        goesOn(shown.slice(0, -1), shown);
      }
      const known = states.get(key(shown));
      assert.isDefined(known, `${where} shows ${key(shown)}, which it never was`);
      if (before !== undefined && !known!.has(key(before))) {
        const kept =
          elsewhere(id, before) || (typed !== undefined && elsewhere(id, [...before, typed]));
        assert.isTrue(kept, `${where} lost ${key(before)}`);
      }
      if (before === undefined && id.startsWith("thread:cloud-sync:")) copies += 1;
    }
    // The threads below one that went on elsewhere are in its copy.
    for (const [id, { texts: shown }] of side.said) {
      if (now.has(id)) continue;
      assert.isTrue(elsewhere(id, shown), `${label}: ${side.name} ${id} is gone: ${key(shown)}`);
    }
    if (typed !== undefined) {
      const kept = [...now.values()].some(({ texts }) => texts.includes(typed));
      assert.isTrue(kept, `${label}: ${side.name} lost ${typed}`);
    }
    for (const [id, { texts: shown }] of now) {
      if (same(side.said.get(id)?.texts ?? [], shown)) continue;
      log.push(`  ${side.name} now has ${id}: ${brief(shown)}`);
    }
    side.said = now;
  });

  /** What was left out because the user was writing, and what waits for it. */
  const LATER = ["busy", "changed", "source_missing"];
  const complain = (side: Side, report: Report) => {
    assert.equal(report.end, "done", `${side.name}: ${report.error}`);
    for (const { what, thread, reason, detail } of report.items) {
      log.push(`  ${side.name}: ${what} ${thread} ${reason ?? ""} ${detail ?? ""}`.trimEnd());
    }
    // That everything has come in the end is checked there.
    const odd = report.items.filter(
      ({ reason }) => reason !== undefined && !LATER.includes(reason),
    );
    assert.deepEqual(odd, []);
    assert.deepEqual(report.warnings, []);
  };
  /** One run of the engine, often cut off somewhere, and then the PC starts it anew. */
  const work = Effect.fnUntraced(function* (
    side: Side,
    kind: "save" | "fetch" | "sync",
    label: string,
    meanwhile?: { readonly text: string; readonly write: Effect.Effect<unknown, unknown, Server> },
  ) {
    yield* effectsDone;
    const before = yield* stored;
    const engineRun = Effect.promise(() =>
      side.engine[kind]().then(
        (report) => report,
        (error: unknown) => error,
      ),
    );
    const [result] = yield* Effect.all([engineRun, meanwhile?.write ?? Effect.void], {
      concurrency: "unbounded",
    });
    side.cut = null;
    if (result instanceof CutOff) {
      yield* Effect.promise(() => side.engine.close());
      side.engine = startEngine(side, bridges.get(side)!);
      assert.equal(side.engine.unfinished()?.kind, kind);
      // A deleted thread may be here for a moment, until the fork that needs it shows its turns.
      if ([...(yield* lookAround).keys()].some((id) => side.dropped.has(id))) {
        log.push("  again, because of a deleted thread");
        complain(side, yield* Effect.promise(() => side.engine[kind]()));
      }
    } else if (result instanceof Error) throw result;
    else complain(side, result as Report);
    yield* effectsDone;
    yield* arrive(side, label, meanwhile?.text);
    const after = yield* stored;
    const lost = [...before].filter((text) => !after.has(text) && !thrown.has(text));
    // What an agent wrote to its subagents and its own answers have no name here.
    assert.deepEqual(
      lost.filter((text) => texts.includes(text)),
      [],
      `${label}: ${side.name} lost`,
    );
  });

  const dispatch = (command: Parameters<Orchestrator.OrchestratorV2Shape["dispatch"]>[0]) =>
    Orchestrator.OrchestratorV2.use((orchestrator) => orchestrator.dispatch(command));
  const ids = (side: Side, ...kinds: ReadonlyArray<Kind>) =>
    [...side.said].flatMap(([id, { kind }]) => (kinds.includes(kind) ? [id] : []));
  const say = (side: Side, more = "") => {
    const text = `Word ${texts.length} from ${side.name}.${more}`;
    texts.push(text);
    side.sent += 1;
    return text;
  };
  const send = (id: string, text: string) =>
    run(ThreadId.make(id), sendMessage(ThreadId.make(id), text)).pipe(Effect.tap(effectsDone));
  /** What the user did himself: exactly this is what the thread shows now. */
  const did = Effect.fnUntraced(function* (
    side: Side,
    id: string,
    kind: Kind,
    shown: ReadonlyArray<string>,
  ) {
    goesOn(side.said.get(id)?.texts, shown);
    side.said.set(id, { kind, texts: shown });
    log.push(`  ${side.name} made ${id}: ${brief(shown)}`);
    // An agent wrote to its subagents, and nobody ever will again.
    for (const [other, state] of yield* lookAround) {
      if (side.said.has(other) || state.kind !== "subagent") continue;
      goesOn(undefined, state.texts);
      side.said.set(other, state);
    }
  });

  const remove = Effect.fnUntraced(function* (side: Side, id: string) {
    const threadId = ThreadId.make(id);
    const before = yield* stored;
    log.push(`  ${side.name} deletes ${id}`);
    yield* dispatch({ type: "thread.delete", commandId: nextCommandId(), threadId });
    yield* effectsDone;
    // Its subagents and side chats go with it.
    const now = yield* lookAround;
    for (const [other, { texts: shown }] of side.said) {
      if (now.has(other)) continue;
      side.said.delete(other);
      side.dropped.add(other);
      for (const text of shown) thrown.add(text);
    }
    // And the turns that were taken back.
    const after = yield* stored;
    for (const text of before) if (!after.has(text)) thrown.add(text);
  });

  const actions: Record<string, (side: Side) => Effect.Effect<unknown, unknown, Server>> = {
    start: (side) =>
      Effect.gen(function* () {
        const id = ThreadId.make(`thread:random-${side.name}-${(threads += 1)}`);
        const text = say(side);
        yield* run(id, createThread(id), sendMessage(id, text));
        yield* effectsDone;
        yield* did(side, id, "thread", [text]);
      }),
    goOn: (side) =>
      Effect.gen(function* () {
        // Not to a subagent: only its agent writes to it.
        const open = ids(side, "thread", "side chat");
        if (open.length === 0) return;
        const id = pick(open);
        const before = side.said.get(id)!;
        // The recorded subagents have the same ids every time, so only one thread can have them.
        const agents = chance(0.2) && !texts.some((text) => text.endsWith(SUBAGENT_PROMPT));
        const text = say(side, agents ? ` ${SUBAGENT_PROMPT}` : "");
        yield* send(id, text);
        yield* did(side, id, before.kind, [...before.texts, text]);
      }),
    fork: (side) =>
      Effect.gen(function* () {
        const sources = ids(side, "thread");
        if (sources.length === 0) return;
        const sourceId = pick(sources);
        const { runs } = yield* projectionOf(ThreadId.make(sourceId));
        const left = runs.filter(({ status }) => status !== "rolled_back");
        if (left.length === 0) return;
        const said = side.said.get(sourceId)!.texts;
        const last = pick(left);
        const before = said.slice(0, said.length - left.length + left.indexOf(last) + 1);
        const sideChat = chance(0.4);
        const id = ThreadId.make(
          `thread:random-${side.name}-${sideChat ? "side" : "fork"}-${(threads += 1)}`,
        );
        const text = say(side);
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
        if (sideChat) yield* did(side, id, "side chat", [text]);
        else yield* did(side, id, "thread", [...before, text]);
      }),
    rename: (side) =>
      Effect.gen(function* () {
        if (side.said.size === 0) return;
        yield* dispatch({
          type: "thread.metadata.update",
          commandId: nextCommandId(),
          threadId: ThreadId.make(pick([...side.said.keys()])),
          title: `Name ${log.length}`,
        });
      }),
    /** Takes the last turns of a thread back, which stay in its forks. */
    goBack: (side) =>
      Effect.gen(function* () {
        const roots = ids(side, "thread");
        if (roots.length === 0) return;
        const threadId = ThreadId.make(pick(roots));
        const { runs, checkpoints } = yield* projectionOf(threadId);
        const left = runs.filter(({ status }) => status !== "rolled_back");
        if (left.length < 2) return;
        const target = pick(left.slice(0, -1));
        const checkpoint = checkpoints.find(({ id }) => id === target.checkpointId);
        if (checkpoint === undefined) return;
        const said = side.said.get(threadId)!.texts;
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
        const shown = said.slice(0, last);
        yield* did(side, threadId, "thread", shown);
      }),
    /** Deletes a side chat, which the other PC may still have. */
    drop: (side) =>
      Effect.gen(function* () {
        const chats = ids(side, "side chat");
        if (chats.length > 0) yield* remove(side, pick(chats));
      }),
    /** Deletes a whole thread. Its forks still show its turns. */
    dropThread: (side) =>
      Effect.gen(function* () {
        const roots = ids(side, "thread");
        if (roots.length > 2) yield* remove(side, pick(roots));
      }),
    save: (side) => work(side, "save", "save"),
    fetch: (side) =>
      Effect.suspend(() => {
        if (chance(0.4)) side.cut = dice.below(45);
        return work(side, pick(["fetch", "sync", "sync"] as const), "fetch");
      }),
    /** The engine at work while the user writes in a thread. */
    race: (side) =>
      Effect.gen(function* () {
        const open = ids(side, "thread");
        if (open.length === 0) return;
        const id = pick(open);
        const text = say(side);
        const pause = pick([0, 20, 60, 150, 300]);
        const write = Effect.andThen(Effect.sleep(`${pause} millis`), send(id, text));
        yield* work(side, "sync", "race", { text, write });
        log.push(`  ${side.name} wrote in ${id} meanwhile`);
      }),
  };

  const check = Effect.fnUntraced(function* (side: Side, last: string) {
    const now = yield* lookAround;
    const shown = (all: ReadonlyMap<string, Shown>) =>
      Object.fromEntries([...all].map(([id, { texts }]) => [id, texts]));
    assert.deepEqual(shown(now), shown(side.said), `${side.name} after ${last}`);
    for (const [id, { kind }] of side.said) {
      const { runs } = yield* projectionOf(ThreadId.make(id));
      assert.isTrue(
        runs.every(({ status }) => status === "completed" || status === "rolled_back"),
        `${side.name} ${id} after ${last}`,
      );
      if (kind !== "thread") continue;
      const open = runs.filter(
        ({ status, checkpointId }) => status === "completed" && checkpointId === null,
      );
      assert.lengthOf(open, 0, `${side.name} ${id} checkpoint after ${last}`);
    }
    // Nothing that came in was started by itself.
    assert.lengthOf(side.pc.claude.prompts, side.sent, `${side.name} after ${last}`);
  });
  return {
    drops,
    thrown,
    a,
    b,
    log,
    texts,
    actions,
    start,
    join,
    work,
    check,
    chance,
    pick,
    counts: () => ({ copies, cuts }),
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
          ...(drops ? ["drop", "dropThread"] : []),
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
              yield* world.start(a);
              const contextA = yield* Effect.context<never>();
              yield* onPc(
                b.pc,
                Effect.gen(function* () {
                  yield* world.start(b);
                  const contextB = yield* Effect.context<never>();
                  yield* body(
                    (side) => (effect) =>
                      Effect.provideContext(effect, (side === a ? contextA : contextB) as never),
                  );
                }).pipe(Effect.scoped),
                { recoverOnStartup: true },
              );
            }).pipe(Effect.scoped),
            { recoverOnStartup: true },
          );
        yield* both(() => Effect.andThen(world.join(a), world.join(b)));
        while (step < STEPS) {
          yield* both((on) =>
            Effect.gen(function* () {
              const until = Math.min(STEPS, step + 15);
              for (const side of [a, b]) yield* on(side)(check(side, "a restart"));
              for (; step < until; step += 1) {
                const side = chance(0.5) ? a : b;
                const name = step === 0 ? "start" : pick(names);
                log.push(`${step} ${side.name} ${name}`);
                yield* on(side)(actions[name]!(side));
                yield* on(side)(check(side, `${step} ${name}`));
              }
            }),
          );
        }
        yield* both((on) =>
          Effect.gen(function* () {
            for (let round = 0; round < 4; round += 1) {
              log.push(`round ${round}`);
              for (const side of [a, b]) yield* on(side)(world.work(side, "sync", "the end"));
            }
            for (const side of [a, b]) yield* on(side)(check(side, "all"));
            const all = { a: new Set<string>(), b: new Set<string>() };
            for (const side of [a, b]) all[side === a ? "a" : "b"] = yield* on(side)(stored);
            // Also what was taken back, which T3 Code only marks. What was said in a thread after
            // the other PC deleted it is only where it is.
            const lost = (said: ReadonlySet<string>) =>
              texts.filter((text) => !said.has(text) && !world.thrown.has(text));
            if (drops) assert.deepEqual(lost(new Set([...all.a, ...all.b])), []);
            else for (const said of [all.a, all.b]) assert.deepEqual(lost(said), []);

            const shared = (side: Side, other: Side) =>
              [...side.said]
                .filter(([id]) => !drops || other.said.has(id))
                .map(([id, { texts: shown }]) => [id, shown] as const)
                .toSorted(([one], [other]) => (one < other ? -1 : 1));
            assert.deepEqual(shared(a, b), shared(b, a));
            for (const [side, other] of [
              [a, b],
              [b, a],
            ] as const) {
              const missing = [...side.said.keys()].filter(
                (id) => !other.said.has(id) && !other.dropped.has(id),
              );
              if (!drops) assert.deepEqual(missing, [], `${other.name} does not have`);
            }
            if (!drops) {
              const state = Effect.fnUntraced(function* (side: Side) {
                const found: Record<string, string> = {};
                for (const [id, { kind }] of [...side.said].toSorted()) {
                  if (kind !== "thread") continue;
                  const { fingerprint } = yield* exportThread(
                    ThreadId.make(id),
                    foldersOf(side.pc),
                  );
                  found[id] = fingerprint;
                }
                return found;
              });
              assert.deepEqual(yield* on(a)(state(a)), yield* on(b)(state(b)));
            }
            // Two PCs that go on sending each other states would never be done.
            for (const side of [a, b]) {
              const { items } = yield* Effect.promise(() => side.engine.sync());
              assert.deepEqual(items, [], `${side.name} still has something to do`);
            }
          }),
        );
        const { copies, cuts } = world.counts();
        if (process.env.VOID_SYNC_LOG) yield* Effect.logInfo(log.join("\n"));
        yield* Effect.logInfo(
          `seed ${seed}: ${texts.length} messages, ${a.said.size} threads, ${copies} copies, ${cuts} cuts`,
        );
      }).pipe(Effect.provide(layerNode), Effect.scoped),
    600_000,
  );
}
