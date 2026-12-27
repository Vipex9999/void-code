// Void Code: Settings → Projects & Git → Folders & worktrees → Project folders. Where new projects and threads without a project get their
// folders, and one button that moves what still lives in the Void Code data folder. The server side is
// apps/server/src/project/VoidProjectFolders.ts; it only exists in Void Code, so the section shows only for an
// environment that answers the request.
import { type EnvironmentId, type VoidRelocateFoldersResult, WS_METHODS } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolvePastedPath } from "@t3tools/shared/path";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { connectionAtomRuntime } from "../../../connection/runtime";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { toastManager } from "../../ui/toast";
import { useSettingsScope } from "../SettingsScopeContext";
import { SettingResetButton, SettingsRow, SettingsSection } from "../settingsLayout";
import { useSearchableSetting } from "../settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "../useScopedSettings";
import {
  voidFolderProblem,
  voidFolderSummary,
  type VoidFolderKey,
} from "./voidProjectFolders.logic";

const relocateFolders = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "void:folders:relocate",
  tag: WS_METHODS.voidRelocateFolders,
  concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
});

// What would move is asked again whenever one of the two folders changes.
const folderSettings = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    return JSON.stringify([settings?.voidProjectsDirectory, settings?.voidScratchDirectory]);
  }),
);
const relocationPlan = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "void:folders:plan",
  tag: WS_METHODS.voidPlanFolders,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId }) => folderSettings(environmentId),
});
const NO_INPUT = {} as const;

const SHOWN_ITEMS = 8;

