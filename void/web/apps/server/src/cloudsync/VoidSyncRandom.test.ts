/**
 * PCs that work on the same threads in a random order: they go on, also side by side, fork, open
 * side chats, go back, rename, delete, save and fetch, are cut off while they do, lose the
 * connection, stop, and restart. What decides is the engine of the extension itself, against the
 * bridge of real servers with a database each and one cloud between them: a folder they share, or
 * one on each PC that a sync client brings the files of the others into, late, in any order and
 * sometimes only in part.
 *
 * After every step each thread shows exactly what was said in it, and nothing that was said is
 * gone. A thread that another state took the place of has to be one that state goes on from, or it
 * is there as a copy. In the end all PCs have the same threads with every word, and have nothing
 * left to send each other.
 *
 * The seeds are fixed; VOID_SYNC_SEED and VOID_SYNC_STEPS try others. "3x9 late back" is seed 9
 * with three PCs, a cloud that comes late, and databases that are set back to a backup. The engine
 * is not a part of this folder: VOID_OVERLAY says where the folder `void` is, otherwise it is
 * looked for in `overlay` beside the checkout, where a build has it.
 */
import { assert, it } from "@effect/vitest";
import {
  type ChatAttachment,
  type OrchestrationV2ThreadProjection,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";

import { createAttachmentId } from "../attachmentStore.ts";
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
  PICTURE,
  PROJECTION,
  projectionOf,
  run,
  sendMessage,
  startBridge,
  SUBAGENT_PROMPT,
} from "./VoidSyncTestkit.ts";

