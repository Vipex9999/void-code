// Void Code: "Fetch threads": what lies in the cloud and is not here yet, by project, with a tick for every thread and
// the folder each project has on this PC. Opened from the page, and the last step of the setup on a second PC.
import { useGT, useLocale } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn, newProjectId } from "../../../lib/utils";
import { usePrimaryEnvironmentId } from "../../../state/environments";
import { sourceControlEnvironment } from "../../../state/sourceControl";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Dialog } from "../../ui/dialog";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { Spinner } from "../../ui/spinner";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../../ui/wizard";
import { VoidNotice } from "../../void/ui/VoidNotice";
import { VoidStatus } from "../../void/ui/VoidStatus";
import { SettingsGroup } from "../SettingsGroup";
import { CloudFolderSelect } from "./CloudFolderSelect";
import {
  bytesText,
  dayText,
  fetchable,
  fetchGroups,
  fetchRequest,
  isProposed,
  needsFolder,
  placesToTell,
  proposedPlace,
  sourcesOf,
  sumBytes,
  threadTime,
  type CloudError,
  type CloudFetchThread,
  type CloudPlace,
  type FetchGroup,
} from "./cloudSync.logic";
import { CloudTwins } from "./CloudSyncTwins";
import { cloudErrorText, runningText } from "./cloudSyncUi";
import { useCloudPreview, type CloudSyncHandle } from "./useCloudSync";

export function CloudSyncRestoreDialog({
  cloud,
  onClose,
}: {
  readonly cloud: CloudSyncHandle;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <WizardPopup size="wide" data-void-cloud-restore="">
        <WizardHeader
          title={gt`Fetch threads`}
          description={gt`Your threads on this PC stay. Newer states are added to them, and nothing gets lost.`}
        />
        <CloudSyncRestore
          cloud={cloud}
          later={gt({ context: "button, closes the dialog" })`Cancel`}
          onLater={onClose}
          onStarted={onClose}
        />
      </WizardPopup>
    </Dialog>
  );
}