function FolderRow({
  settingKey,
  searchId,
  description,
  ariaLabel,
  resetLabel,
}: {
  settingKey: VoidFolderKey;
  searchId: "void-projects-folder" | "void-scratch-folder";
  description: string;
  ariaLabel: string;
  resetLabel: string;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { targets } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed([settingKey]);
  const edited = useRef(false);
  const draft = useRef("");
  const value = settings[settingKey];
  const scopeKey = targets.map((target) => target.environmentId).join(",");

  const save = (next: string) => {
    const problem = voidFolderProblem(settingKey, next, {
      voidProjectsDirectory: settings.voidProjectsDirectory,
      voidScratchDirectory: settings.voidScratchDirectory,
    });
    if (problem === "relative") {
      toastManager.add({
        type: "error",
        title: gt`Enter a full path`,
        description: gt`Such as D:\\Projects or ~/Projects.`,
      });
      return false;
    }
    if (problem === "same") {
      toastManager.add({
        type: "error",
        title: gt`Choose another folder`,
        description: gt`Threads without a project need their own folder. A subfolder of the projects folder is fine.`,
      });
      return false;
    }
    updateSettings({ [settingKey]: next });
    return true;
  };

  return (
    <SettingsRow
      {...setting(searchId)}
      description={description}
      serverScoped
      settingKeys={[settingKey]}
      resetAction={
        mixed || value !== "" ? (
          <SettingResetButton
            ariaLabel={resetLabel}
            onClick={() => updateSettings({ [settingKey]: "" })}
          />
        ) : null
      }
      control={
        <Input
          key={`${scopeKey}:${mixed}:${value}`}
          aria-label={ariaLabel}
          autoCapitalize="none"
          spellCheck={false}
          placeholder={mixed ? gt`Mixed` : gt`Void Code data folder`}
          defaultValue={mixed ? "" : value}
          onFocus={(event) => {
            draft.current = event.target.value;
          }}
          onChange={(event) => {
            edited.current = true;
            draft.current = resolvePastedPath(draft.current, event.target.value);
            event.target.value = draft.current;
          }}
          onBlur={(event) => {
            const next = event.target.value.trim();
            if (edited.current && (mixed || next !== value) && !save(next)) {
              event.target.value = mixed ? "" : value;
            }
            edited.current = false;
          }}
        />
      }
    />
  );
}

function MoveRow({
  environmentId,
  plan,
  onMoved,
}: {
  environmentId: EnvironmentId;
  plan: VoidRelocateFoldersResult;
  onMoved: (result: VoidRelocateFoldersResult) => void;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const run = useAtomCommand(relocateFolders);
  const [moving, setMoving] = useState(false);
  const summary = voidFolderSummary(plan);

  const move = async () => {
    if (moving) return;
    setMoving(true);
    const result = await run({ environmentId, input: { dryRun: false } }).finally(() =>
      setMoving(false),
    );
    if (result._tag === "Success") {
      const done = voidFolderSummary(result.value);
      toastManager.add({
        type: done.skipped.length > 0 ? "warning" : "success",
        title: gt`Folders moved`,
        description:
          done.skipped.length > 0
            ? gt`${{ moved: done.moved.length }} moved, ${{ skipped: done.skipped.length }} left where they are.`
            : gt`${{ moved: done.moved.length }} moved.`,
      });
      onMoved(result.value);
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not move the folders`,
        description: String(squashAtomCommandFailure(result)),
      });
    }
  };

  const reason = (item: VoidRelocateFoldersResult["items"][number]) =>
    item.reason === "busy"
      ? gt`still working, stop it and try again`
      : item.reason === "in-use"
        ? gt`a program has the folder open, close it and try again`
        : (item.detail ?? gt`could not be moved`);

  const description =
    summary.planned.length === 0 && summary.skipped.length === 0 ? (
      !plan.customProjects && !plan.customScratch ? (
        gt`Choose a folder above first.`
      ) : (
        gt`Nothing is left in the Void Code data folder.`
      )
    ) : (
      <span className="block">
        {summary.planned.length > 0 ? (
          <span className="block">{gt`These folders still live in the Void Code data folder:`}</span>
        ) : null}
        {summary.planned.slice(0, SHOWN_ITEMS).map((item) => (
          <span key={item.from} className="block truncate">
            {item.kind === "project" ? "▸ " : "· "}
            {item.title} → {item.to}
          </span>
        ))}
        {summary.planned.length > SHOWN_ITEMS ? (
          <span className="block">{gt`${{ count: summary.planned.length - SHOWN_ITEMS }} more`}</span>
        ) : null}
        {summary.skipped.map((item) => (
          <span key={item.from} className="block truncate text-warning">
            {item.title}: {reason(item)}
          </span>
        ))}
      </span>
    );

  return (
    <SettingsRow
      {...setting("void-move-folders")}
      description={description}
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={moving || (summary.planned.length === 0 && summary.skipped.length === 0)}
          onClick={() => void move()}
        >
          {moving ? gt`Moving…` : gt`Move`}
        </Button>
      }
    />
  );
}

export function VoidProjectFoldersSection() {
  const gt = useGT();
  const { targets } = useSettingsScope();
  const environmentId = targets.length === 1 ? targets[0]!.environmentId : null;
  if (environmentId === null) return null;
  return (
    <ProjectFolders key={environmentId} environmentId={environmentId} title={gt`Project folders`} />
  );
}

function ProjectFolders({ environmentId, title }: { environmentId: EnvironmentId; title: string }) {
  const gt = useGT();
  const query = useAtomValue(relocationPlan({ environmentId, input: NO_INPUT }));
  const [lastRun, setLastRun] = useState<VoidRelocateFoldersResult | null>(null);
  // An environment without Void Code does not answer; the section stays away there.
  const plan = query._tag === "Success" ? query.value : null;
  if (plan === null) return null;
  // Until a folder changes, the last run says what is left: the folders it could not move.
  const shown =
    lastRun !== null &&
    lastRun.projectsRoot === plan.projectsRoot &&
    lastRun.scratchRoot === plan.scratchRoot
      ? { ...lastRun, items: lastRun.items.filter((item) => item.status === "skipped") }
      : plan;
  return (
    <SettingsSection id="void-project-folders" title={title}>
      <FolderRow
        settingKey="voidProjectsDirectory"
        searchId="void-projects-folder"
        description={gt`New projects, and threads you turn into a project, get their folder here, such as D:\\Projects or ~/Projects. Leave empty to use the Void Code data folder.`}
        ariaLabel={gt`Folder for new projects`}
        resetLabel={gt`Reset the folder for new projects`}
      />
      <FolderRow
        settingKey="voidScratchDirectory"
        searchId="void-scratch-folder"
        description={gt`Each thread without a project works in its own subfolder here, such as ~/Projects/No project. Leave empty to use the Void Code data folder.`}
        ariaLabel={gt`Folder for threads without a project`}
        resetLabel={gt`Reset the folder for threads without a project`}
      />
      <MoveRow environmentId={environmentId} plan={shown} onMoved={setLastRun} />
    </SettingsSection>
  );
}
