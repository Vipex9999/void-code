/**
 * What the Cloud Sync extension has to know of this PC: where attachments and folders lie, and which
 * agent accounts there are. Asked for at the start of each run, because the user can change all of it.
 */
import { ClaudeSettings, resolveProviderInstanceEnabled } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ServerConfig from "../config.ts";
import { readVoidFormerHome } from "../project/VoidMovedMark.ts";
import { voidFolderRoots } from "../project/VoidProjectFolders.ts";
import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import { deriveProviderInstanceConfigMap } from "../provider/ProviderInstanceRegistryHydration.ts";
import * as ServerSettings from "../serverSettings.ts";

const CLAUDE = "claudeAgent";
const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);

export interface VoidSyncAccount {
  readonly id: string;
  readonly driver: string;
  readonly enabled: boolean;
  /** Only for Claude: the folder this account's sessions lie in. */
  readonly configDir?: string;
}
export interface VoidSyncHost {
  readonly attachments: string;
  /** Threads without a project have a folder of their own in here. */
  readonly scratchRoot: string;
  /** That one, the usual one and the one from before Void Code had a data folder of its own. */
  readonly scratchRoots: ReadonlyArray<string>;
  /** Where the user keeps projects: the first place to look for one of another PC. */
  readonly projectsRoot: string;
  readonly accounts: ReadonlyArray<VoidSyncAccount>;
}

export const voidSyncHost = Effect.gen(function* () {
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const home = yield* HostProcess.HomeDirectory;
  const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
  const roots = voidFolderRoots(settings, config.baseDir, home, path);
  const { scratchRoot, projectsRoot } = roots;
  const former = yield* readVoidFormerHome(yield* FileSystem.FileSystem, path, config.baseDir);
  const accounts = yield* Effect.forEach(
    Object.entries(deriveProviderInstanceConfigMap(settings)),
    ([id, instance]) =>
      Effect.gen(function* () {
        const account = {
          id,
          driver: String(instance.driver),
          enabled: resolveProviderInstanceEnabled(instance),
        };
        if (account.driver !== CLAUDE) return account;
        const own = instance.environment?.findLast(({ name }) => name === "CLAUDE_CONFIG_DIR");
        const configured = typeof own?.value === "string" ? own.value : undefined;
        const claude = decodeClaudeSettings(instance.config ?? {});
        // Without settings that can be read this account does not start either.
        if (Option.isNone(claude)) return account;
        const configDir = yield* resolveClaudeHomePath(claude.value, {
          CLAUDE_CONFIG_DIR: own === undefined ? process.env.CLAUDE_CONFIG_DIR : configured,
        });
        return { ...account, configDir };
      }),
  );
  return {
    attachments: config.attachmentsDir,
    scratchRoot,
    scratchRoots: [
      ...new Set([
        scratchRoot,
        roots.defaultScratchRoot,
        ...(former === null ? [] : [former.scratchRoot]),
      ]),
    ],
    projectsRoot,
    accounts,
  } satisfies VoidSyncHost;
});