/** The choice itself with its buttons: the inside of the dialog, and the last step of the setup. */
export function CloudSyncRestore({
  cloud,
  later,
  beforeAnew = false,
  onLater,
  onStarted,
}: {
  readonly cloud: CloudSyncHandle;
  readonly later: string;
  /** A new start follows: what is left out here does not come along later. */
  readonly beforeAnew?: boolean;
  readonly onLater: () => void;
  readonly onStarted: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { preview, projects, error, again } = useCloudPreview<CloudFetchThread>("fetch", cloud);
  // Only what the user changed, on top of what is proposed.
  const [ticks, setTicks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [chosenPlaces, setChosenPlaces] = useState<ReadonlyMap<string, CloudPlace>>(new Map());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const startClone = useStartClone();

  if (error || !preview || !projects) {
    const run = cloud.state?.running;
    return (
      <>
        <WizardPanel>
          {error ? (
            <Problem error={error} onAgain={again} />
          ) : (
            <p role="status" className="flex items-center gap-2 text-muted-foreground text-sm">
              <Spinner size="xs" tone="muted" />
              {run ? runningText(run, gt) : gt`Looking at what is in the cloud…`}
            </p>
          )}
        </WizardPanel>
        <WizardFooter>
          <Button variant="outline" onClick={onLater}>
            {later}
          </Button>
        </WizardFooter>
      </>
    );
  }

  const groups = fetchGroups(preview.threads, projects, locale);
  const notes = (
    <>
      {preview.notes.length === 0 ? null : (
        <SettingsGroup>
          {preview.notes.map((note) => (
            <VoidNotice key={note} placement="settings" tone="needs-you">
              {note}
            </VoidNotice>
          ))}
        </SettingsGroup>
      )}
      {/* What is missing here may lie in the other one. */}
      <CloudTwins twins={cloud.state?.twins ?? []} />
    </>
  );
  const places = new Map(
    groups.flatMap(({ project }) =>
      project
        ? [
            [
              project.id,
              chosenPlaces.get(project.id) ?? proposedPlace(project, startClone.possible),
            ] as const,
          ]
        : [],
    ),
  );
  const ticked = new Set(
    groups.flatMap(({ threads }) =>
      threads.filter((thread) => ticks.get(thread.id) ?? isProposed(thread)).map(({ id }) => id),
    ),
  );
  const chosen = fetchable(groups, ticked, places);
  const leftOut = groups.some(({ threads }) =>
    threads.some((thread) => isProposed(thread) && !ticked.has(thread.id)),
  );

  if (groups.length === 0) {
    const empty = preview.threads.length === 0;
    const save = async () => {
      setBusy(true);
      const answer = await cloud.post("run", { kind: "save" });
      setBusy(false);
      if (answer.ok) onStarted();
      else setProblem(cloudErrorText(answer.error, gt));
    };
    return (
      <>
        <WizardPanel>
          <div className="space-y-3">
            {problem === null ? null : (
              <SettingsGroup>
                <VoidNotice placement="settings" tone="needs-you">
                  {problem}
                </VoidNotice>
              </SettingsGroup>
            )}
            {notes}
            <p className="text-sm">
              {preview.waits
                ? gt`There is nothing to fetch right now.`
                : empty
                  ? gt`There are no threads in the cloud yet. Save them on your other PC first, or begin with this one.`
                  : gt`Everything in the cloud is on this PC already.`}
            </p>
          </div>
        </WizardPanel>
        <WizardFooter>
          {preview.waits ? (
            <>
              <Button variant="ghost" onClick={onLater}>
                {later}
              </Button>
              <Button variant="void-gold" onClick={again}>{gt`Try again`}</Button>
            </>
          ) : empty ? (
            <>
              <Button variant="ghost" onClick={onLater}>
                {later}
              </Button>
              <Button variant="void-gold" disabled={busy} onClick={() => void save()}>
                {gt`Save this PC's threads`}
              </Button>
            </>
          ) : (
            <Button variant="void-gold" onClick={onLater}>{gt`Done`}</Button>
          )}
        </WizardFooter>
      </>
    );
  }

  const start = async () => {
    setBusy(true);
    setProblem(null);
    // Only for projects of which something comes.
    const coming = new Set(chosen.map(({ project }) => project?.id));
    const failed = await tellPlaces(
      placesToTell(
        groups.filter(({ project }) => coming.has(project?.id)),
        places,
      ),
    );
    if (failed) {
      setProblem(failed);
      setBusy(false);
      return;
    }
    const answer = await cloud.post("run", fetchRequest(groups, chosen));
    setBusy(false);
    if (answer.ok) onStarted();
    else setProblem(cloudErrorText(answer.error, gt));
  };

  /** The sentence for what went wrong, or null. */
  const tellPlaces = async (tell: ReturnType<typeof placesToTell>) => {
    for (const { project, place } of tell) {
      let folder = place.kind === "folder" ? place.folder : null;
      let projectId =
        project.suggestions.find((one) => "folder" in one && one.folder === folder) ?? null;
      if (place.kind === "clone") {
        const cloned = await startClone(project.title, place);
        if (!cloned) {
          setChosenPlaces((before) => new Map(before).set(project.id, { kind: "ask" }));
          return gt`${{ project: project.title }} could not be fetched from git. Choose a folder for it, or go on without a project.`;
        }
        folder = cloned.folder;
        const told = await cloud.post("project", { id: project.id, ...cloned });
        if (!told.ok) return cloudErrorText(told.error, gt);
        // A second try must not fetch it again.
        setChosenPlaces((before) =>
          new Map(before).set(project.id, { kind: "folder", folder: cloned.folder, known: true }),
        );
        continue;
      }
      const told = await cloud.post("project", {
        id: project.id,
        folder,
        ...(projectId && "projectId" in projectId && projectId.projectId
          ? { projectId: projectId.projectId }
          : {}),
      });
      if (!told.ok) return cloudErrorText(told.error, gt);
    }
    return null;
  };

  const all = groups.flatMap(({ threads }) => threads);
  const sources = sourcesOf(all);
  const clones = groups.filter(
    ({ project, threads }) =>
      project &&
      places.get(project.id)?.kind === "clone" &&
      threads.some(({ id }) => ticked.has(id)),
  ).length;
  return (
    <>
      <WizardPanel>
        <div className="space-y-3">
          {problem === null ? null : (
            <SettingsGroup>
              <VoidNotice placement="settings" tone="needs-you">
                {problem}
              </VoidNotice>
            </SettingsGroup>
          )}
          {notes}
          <p className="px-1 text-sm">
            {sources.length === 1
              ? all.length === 1
                ? gt`1 thread from ${{ pc: sources[0]! }}`
                : gt`${{ count: all.length }} threads from ${{ pc: sources[0]! }}`
              : all.length === 1
                ? gt`1 thread`
                : gt`${{ count: all.length }} threads from ${{ pcs: sources.length }} PCs`}
          </p>
          <SettingsGroup>
            {groups.map((group, index) => (
              <Group
                key={group.project?.id ?? ""}
                group={group}
                ticked={ticked}
                place={group.project ? places.get(group.project.id)! : null}
                initiallyOpen={index === 0 || groups.length <= 2}
                showSource={sources.length > 1}
                disabled={busy}
                canClone={startClone.possible}
                onTick={(threads, on) => {
                  const next = new Map(ticks);
                  for (const { id } of threads) next.set(id, on);
                  setTicks(next);
                }}
                onPlace={(place) => {
                  if (group.project)
                    setChosenPlaces(new Map(chosenPlaces).set(group.project.id, place));
                }}
              />
            ))}
          </SettingsGroup>
          {leftOut ? (
            <p className="px-1 text-pretty text-muted-foreground text-xs">
              {beforeAnew
                ? gt`What you leave out here is deleted by the new start.`
                : gt`What you leave out here comes along with the next sync. To keep a whole project out, turn it off on the page under “Projects”.`}
            </p>
          ) : null}
        </div>
      </WizardPanel>
      <WizardFooter
        leading={
          <p
            className="max-w-sm self-center text-pretty text-muted-foreground text-xs"
            aria-live="polite"
          >
            {chosen.length === 0
              ? gt`Nothing is chosen yet.`
              : [
                  chosen.length === 1
                    ? gt`1 thread, ${{ size: bytesText(sumBytes(chosen), locale) }}.`
                    : gt`${{ count: chosen.length }} threads, ${{ size: bytesText(sumBytes(chosen), locale) }}.`,
                  clones === 0
                    ? gt`You can go on working meanwhile.`
                    : clones === 1
                      ? gt`One project is fetched from git for that.`
                      : gt`${{ count: clones }} projects are fetched from git for that.`,
                ].join(" ")}
          </p>
        }
      >
        <Button variant="ghost" disabled={busy} onClick={onLater}>
          {later}
        </Button>
        <Button
          variant="void-gold"
          disabled={busy || chosen.length === 0}
          onClick={() => void start()}
        >
          {busy ? <Spinner size="xs" /> : null}
          {gt`Fetch threads`}
        </Button>
      </WizardFooter>
    </>
  );
}

/** Lets Void Code fetch a project from git, the way "Add project" does; it shows there how far it is. */
function useStartClone() {
  const environmentId = usePrimaryEnvironmentId();
  const start = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });
  const clone = async (title: string, { folder, url }: { folder: string; url: string }) => {
    if (environmentId === null) return null;
    const result = await start({
      environmentId,
      input: {
        projectId: newProjectId(),
        title,
        createdAt: new Date().toISOString(),
        remoteUrl: url,
        destinationPath: folder,
      },
    });
    return result._tag === "Failure"
      ? null
      : { folder: result.value.cwd, projectId: result.value.projectId as string };
  };
  return Object.assign(clone, { possible: environmentId !== null });
}