/** With an even one side chats and threads are deleted as well. */
const SCENES = (process.env.VOID_SYNC_SEED ?? "7,8,3x9 late,66 back").split(",").map((name) => {
  const [, pcs, seed, more] = /^(?:(\d)x)?(\d+)(.*)$/.exec(name)!;
  return {
    name,
    pcs: Number(pcs ?? 2),
    seed: Number(seed),
    late: more!.includes("late"),
    back: more!.includes("back"),
  };
});
type Scene = (typeof SCENES)[number];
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
  readonly warnings: ReadonlyArray<{ readonly code: string }>;
}
interface Engine {
  readonly connect: (options: object) => Promise<unknown>;
  readonly save: () => Promise<Report>;
  readonly fetch: (options?: object) => Promise<Report>;
  readonly sync: () => Promise<Report>;
  readonly cancel: () => Promise<void>;
  readonly unfinished: () => { readonly kind: "save" | "fetch" | "sync" } | null;
  readonly close: () => Promise<void>;
}
type Remote = Record<string, (...args: ReadonlyArray<unknown>) => Promise<unknown>>;
interface Library {
  readonly openAccess: (access: unknown, signal: AbortSignal) => Remote;
  readonly cloudError: (code: string, message: string) => Error;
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
  const files = ["engine.mjs", "secrets.mjs", "remote.mjs"];
  return Object.assign({}, ...(await Promise.all(files.map(load)))) as Library;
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
  /** Where the cloud is on this PC. */
  readonly cloud: string;
  /**
   * Where the next run is cut off or stopped, counted in the places it can be. "database": after a
   * thread was written, and before the engine hears of it.
   */
  cut: { readonly how: "cut" | "stop" | "database"; left: number } | null;
  /** After how many calls the connection goes, for the rest of the run. */
  offline: number | null;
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

/**
 * What a sync client does between the folders of the PCs: what one of them writes or removes comes
 * to each other one later, in any order, and a file may be there only in part at first.
 */
const makeSyncClient = (folders: ReadonlyArray<string>, dice: ReturnType<typeof makeDice>) => {
  const at = (folder: string, file: string) => NodePath.join(folder, ...file.split("/"));
  /** What the client knows to be in each folder. */
  const known = new Map(folders.map((folder) => [folder, new Map<string, Buffer>()]));
  const waiting: Array<{ readonly to: string; readonly file: string; bytes: Buffer | null }> = [];
  const look = (folder: string) => {
    const before = known.get(folder)!;
    const now = new Map<string, Buffer>();
    const found = NodeFs.readdirSync(folder, { recursive: true, withFileTypes: true });
    for (const entry of found) {
      if (!entry.isFile() || entry.name.startsWith("~")) continue;
      const file = NodePath.join(entry.parentPath, entry.name);
      now.set(NodePath.relative(folder, file).replaceAll("\\", "/"), NodeFs.readFileSync(file));
    }
    for (const file of new Set([...before.keys(), ...now.keys()])) {
      const bytes = now.get(file) ?? null;
      if (bytes === null ? !before.has(file) : before.get(file)?.equals(bytes) === true) continue;
      for (const to of folders) {
        if (to === folder) continue;
        const old = waiting.findIndex((other) => other.to === to && other.file === file);
        if (old >= 0) waiting.splice(old, 1);
        waiting.push({ to, file, bytes });
      }
    }
    known.set(folder, now);
  };
  const put = (to: string, file: string, bytes: Buffer | null) => {
    if (bytes === null) {
      NodeFs.rmSync(at(to, file), { force: true });
      known.get(to)!.delete(file);
      return;
    }
    NodeFs.mkdirSync(NodePath.dirname(at(to, file)), { recursive: true });
    NodeFs.writeFileSync(at(to, file), bytes);
    known.get(to)!.set(file, bytes);
  };
  return {
    /** Brings some of what waits, or everything. */
    carry: (share = 1) => {
      folders.forEach(look);
      for (const item of waiting.splice(0)) {
        if (share === 1) put(item.to, item.file, item.bytes);
        else if (!dice.chance(share)) {
          waiting.push(item);
          if (item.bytes === null || !dice.chance(0.1)) continue;
          // Its beginning, or only the space for it.
          const part = Buffer.from(item.bytes);
          if (dice.chance(0.5)) part.fill(0);
          put(item.to, item.file, part.subarray(0, dice.below(part.length)));
        } else put(item.to, item.file, item.bytes);
      }
    },
  };
};

const makeWorld = Effect.fn("makeWorld")(function* (scene: Scene) {
  const { seed } = scene;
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
  /** What the user ever said in each thread. */
  const saidIn = new Map<string, Set<string>>();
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
  const clouds = yield* fs.makeTempDirectoryScoped({ prefix: "void-cloud-sync-" });
  /** What is in the picture of a message. */
  const pictures = new Map<string, Buffer>();
  let threads = 0;
  let copies = 0;
  let cuts = 0;

  const makeSide = Effect.fnUntraced(function* (name: string) {
    const pc = yield* makePc(`random-${seed}-${name}`);
    yield* onPc(pc, addProject(pc));
    const cloud = path.join(clouds, scene.late ? name : "all");
    yield* fs.makeDirectory(cloud, { recursive: true });
    return {
      name,
      pc,
      cloud,
      said: new Map(),
      dropped: new Set(),
      engine: undefined as never,
      cut: null,
      offline: null,
      sent: 0,
    } satisfies Side as Side;
  });
  const sides = yield* Effect.forEach(["a", "b", "c", "d"].slice(0, scene.pcs), makeSide);
  const client = makeSyncClient([...new Set(sides.map(({ cloud }) => cloud))], dice);
  const carry = (share?: number) => {
    if (scene.late) client.carry(share);
  };

  /** The engine as the app would start it, on the notes the last one left. */
  const startEngine = (side: Side, bridge: NonNullable<ReturnType<typeof bridgeHere>>) => {
    const { config, workspace, claude } = side.pc;
    const dir = path.join(config.baseDir, "cloud-sync");
    type Apply = typeof bridge.applyPackage;
    const applyPackage: Apply = (options) =>
      bridge.applyPackage({
        ...options,
        onStep: (step, result) => {
          if (step === "written" && side.cut?.how === "database" && side.cut.left-- <= 0) {
            // The next place where it can be cut off is where the engine hears that this failed.
            side.cut = { how: "cut", left: 0 };
            throw new CutOff("the database");
          }
          return options.onStep?.(step, result);
        },
      });
    return library.createEngine({
      dir,
      bridge: { ...bridge, applyPackage },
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
      openRemote: (access: unknown, signal: AbortSignal) => {
        const remote = library.openAccess(access, signal);
        const guarded =
          (name: string): Remote[string] =>
          async (...args) => {
            const isLast = side.offline === 0;
            if (side.offline !== null) side.offline -= 1;
            const gone = side.offline !== null && side.offline < 0;
            // The last one may still get through, and only its answer does not.
            if (!gone || (isLast && args.length > 1)) {
              const answer = await remote[name]!(...args);
              if (!gone) return answer;
            }
            throw library.cloudError("offline", "The connection is gone.");
          };
        return {
          ...Object.fromEntries(
            ["list", "read", "write", "create", "remove"].map((name) => [name, guarded(name)]),
          ),
          close: () => remote.close!(),
        };
      },
      at: (step: string) => {
        if (scene.late && chance(0.05)) carry(0.3);
        if (side.cut === null || side.cut.how === "database" || side.cut.left-- > 0) return;
        const { how } = side.cut;
        side.cut = null;
        cuts += 1;
        log.push(`${side.name} is ${how === "cut" ? "cut off" : "stopped"} at ${step}`);
        if (how === "cut") throw new CutOff(step);
        void side.engine.cancel();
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
        access: { kind: "folder", folder: side.cloud },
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
    // What was typed goes on from what the thread showed, also where that is a copy by now.
    for (const [id, { texts: shown }] of now) {
      if (typed === undefined || shown.at(-1) !== typed || states.has(key(shown))) continue;
      const before = shown.slice(0, -1);
      assert.isTrue(states.has(key(before)), `${label}: ${side.name} ${id} shows ${key(shown)}`);
      goesOn(before, shown);
    }
    for (const [id, { texts: shown }] of now) {
      const before = side.said.get(id)?.texts;
      if (before !== undefined && same(before, shown)) continue;
      const where = `${label}: ${side.name} ${id}`;
      assert.isFalse(side.dropped.has(id), `${where} came back`);
      const known = states.get(key(shown));
      assert.isDefined(known, `${where} shows ${key(shown)}, which it never was`);
      if (before !== undefined && !known!.has(key(before))) {
        const kept =
          elsewhere(id, before) || (typed !== undefined && elsewhere(id, [...before, typed]));
        assert.isTrue(kept, `${where} lost ${key(before)} and shows ${key(shown)}`);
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
  const LATER = [
    "busy",
    "changed",
    "source_missing",
    ...(scene.late ? ["waiting"] : []),
    ...(scene.back ? ["set_back"] : []),
  ];
  const complain = (side: Side, report: Report, mayEnd = false) => {
    if (!mayEnd || report.error !== "offline") {
      assert.include(
        mayEnd ? ["done", "cancelled"] : ["done"],
        report.end,
        `${side.name}: ${report.error}`,
      );
    }
    for (const { what, thread, reason, detail } of report.items) {
      log.push(`  ${side.name}: ${what} ${thread} ${reason ?? ""} ${detail ?? ""}`.trimEnd());
    }
    // That everything has come in the end is checked there.
    const odd = report.items.filter(
      ({ reason }) => reason !== undefined && !LATER.includes(reason),
    );
    assert.deepEqual(odd, []);
    const warnings = report.warnings.filter(
      ({ code }) => !(scene.late && code === "device_waiting"),
    );
    assert.deepEqual(warnings, []);
  };
  /** One run of the engine, often cut off somewhere, and then the PC starts it anew. */
  const work = Effect.fnUntraced(function* (
    side: Side,
    kind: "save" | "fetch" | "sync",
    label: string,
    meanwhile?: { readonly text?: string; readonly write: Effect.Effect<unknown, unknown, Server> },
  ) {
    yield* effectsDone;
    carry(0.6);
    const mayEnd = side.cut !== null || side.offline !== null;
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
    if (side.offline !== null && side.offline < 0) log.push(`${side.name} lost the connection`);
    side.offline = null;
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
    else complain(side, result as Report, mayEnd);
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
    saidIn.set(id, new Set([...(saidIn.get(id) ?? []), ...shown]));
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
      // Of one that was set back he throws away what it does not show as well.
      for (const text of [...shown, ...(scene.back ? (saidIn.get(other) ?? []) : [])])
        thrown.add(text);
    }
    // And the turns that were taken back.
    const after = yield* stored;
    for (const text of before) if (!after.has(text)) thrown.add(text);
  });

  const goOnIn = Effect.fnUntraced(function* (side: Side, id: string, more = "") {
    const before = side.said.get(id)!;
    const text = say(side, more);
    const attachments: Array<ChatAttachment> = [];
    if (chance(0.2)) {
      const picture = Buffer.concat([PICTURE, Buffer.from(text)]);
      const attachmentId = createAttachmentId(ThreadId.make(id))!;
      NodeFs.writeFileSync(
        path.join(side.pc.config.attachmentsDir, `${attachmentId}.png`),
        picture,
      );
      pictures.set(text, picture);
      attachments.push({
        type: "image",
        id: attachmentId,
        name: "picture.png",
        mimeType: "image/png",
        sizeBytes: picture.byteLength,
      });
    }
    const threadId = ThreadId.make(id);
    yield* run(threadId, sendMessage(threadId, text, { attachments })).pipe(
      Effect.tap(effectsDone),
    );
    yield* did(side, id, before.kind, [...before.texts, text]);
  });
  type On = (
    side: Side,
  ) => <A, E1, R1>(effect: Effect.Effect<A, E1, R1>) => Effect.Effect<A, E1, never>;
  const actions: Record<string, (side: Side, on: On) => Effect.Effect<unknown, unknown, Server>> = {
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
        // The recorded subagents have the same ids every time, so only one thread can have them.
        const agents = chance(0.2) && !texts.some((text) => text.endsWith(SUBAGENT_PROMPT));
        yield* goOnIn(side, id, agents ? ` ${SUBAGENT_PROMPT}` : "");
      }),
    /** All of them go on with the same thread. */
    clash: (side, on) =>
      Effect.gen(function* () {
        const open = ids(side, "thread").filter((id) =>
          sides.some((other) => other !== side && other.said.has(id)),
        );
        if (open.length === 0) return;
        const id = pick(open);
        for (const other of sides) {
          if (other.said.has(id)) yield* on(other)(goOnIn(other, id));
        }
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
        if (chance(0.4)) {
          const how = pick(["cut", "cut", "cut", "stop", "database"] as const);
          side.cut = { how, left: dice.below(how === "database" ? 4 : pick([8, 20, 45])) };
        } else if (chance(0.15)) side.offline = dice.below(40);
        return work(side, pick(["fetch", "sync", "sync"] as const), "fetch");
      }),
    /** Two engines at work at the same moment. */
    together: (side, on) =>
      Effect.gen(function* () {
        const other = pick(sides.filter((other) => other !== side));
        yield* work(side, "sync", "together", {
          write: on(other)(work(other, "sync", "together")),
        });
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
      const projection = yield* projectionOf(ThreadId.make(id));
      const { runs } = projection;
      for (const { item } of projection.visibleTurnItems) {
        if (item.type !== "user_message" || !pictures.has(item.text)) continue;
        const where = `${side.name} ${id}: the picture of ${item.text} after ${last}`;
        assert.lengthOf(item.attachments, 1, where);
        const file = path.join(side.pc.config.attachmentsDir, `${item.attachments[0]!.id}.png`);
        assert.isTrue(NodeFs.existsSync(file), where);
        assert.isTrue(NodeFs.readFileSync(file).equals(pictures.get(item.text)!), where);
      }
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
  /** The databases of a PC as they are now, to come back later. The server must not run. */
  const backUp = (side: Side) => {
    const files = ["", "-wal", "-shm"].map((end) => side.pc.config.dbPath + end);
    const kept = files.map((file) => (NodeFs.existsSync(file) ? NodeFs.readFileSync(file) : null));
    const said = new Map(side.said);
    const dropped = new Set(side.dropped);
    return () => {
      files.forEach((file, index) => {
        if (kept[index] === null) NodeFs.rmSync(file, { force: true });
        else NodeFs.writeFileSync(file, kept[index]!);
      });
      side.said = new Map(said);
      side.dropped.clear();
      for (const id of dropped) side.dropped.add(id);
      log.push(`${side.name} is set back`);
    };
  };
  return {
    drops,
    thrown,
    sides,
    carry,
    backUp,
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

for (const scene of SCENES) {
  it.live(
    `${scene.pcs} PCs lose nothing, whatever happens in which order (seed ${scene.name})`,
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld(scene);
        const { drops, sides, carry, log, texts, actions, check, chance, pick } = world;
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
          "clash",
          "together",
          // Then the PCs do not have the same threads in the end.
          ...(drops ? ["drop", "dropThread"] : []),
        ];
        type On = (
          side: Side,
        ) => <A, E1, R1>(effect: Effect.Effect<A, E1, R1>) => Effect.Effect<A, E1, never>;
        /** All servers run for a while and then start again, which goes on with what was open. */
        const together = <E>(
          body: (on: On) => Effect.Effect<void, E, FileSystem.FileSystem | Path.Path>,
        ) => {
          const contexts = new Map<Side, unknown>();
          const startFrom = (index: number): Effect.Effect<void, unknown, never> => {
            const side = sides[index];
            if (side === undefined) {
              return body(
                (one) => (effect) => Effect.provideContext(effect, contexts.get(one) as never),
              ) as Effect.Effect<void, unknown, never>;
            }
            return onPc(
              side.pc,
              Effect.gen(function* () {
                yield* world.start(side);
                contexts.set(side, yield* Effect.context<never>());
                yield* startFrom(index + 1);
              }).pipe(Effect.scoped),
              { recoverOnStartup: true },
            ) as Effect.Effect<void, unknown, never>;
          };
          return startFrom(0);
        };
        yield* together(() =>
          Effect.forEach(sides, (side) =>
            // The first one makes the vault, and it has to be there for the others.
            Effect.tap(world.join(side), () => Effect.sync(() => carry())),
          ).pipe(Effect.asVoid),
        );
        const backups: Array<() => void> = [];
        while (step < STEPS) {
          yield* together((on) =>
            Effect.gen(function* () {
              const until = Math.min(STEPS, step + 15);
              for (const side of sides) yield* on(side)(check(side, "a restart"));
              for (; step < until; step += 1) {
                const side = pick(sides);
                const name = step === 0 ? "start" : pick(names);
                log.push(`${step} ${side.name} ${name}`);
                yield* on(side)(actions[name]!(side, on));
                for (const one of sides) yield* on(one)(check(one, `${step} ${name}`));
              }
              // What was never in the cloud is gone with the database, and nobody could bring it back.
              if (scene.back)
                for (const one of sides) yield* on(one)(world.work(one, "sync", "backup"));
            }),
          );
          if (!scene.back) continue;
          if (backups.length > 0 && chance(0.5)) pick(backups)();
          backups.push(...sides.map(world.backUp));
        }
        yield* together((on) =>
          Effect.gen(function* () {
            for (let round = 0; round < 3 + sides.length; round += 1) {
              log.push(`round ${round}`);
              for (const side of sides) {
                carry();
                yield* on(side)(world.work(side, "sync", "the end"));
                carry();
              }
            }
            for (const side of sides) yield* on(side)(check(side, "all"));
            const all = yield* Effect.forEach(sides, (side) => on(side)(stored));
            // Also what was taken back, which T3 Code only marks. What was said in a thread after
            // another PC deleted it is only where it is.
            const lost = (said: ReadonlySet<string>) =>
              texts.filter((text) => !said.has(text) && !world.thrown.has(text));
            if (drops) assert.deepEqual(lost(new Set(all.flatMap((said) => [...said]))), []);
            else for (const said of all) assert.deepEqual(lost(said), []);

            const shared = (side: Side, other: Side) =>
              [...side.said]
                .filter(([id]) => !drops || other.said.has(id))
                .map(([id, { texts: shown }]) => [id, shown] as const)
                .toSorted(([one], [other]) => (one < other ? -1 : 1));
            const state = Effect.fnUntraced(function* (side: Side) {
              const found: Record<string, string> = {};
              for (const [id, { kind }] of [...side.said].toSorted()) {
                if (kind !== "thread") continue;
                const { fingerprint } = yield* exportThread(ThreadId.make(id), foldersOf(side.pc));
                found[id] = fingerprint;
              }
              return found;
            });
            for (const side of sides) {
              for (const other of sides) {
                if (side === other) continue;
                assert.deepEqual(shared(side, other), shared(other, side));
                const missing = [...side.said].filter(
                  ([id, { kind }]) =>
                    !other.said.has(id) &&
                    !other.dropped.has(id) &&
                    // Those of a thread that one of them does not have in this version.
                    (!drops || kind === "thread"),
                );
                assert.deepEqual(missing, [], `${other.name} does not have, but ${side.name} does`);
              }
              if (!drops)
                assert.deepEqual(
                  yield* on(side)(state(side)),
                  yield* on(sides[0]!)(state(sides[0]!)),
                );
            }
            // PCs that go on sending each other states would never be done.
            for (const side of sides) {
              const before = NodeFs.readdirSync(side.cloud, { recursive: true }).toSorted();
              const { items } = yield* Effect.promise(() => side.engine.sync());
              assert.deepEqual(items, [], `${side.name} still has something to do`);
              const after = NodeFs.readdirSync(side.cloud, { recursive: true }).toSorted();
              assert.deepEqual(after, before, `${side.name} still has something to say`);
            }
          }),
        );
        const { copies, cuts } = world.counts();
        if (process.env.VOID_SYNC_LOG) yield* Effect.logInfo(log.join("\n"));
        yield* Effect.logInfo(
          `seed ${scene.name}: ${texts.length} messages, ${sides[0]!.said.size} threads, ${copies} copies, ${cuts} cuts`,
        );
      }).pipe(Effect.provide(layerNode), Effect.scoped),
    600_000,
  );
}
