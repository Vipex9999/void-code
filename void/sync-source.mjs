// Void Code: Cloud Sync in the server. Read by apply-source.mjs, which calls it with its edit(). The logic is ours
// (void/web/apps/server/src/cloudsync); T3 Code's files only call it, in three places. None of them reads or writes
// anything: as long as nobody uses Cloud Sync, the server does exactly what it did.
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
}
