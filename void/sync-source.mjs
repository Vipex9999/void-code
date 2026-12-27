// Void Code: Cloud Sync in the server and what the window knows of it. Read by apply-source.mjs, which calls it with its edit(). The logic is ours
// (void/web/apps/server/src/cloudsync); T3 Code's files only call it. None of them reads or writes anything: as long as
// nobody uses Cloud Sync, the server does exactly what it did.
//
// The anchors stand apart from the lines the backports of void/backports change (54543, 54670 and 55735).
export function applySync(edit) {
  // The bridge for the extension, which runs in the server's own process. No new way in from outside.
  edit('apps/server/src/orchestration-v2/runtimeLayer.ts',
    ['import * as ProjectService from "../project/ProjectService.ts";\n',
      'import * as VoidSyncBridge from "../cloudsync/VoidSyncBridge.ts";\nimport * as ProjectService from "../project/ProjectService.ts";\n'],
    ['const layerWorkflowsProvided = WorkflowRuntime.layer.pipe(\n',
      `// Void Code: what the Cloud Sync extension asks of the server.
const layerVoidSyncBridgeProvided = VoidSyncBridge.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerEventSink,
      layerOrchestratorProvided,
      layerProviderSessionManagerProvided,
      ThreadCommandExecutor.layer,
      ThreadViewers.layer,
    ).pipe(Layer.provideMerge(layerProjectService)),
  ),
);
const layerWorkflowsProvided = WorkflowRuntime.layer.pipe(
`],
    ['  layerThreadLaunchProvided,\n  layerThreadImportProvided,\n', '  layerThreadLaunchProvided,\n  layerThreadImportProvided,\n  layerVoidSyncBridgeProvided,\n'])

  // Cloud Sync brings nothing in before the server takes commands.
  edit('apps/server/src/serverRuntimeStartup.ts',
    ['import * as ServerConfig from "./config.ts";\n', 'import { voidSyncServerReady } from "./cloudsync/VoidSyncReady.ts";\nimport * as ServerConfig from "./config.ts";\n'],
    ['    yield* commandGate.signalCommandReady;\n', '    yield* commandGate.signalCommandReady;\n    yield* voidSyncServerReady;\n'])

  // A thread from another PC may have come without its session. Told so, Claude's adapter looks for it before it
  // starts, and the first message goes on from the thread's history. Otherwise that message fails.
  edit('apps/server/src/orchestration-v2/ProviderTurnStartService.ts',
    ['import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";\n',
      'import { VOID_SYNC_MARK } from "../cloudsync/VoidSyncTables.ts";\nimport * as BackgroundCompactionService from "./BackgroundCompactionService.ts";\n'],
    ['        const importedNativeSession =\n          projection.thread.historyOrigin === "v1_import" &&\n          !projection.providerTurns.some(\n            (turn) => turn.providerThreadId === providerThread.id && isDeliveredProviderTurn(turn),\n          ) &&\n',
      '        const importedNativeSession =\n          providerThread.nativeThreadRef?.fingerprint === VOID_SYNC_MARK ||\n          (projection.thread.historyOrigin === "v1_import" &&\n          !projection.providerTurns.some(\n            (turn) => turn.providerThreadId === providerThread.id && isDeliveredProviderTurn(turn),\n          ) &&\n'],
    ['              handoff.toProviderThreadId === providerThread.id &&\n              handoff.strategy === "manual_context",\n          );\n        // The rollback already opened that fresh session;',
      '              handoff.toProviderThreadId === providerThread.id &&\n              handoff.strategy === "manual_context",\n          ));\n        // The rollback already opened that fresh session;'])

  // The PC a turn ran on has told the phone. Every later event of the thread would tell it again from here.
  edit('apps/server/src/relay/AgentAwarenessRelay.ts',
    ['import * as ServerEnvironment from "../environment/ServerEnvironment.ts";\n',
      'import { voidSyncIsMuted } from "../cloudsync/VoidSyncMuted.ts";\nimport * as ServerEnvironment from "../environment/ServerEnvironment.ts";\n'],
    ['    const publishedStateByThread = yield* Ref.get(publishedStateByThreadRef);\n',
      `    if (
      (snapshot.state?.phase === "completed" || snapshot.state?.phase === "failed") &&
      Option.isSome(thread) &&
      voidSyncIsMuted(threadId, thread.value.latestRunId)
    ) {
      return;
    }
    const publishedStateByThread = yield* Ref.get(publishedStateByThreadRef);
`])

  // In the window: a turn that ended on another PC was seen there (voidSeenElsewhere.ts), so nothing rings for it.
  edit('apps/web/src/components/ThreadNotificationCoordinator.logic.ts',
    ['      options: { readonly archived: boolean; readonly quiet: boolean; readonly snoozed: boolean },\n',
      `      options: {
        readonly archived: boolean;
        readonly quiet: boolean;
        readonly snoozed: boolean;
        /** Void Code: the turn ended on another PC and was seen there. */
        readonly seen?: boolean;
      },
`],
    ['      const silenced = options.archived || options.quiet || options.snoozed;\n',
      '      const silenced =\n        options.archived || options.quiet || options.snoozed || options.seen === true;\n'],
    ['      if (fresh) {\n        notify(key, "input");\n',
      '      if (fresh && !(options.seen === true && next.requestId === null)) {\n        notify(key, "input");\n'])
  edit('apps/web/src/components/ThreadNotificationCoordinator.tsx',
    ['import type { ClientSettings } from "@t3tools/contracts/settings";\n',
      'import { seenElsewhere } from "./void/voidSeenElsewhere";\nimport type { ClientSettings } from "@t3tools/contracts/settings";\n'],
    ['        archived: state.thread.archivedAt !== null,\n',
      '        archived: state.thread.archivedAt !== null,\n        seen: seenElsewhere(state.thread, prior?.thread),\n'])
  edit('apps/web/src/components/BackgroundThreadAnnouncer.tsx',
    ['        snoozed: effectiveSnoozed(thread, { now }),\n',
      '        snoozed: effectiveSnoozed(thread, { now }) || seenElsewhere(thread),\n'],
    ['} from "./backgroundThreadAnnouncement";\n',
      '} from "./backgroundThreadAnnouncement";\nimport { seenElsewhere } from "./void/voidSeenElsewhere";\n'])
}