export function Problem({
  error,
  onAgain,
}: {
  readonly error: CloudError;
  readonly onAgain: () => void;
}) {
  const gt = useGT();
  return (
    <SettingsGroup>
      <VoidNotice
        placement="settings"
        tone="needs-you"
        action={
          <Button size="xs" variant="outline" onClick={onAgain}>
            {gt`Try again`}
          </Button>
        }
      >
        {cloudErrorText(error, gt)}
      </VoidNotice>
    </SettingsGroup>
  );
}

const SHOWN = 4;
const MORE = 50;

function Group({
  group,
  ticked,
  place,
  initiallyOpen,
  showSource,
  disabled,
  canClone,
  onTick,
  onPlace,
}: {
  readonly group: FetchGroup;
  readonly ticked: ReadonlySet<string>;
  /** null: threads without a project. */
  readonly place: CloudPlace | null;
  readonly initiallyOpen: boolean;
  readonly showSource: boolean;
  readonly disabled: boolean;
  readonly canClone: boolean;
  readonly onTick: (threads: readonly CloudFetchThread[], on: boolean) => void;
  readonly onPlace: (place: CloudPlace) => void;
}) {
  const gt = useGT();
  const listId = useId();
  const [open, setOpen] = useState(initiallyOpen);
  const [shown, setShown] = useState(SHOWN);
  const { project, threads } = group;
  const title = project ? group.title : gt`Without a project`;
  const count = threads.filter(({ id }) => ticked.has(id)).length;
  const blocked = place !== null && needsFolder(place);
  const conflicts = threads.filter(({ state }) => state === "conflict").length;
  const about = [
    count === threads.length
      ? threads.length === 1
        ? gt`1 thread`
        : gt`${{ count }} threads`
      : gt`${{ count }} of ${{ total: threads.length }} threads`,
    place === null
      ? gt`with their files`
      : place.kind === "clone"
        ? gt`not on this PC yet`
        : place.kind === "none"
          ? gt`go on without the project`
          : place.kind === "folder" && !project?.chosen
            ? gt`project found on this PC`
            : null,
  ].filter((part) => part !== null);
  const rest = threads.length - shown;
  return (
    <div data-void-cloud-group={project?.id ?? ""}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 sm:flex-nowrap">
        <Checkbox
          checked={!blocked && count === threads.length}
          indeterminate={!blocked && count > 0 && count < threads.length}
          disabled={disabled || blocked}
          aria-label={title}
          onCheckedChange={(on) => onTick(threads, on)}
        />
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          className="group flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-sm:basis-2/3"
          onClick={() => setOpen(!open)}
        >
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 font-medium text-sm">
              <span className="truncate">{title}</span>
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                  open || "-rotate-90",
                )}
              />
            </span>
            {blocked ? (
              <span className="block text-warning-foreground text-xs">
                {place.kind === "gone"
                  ? gt`The folder is not there. Choose another one.`
                  : gt`Choose the folder of this project first.`}
              </span>
            ) : (
              <span className="block text-muted-foreground text-xs">
                {about.join(" · ")}
                {conflicts > 0 && !open ? (
                  <span className="text-warning-foreground">
                    {" · "}
                    {conflicts === 1
                      ? gt`1 continued on both PCs`
                      : gt`${{ count: conflicts }} continued on both PCs`}
                  </span>
                ) : null}
              </span>
            )}
          </span>
        </button>
        {project && place ? (
          <div className="w-full max-sm:ps-7 sm:w-auto">
            <CloudFolderSelect
              project={project}
              place={place}
              disabled={disabled}
              canClone={canClone}
              onChange={onPlace}
            />
          </div>
        ) : null}
      </div>
      <div id={listId} hidden={!open}>
        {open
          ? threads
              .slice(0, shown)
              .map((thread) => (
                <ThreadRow
                  key={thread.id}
                  thread={thread}
                  ticked={!blocked && ticked.has(thread.id)}
                  showSource={showSource}
                  disabled={disabled || blocked}
                  onTick={(on) => onTick([thread], on)}
                />
              ))
          : null}
        {open && rest > 0 ? (
          <button
            type="button"
            className="block w-full border-border/50 border-t py-1.5 ps-16 pe-3 text-left text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => setShown(shown + MORE)}
          >
            {rest === 1 ? gt`Show 1 more` : gt`Show ${{ count: rest }} more`}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function ThreadRow({
  thread,
  ticked,
  showSource,
  disabled,
  onTick,
}: {
  readonly thread: CloudFetchThread;
  readonly ticked: boolean;
  readonly showSource: boolean;
  readonly disabled: boolean;
  readonly onTick: (on: boolean) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [now] = useState(() => Date.now());
  const title = thread.title || gt`Untitled`;
  const at = threadTime(thread);
  const facts = [
    at > 0 ? dayText(at, now, locale) : null,
    showSource && thread.from ? thread.from : null,
  ].filter((fact) => fact !== null);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-border/50 border-t py-1.5 ps-10 pe-3 sm:flex-nowrap">
      <Checkbox
        checked={ticked}
        disabled={disabled}
        aria-label={title}
        onCheckedChange={(on) => onTick(on)}
      />
      <div className="flex min-w-0 flex-1 items-baseline gap-1.5 text-sm max-sm:basis-2/3">
        <SharedTooltipTrigger label={title} render={<span className="truncate" />}>
          {title}
        </SharedTooltipTrigger>
        {facts.length > 0 ? (
          <span className="shrink-0 text-muted-foreground text-xs">· {facts.join(" · ")}</span>
        ) : null}
      </div>
      <div className="max-sm:w-full max-sm:ps-7">
        <ThreadState thread={thread} />
      </div>
    </div>
  );
}

function ThreadState({ thread: { state, waits } }: { readonly thread: CloudFetchThread }) {
  const gt = useGT();
  if (waits !== null)
    return (
      <VoidStatus tone="needs-you">
        {waits === "viewed"
          ? gt`Open right now, close it to fetch it`
          : waits === "busy"
            ? gt`Is working, follows afterwards`
            : waits === "too_new"
              ? gt`Needs a newer Void Code on this PC`
              : waits === "waiting"
                ? gt`Not fully in the cloud yet`
                : gt`Has to wait for now`}
      </VoidStatus>
    );
  if (state === "conflict")
    return (
      <VoidStatus tone="needs-you">{gt`Continued on both PCs, comes as a second thread`}</VoidStatus>
    );
  return (
    <span className="text-muted-foreground text-xs">
      {state === "newer"
        ? gt`Newer state`
        : state === "deleted_here"
          ? gt`Deleted on this PC`
          : gt`New on this PC`}
    </span>
  );
}
