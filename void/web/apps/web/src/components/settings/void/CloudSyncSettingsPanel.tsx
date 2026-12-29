// Void Code: Cloud Sync's own settings (feature.json "panel": "cloud-sync"), on its page below the switch: how it stands
// in one sentence with the button for it, what the last sync did, which projects take part, and the cloud itself.
// Everything comes from and goes to its service (useCloudSync).
import { useNavigate } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import {
  CircleCheckIcon,
  HourglassIcon,
  InfoIcon,
  PauseIcon,
  PlayIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useNowSecond } from "../../../hooks/useNowSecond";
import { ensureLocalApi } from "../../../localApi";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import { VoidSection } from "../../void/ui/VoidSection";
import { VoidStatus } from "../../void/ui/VoidStatus";
import { SettingsRow } from "../settingsLayout";
import { CloudFolderSelect } from "./CloudFolderSelect";
import { CloudSyncPasswordDialog } from "./CloudSyncPasswordDialog";
import { CloudSyncRestoreDialog } from "./CloudSyncRestoreDialog";
import { CloudTwinsSection } from "./CloudSyncTwins";
import {
  bytesText,
  cloudStatus,
  dayText,
  needsFolder,
  placeOf,
  proposedPlace,
  progressOf,
  selectionWith,
  sortedProjects,
  stepsFor,
  timeText,
  type CloudPlace,
  type CloudProject,
  type CloudProjects,
  type CloudReport,
  type CloudRunKind,
  type CloudRunning,
  type CloudShape,
  type CloudStatus,
  type CloudStep,
  type CloudSyncState,
} from "./cloudSync.logic";
import { cloudErrorText, runningText, showCloudError } from "./cloudSyncUi";
import type { ExtensionView } from "./extensions.logic";
import type { ExtensionsHandle } from "./useExtensions";
import { useCloudSync, type CloudSyncHandle } from "./useCloudSync";

export function CloudSyncSettingsPanel({
  extension,
  onOpenSetup,
  main,
  setup,
}: {
  readonly extension: ExtensionView;
  readonly handle: ExtensionsHandle;
  readonly onOpenSetup: (kind?: string) => void;
  /** The page's first section with the switch; how it stands follows there. */
  readonly main: (rows: ReactNode) => ReactNode;
  /** The page's last section, the setup, only when something is missing that this page does not ask for. */
  readonly setup: (offeredAbove: boolean) => ReactNode;
}) {
  const cloud = useCloudSync(extension.enabled);
  const [fetching, setFetching] = useState(false);
  const [changing, setChanging] = useState(false);
  const { state } = cloud;
  const status = cloudStatus(state, cloud.unreachable);
  const connected = state?.state === "ready" && state.connected;
  return (
    <>
      {main(
        <>
          <StatusRow status={status} cloud={cloud} onOpenSetup={() => onOpenSetup()} />
          {connected && status.kind !== "running" ? (
            <OneWayRow cloud={cloud} onFetch={() => setFetching(true)} />
          ) : null}
        </>,
      )}
      {connected ? (
        <>
          {state.twins.length > 0 ? (
            <CloudTwinsSection twins={state.twins} onOpenSetup={() => onOpenSetup()} />
          ) : null}
          <ReportSection cloud={cloud} state={state} />
          <ProjectsSection cloud={cloud} state={state} />
          <GoodToKnow />
          <CloudSection
            cloud={cloud}
            state={state}
            onOpenSetup={() => onOpenSetup()}
            onPassword={() => setChanging(true)}
          />
        </>
      ) : null}
      {setup(status.kind === "not_connected")}
      {fetching ? (
        <CloudSyncRestoreDialog cloud={cloud} onClose={() => setFetching(false)} />
      ) : null}
      {changing ? (
        <CloudSyncPasswordDialog cloud={cloud} onClose={() => setChanging(false)} />
      ) : null}
    </>
  );
}

function ShapeIcon({ shape }: { readonly shape: CloudShape }) {
  switch (shape) {
    case "dot":
      return <span aria-hidden className="size-2 shrink-0 rounded-full bg-success" />;
    case "ring":
      return (
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full border-2 border-muted-foreground/60"
        />
      );
    case "pause":
      return <PauseIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
    case "spinner":
      return (
        <>
          <Spinner aria-hidden size="xs" tone="muted" className="motion-reduce:hidden" />
          <HourglassIcon
            aria-hidden
            className="hidden size-3 shrink-0 text-muted-foreground motion-reduce:inline"
          />
        </>
      );
    case "triangle":
      return <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning" />;
  }
}

/** A keyring that was away when this PC was disconnected still has the sign-in. */
const leftoverText = (gt: ReturnType<typeof useGT>): string =>
  gt`Your keyring did not answer when this PC was disconnected. Void Code deletes the old sign-in from it as soon as it can.`;

function useStatusText(status: CloudStatus): string {
  const gt = useGT();
  switch (status.kind) {
    case "unreachable":
      return gt`Cloud Sync doesn't answer. Restart Void Code, then try again.`;
    case "starting":
      return gt`Cloud Sync is starting…`;
    case "broken":
      return cloudErrorText(status.error, gt);
    case "not_connected":
      return gt`Not connected with a cloud yet`;
    case "no_keyring":
      return gt`No keyring can be reached`;
    case "running":
      return runningText(status.run, gt);
    case "paused":
      return gt`Paused. “Continue” goes on where it stopped.`;
    case "interrupted":
      return gt`The last sync was interrupted. “Continue” goes on where it stopped.`;
    case "failed":
      return cloudErrorText(status.error, gt);
    case "never":
      return gt`Connected, but nothing has been synced yet`;
    case "cancelled":
      return gt`The last sync was stopped`;
    case "done":
      if (status.split) return gt`Synced, but your cloud has two folders. See below.`;
      if (status.waits)
        return status.run === "save"
          ? gt`Saved. Something is still to follow, see below.`
          : status.run === "fetch"
            ? gt`Fetched. Something is still to follow, see below.`
            : gt`Synced. Something is still to follow, see below.`;
      return status.run === "save"
        ? gt`Your threads are saved`
        : status.run === "fetch"
          ? gt`Threads fetched from the cloud`
          : gt`Everything is in sync`;
  }
}

function StatusRow({
  status,
  cloud,
  onOpenSetup,
}: {
  readonly status: CloudStatus;
  readonly cloud: CloudSyncHandle;
  readonly onOpenSetup: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const navigate = useNavigate();
  const now = useNowSecond();
  const text = useStatusText(status);
  const [busy, setBusy] = useState(false);
  const controls = useRef<HTMLDivElement>(null);
  /** How many orders were given here. */
  const [orders, setOrders] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the keyboard's place in the page: other buttons stand where the one just pressed was
  useEffect(() => {
    if (orders > 0 && document.activeElement === document.body)
      controls.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [orders]);

  const order = async (path: string, body?: unknown) => {
    setBusy(true);
    const answer = await cloud.post(path, body).finally(() => {
      setBusy(false);
      setOrders((count) => count + 1);
    });
    if (!answer.ok) showCloudError(answer.error, gt`That didn't work`, gt);
  };
  const run = (kind: CloudRunKind, more = {}) => order("run", { kind, ...more });
  const small = (label: string, action: () => void, quiet = true) => (
    <Button
      key={label}
      size="sm"
      variant={quiet ? "outline" : "default"}
      disabled={busy}
      onClick={action}
    >
      {label}
    </Button>
  );
  const syncNow = (quiet = false) => small(gt`Sync now`, () => void run("sync"), quiet);
  const resume = () => (
    <>
      {small(gt`Stop`, () => void order("cancel"))}
      {small(gt`Continue`, () => void order("resume"), false)}
    </>
  );

  const left = cloud.state?.leftover ? leftoverText(gt) : undefined;
  let buttons: ReactNode = null;
  let about: string | undefined;
  switch (status.kind) {
    case "unreachable":
      buttons = small(gt`Try again`, () => void cloud.refresh());
      break;
    case "broken":
      buttons = small(gt`Try again`, () => void order("retry"));
      break;
    case "not_connected":
      about = left ?? gt`Choose your cloud and a password, that is all.`;
      buttons = (
        <Button size="sm" data-void-open-setup-details="cloud-sync" onClick={onOpenSetup}>
          {gt`Set up`}
        </Button>
      );
      break;
    case "no_keyring":
      about =
        left ??
        gt`Cloud Sync keeps the sign-in to your cloud only there. Install gnome-keyring, or turn on “Secret Service” in the keyring you have. Then sign in to your computer again.`;
      buttons = small(gt`Check again`, () => void cloud.refresh());
      break;
    case "running":
      buttons = <RunButtons run={status.run} busy={busy} onOrder={order} />;
      break;
    case "paused":
    case "interrupted":
      buttons = resume();
      break;
    case "failed": {
      const labels: Readonly<Record<CloudStep, string>> = {
        retry: status.open ? gt`Continue` : gt`Try again`,
        connect: gt`Connect again`,
        without_backup: gt`Fetch without the copy…`,
        update: gt`Look for updates`,
      };
      const actions: Readonly<Record<CloudStep, () => void>> = {
        retry: () => void (status.open ? order("resume") : run(status.run)),
        connect: onOpenSetup,
        without_backup: () =>
          void ensureLocalApi()
            .dialogs.confirm(
              gt`Fetch without a safety copy? Void Code normally copies its data on this PC before the first fetch, in case something goes wrong. Making space for it is the safer way.`,
            )
            .then((agreed) => (agreed ? run(status.run, { withoutBackup: true }) : undefined)),
        update: () => void navigate({ to: "/settings/void-about" }),
      };
      const steps = stepsFor(status.error.code);
      buttons = steps
        .toReversed()
        .map((step) => small(labels[step], actions[step], step !== steps[0]));
      break;
    }
    case "never":
      about = gt`Sync now saves the threads of this PC and fetches the ones of the others.`;
      buttons = syncNow();
      break;
    case "cancelled":
    case "done":
      about = gt`${{ day: dayText(status.at, now, locale) }}, ${{ time: timeText(status.at, locale) }}`;
      buttons = syncNow();
      break;
    default:
  }
  return (
    <SettingsRow
      data-void-cloud-status={status.kind}
      title={
        <span role="status" aria-live="polite" className="flex items-center gap-2">
          <ShapeIcon shape={status.shape} />
          <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
        </span>
      }
      description={
        status.kind === "running" ? (
          <RunFacts run={status.run} />
        ) : about ? (
          <span className="first-letter:uppercase inline-block">{about}</span>
        ) : undefined
      }
      control={
        <div ref={controls} className="flex min-w-0 flex-wrap items-center gap-2">
          {buttons}
        </div>
      }
    >
      {status.kind === "running" ? <RunBar run={status.run} label={text} /> : null}
    </SettingsRow>
  );
}

/** How far a run is, and what it is at. */
function RunFacts({ run }: { readonly run: CloudRunning }) {
  const gt = useGT();
  const locale = useLocale();
  const counts = run.phase === "fetch" || run.phase === "save" || run.phase === "look";
  const facts = [
    counts && run.total > 0 ? gt`${{ done: run.done }} of ${{ total: run.total }} threads` : null,
    run.bytes > 0 ? bytesText(run.bytes, locale) : null,
    run.title || null,
  ].filter((fact) => fact !== null);
  return (
    <span className="block truncate tabular-nums">
      {facts.length > 0 ? facts.join(" · ") : gt`You can go on working meanwhile.`}
    </span>
  );
}

function RunButtons({
  run,
  busy,
  onOrder,
}: {
  readonly run: CloudRunning;
  readonly busy: boolean;
  readonly onOrder: (path: string) => Promise<void>;
}) {
  const gt = useGT();
  // Giving back the access takes a moment, and there is nothing in it to stop.
  if (run.kind === "disconnect") return null;
  const canPause = run.kind === "save" || run.kind === "fetch" || run.kind === "sync";
  return (
    <>
      {!canPause ? null : run.paused ? (
        <Button size="sm" disabled={busy} onClick={() => void onOrder("resume")}>
          <PlayIcon />
          {gt`Continue`}
        </Button>
      ) : (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void onOrder("pause")}>
          <PauseIcon />
          {gt`Pause`}
        </Button>
      )}
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void onOrder("cancel")}>
        {gt`Stop`}
      </Button>
    </>
  );
}

function RunBar({ run, label }: { readonly run: CloudRunning; readonly label: string }) {
  const progress = progressOf(run);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={progress === null ? undefined : Math.round(progress * 100)}
      className="mt-3 mb-1 h-1.5 overflow-hidden rounded-full bg-muted"
    >
      <div
        className={cn(
          "h-full rounded-full bg-void-gold transition-[width] duration-300 ease-out motion-reduce:transition-none",
          progress === null && "opacity-0",
        )}
        style={{ width: `${Math.round((progress ?? 0) * 100)}%` }}
      />
    </div>
  );
}

function OneWayRow({
  cloud,
  onFetch,
}: {
  readonly cloud: CloudSyncHandle;
  readonly onFetch: () => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const answer = await cloud.post("run", { kind: "save" }).finally(() => setBusy(false));
    if (!answer.ok) showCloudError(answer.error, gt`That didn't work`, gt);
  };
  return (
    <SettingsRow
      title={gt`Only one way`}
      description={gt`Save this PC's threads without fetching anything, or choose what to fetch.`}
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save()}>
            {gt`Only save`}
          </Button>
          <Button size="sm" variant="ghost" onClick={onFetch}>
            {gt`Only fetch…`}
          </Button>
        </div>
      }
    />
  );
}

const LINES = 5;

function ReportSection({
  cloud,
  state,
}: {
  readonly cloud: CloudSyncHandle;
  readonly state: CloudSyncState;
}) {
  const gt = useGT();
  const [report, setReport] = useState<CloudReport | null>(null);
  const [all, setAll] = useState(false);
  const { get } = cloud;
  const endedAt = state.report?.endedAt ?? null;
  const language = useLocale();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches from the local service, outside React
  useEffect(() => {
    if (endedAt === null) return;
    let over = false;
    void get<{ readonly report: CloudReport | null }>("report").then((answer) => {
      if (!over && answer.ok) setReport(answer.body.report);
    });
    return () => {
      over = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- another language, other sentences
  }, [endedAt, language, get]);

  if (endedAt === null || report === null) return null;
  const lines = report.lines;
  // The sentence of an error stands above already.
  const headline = report.end === "failed" ? "" : report.headline;
  if (!headline && lines.length === 0) return null;
  const rest = lines.length - LINES;
  return (
    <VoidSection title={gt`Last sync`}>
      <div data-void-cloud-report="" className="space-y-2 px-3 py-3 text-sm sm:px-4">
        {headline ? <p className="font-medium">{headline}</p> : null}
        {lines.length > 0 ? (
          <ul className="space-y-1.5 text-muted-foreground text-xs">
            {(all ? lines : lines.slice(0, LINES)).map((line, index) => (
              // The report never changes, and two lines may say the same.
              // oxlint-disable-next-line react/no-array-index-key -- see above
              <li key={index} className="flex items-start gap-2">
                <LineIcon tone={line.tone} />
                <span className="min-w-0 [overflow-wrap:anywhere]">{line.text}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {rest > 0 ? (
          <Button size="xs" variant="ghost-muted" className="-ms-1" onClick={() => setAll(!all)}>
            {all ? gt`Show less` : gt`Show ${{ count: rest }} more`}
          </Button>
        ) : null}
      </div>
    </VoidSection>
  );
}

function LineIcon({ tone }: { readonly tone: "good" | "info" | "warning" }) {
  const Icon =
    tone === "warning" ? TriangleAlertIcon : tone === "good" ? CircleCheckIcon : InfoIcon;
  return (
    <Icon
      aria-hidden
      className={cn(
        "mt-0.5 size-3.5 shrink-0",
        tone === "warning" ? "text-warning" : "text-muted-foreground",
      )}
    />
  );
}

const PROJECTS = 6;

function ProjectsSection({
  cloud,
  state,
}: {
  readonly cloud: CloudSyncHandle;
  readonly state: CloudSyncState;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [projects, setProjects] = useState<CloudProjects | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const { get } = cloud;
  // A run may have found new projects in the cloud, or settled where one goes.
  const running = state.running !== null;
  const endedAt = state.report?.endedAt ?? null;
  const [round, setRound] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches from the local service, outside React
  useEffect(() => {
    let over = false;
    void get<CloudProjects>("projects").then((answer) => {
      if (!over && answer.ok) setProjects(answer.body);
    });
    return () => {
      over = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each of them may have changed the projects
  }, [endedAt, running, round, get]);

  const send = async (path: string, body: unknown) => {
    setBusy(true);
    const answer = await cloud.post(path, body);
    const now = await get<CloudProjects>("projects");
    if (now.ok) setProjects(now.body);
    setBusy(false);
    setRound((count) => count + 1);
    if (!answer.ok) showCloudError(answer.error, gt`Couldn't save the setting`, gt);
  };

  if (projects === null) return null;
  const everything = state.selection.all === true;
  const sorted = sortedProjects(projects.projects, locale);
  const waits = (project: CloudProject) => project.selected && needsFolder(placeOf(project));
  // While everything takes part, only those from another PC have something to say: which folder is theirs here.
  const listed = everything
    ? sorted.filter((project) => waits(project) || project.chosen !== null)
    : sorted;
  const shown = all ? listed : listed.slice(0, Math.max(PROJECTS, listed.filter(waits).length));
  const rest = listed.length - shown.length;
  const turn = (id: string | null, on: boolean) =>
    void send("selection", selectionWith(projects, id, on));
  return (
    <VoidSection
      title={gt`Projects`}
      description={gt`Only the threads go along. The project folders stay on each PC and come from Git as usual.`}
    >
      <SettingsRow
        title={gt`Take all projects along`}
        description={gt`New projects are part of it by themselves.`}
        control={
          <Switch
            checked={everything}
            disabled={busy}
            aria-label={gt`Take all projects along`}
            onCheckedChange={(on) =>
              void send(
                "selection",
                on ? { all: true } : { projects: [...projects.projects.map(({ id }) => id), null] },
              )
            }
          />
        }
      />
      {shown.map((project) => (
        <ProjectRow
          key={project.id}
          project={project}
          everything={everything}
          busy={busy}
          onTurn={(on) => turn(project.id, on)}
          onPlace={(place) => {
            const found = project.suggestions.find(
              (one) => "folder" in one && place.kind === "folder" && one.folder === place.folder,
            );
            void send("project", {
              id: project.id,
              folder: place.kind === "folder" ? place.folder : null,
              ...(found && "projectId" in found && found.projectId
                ? { projectId: found.projectId }
                : {}),
            });
          }}
        />
      ))}
      {rest > 0 ? (
        <div className="px-3 py-1.5 sm:px-4">
          <Button size="xs" variant="ghost-muted" className="-ms-2" onClick={() => setAll(true)}>
            {gt`Show ${{ count: rest }} more`}
          </Button>
        </div>
      ) : null}
      {everything ? null : (
        <SettingsRow
          title={gt`Threads without a project`}
          description={gt`Their files go along too, except keys, Git data and finished builds.`}
          control={
            <Switch
              checked={projects.withoutProject.selected}
              disabled={busy}
              aria-label={gt`Threads without a project`}
              onCheckedChange={(on) => turn(null, on)}
            />
          }
        />
      )}
    </VoidSection>
  );
}

function ProjectRow({
  project,
  everything,
  busy,
  onTurn,
  onPlace,
}: {
  readonly project: CloudProject;
  readonly everything: boolean;
  readonly busy: boolean;
  readonly onTurn: (on: boolean) => void;
  readonly onPlace: (place: CloudPlace) => void;
}) {
  const gt = useGT();
  const place = placeOf(project);
  const waits = project.selected && needsFolder(place);
  // Shown at once, but only taken when the user says so.
  const proposed = waits ? proposedPlace(project, false) : place;
  const found = waits && !needsFolder(proposed);
  // A project of this PC stands where it stands. Only one from another PC has a folder to choose.
  const own = place.kind === "here" || (place.kind === "folder" && project.chosen === null);
  return (
    <SettingsRow
      title={project.title}
      description={
        waits ? (
          <VoidStatus tone="needs-you">
            {found
              ? gt`Found on this PC. Is this its folder?`
              : place.kind === "gone"
                ? gt`Its folder is not there any more. Choose another one.`
                : gt`Choose its folder on this PC, then its threads come along.`}
          </VoidStatus>
        ) : place.kind === "folder" && own ? (
          <span className="[overflow-wrap:anywhere]">{place.folder}</span>
        ) : place.kind === "none" ? (
          gt`Its threads go on here without the project.`
        ) : undefined
      }
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          {project.selected && !own ? (
            <CloudFolderSelect
              project={project}
              place={proposed}
              disabled={busy}
              canClone={false}
              onChange={onPlace}
            />
          ) : null}
          {found ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onPlace(proposed)}>
              {gt`Yes, use it`}
            </Button>
          ) : null}
          {everything ? null : (
            <Switch
              checked={project.selected}
              disabled={busy}
              aria-label={gt`Take ${{ project: project.title }} along`}
              onCheckedChange={onTurn}
            />
          )}
        </div>
      }
    />
  );
}

/** What one would only find out by being surprised. */
function GoodToKnow() {
  const gt = useGT();
  return (
    <VoidSection title={gt`Good to know`}>
      <SettingsRow
        title={gt`When are threads synced?`}
        description={gt`Only when you press “Sync now”, not by themselves. What you write afterwards comes along the next time.`}
      />
      <SettingsRow
        title={gt`Continued the same thread on both PCs?`}
        description={gt`Then both versions stay. The other one lies next to it as a thread of its own, with the name of the PC and the time.`}
      />
      <SettingsRow
        title={gt`Files of threads without a project`}
        description={gt`They go along. If only a file has changed, it follows with the next message in the thread.`}
      />
      <SettingsRow
        title={gt`What does the agent remember on the other PC?`}
        description={gt`Claude goes on with its whole memory. Codex and the others catch up on the latest part of the conversation.`}
      />
      <SettingsRow
        title={gt`Deleted a thread or a side chat?`}
        description={gt`It stays on your other PCs until you delete it there too.`}
      />
    </VoidSection>
  );
}

function CloudSection({
  cloud,
  state,
  onOpenSetup,
  onPassword,
}: {
  readonly cloud: CloudSyncHandle;
  readonly state: CloudSyncState;
  readonly onOpenSetup: () => void;
  readonly onPassword: () => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const kind = state.cloud?.kind;
  const disconnect = async () => {
    const agreed = await ensureLocalApi().dialogs.confirm(
      gt`Disconnect this PC from the cloud? Your threads stay on this PC and in the cloud, they are just no longer synced. To connect again you need your password.`,
      { variant: "destructive" },
    );
    if (!agreed) return;
    setBusy(true);
    const answer = await cloud
      .post<{ readonly passwordRemoved: boolean | null; readonly accessRemoved?: boolean }>(
        "disconnect",
      )
      .finally(() => setBusy(false));
    if (!answer.ok) return showCloudError(answer.error, gt`Couldn't disconnect`, gt);
    const open = [
      answer.body.passwordRemoved === false
        ? gt`Your Nextcloud did not answer. Remove the access “Void Code” there yourself, in its settings under “Security”.`
        : null,
      answer.body.accessRemoved === false ? leftoverText(gt) : null,
    ].filter((text) => text !== null);
    toastManager.add(
      open.length > 0
        ? { type: "warning", title: gt`Disconnected`, description: open.join(" ") }
        : { type: "success", title: gt`Disconnected` },
    );
  };
  return (
    <VoidSection title={gt`Your cloud`}>
      <SettingsRow
        title={
          kind === "nextcloud"
            ? // oxlint-disable-next-line t3code/no-untranslated-copy -- the name of the program
              "Nextcloud"
            : kind === "webdav"
              ? gt`Your own server`
              : gt`A folder in your cloud`
        }
        description={gt`Everything lies there encrypted, in the folder “Void Code”. This PC is called “${{ name: state.device.name }}” on the others.`}
        control={
          <Button
            size="sm"
            variant="outline"
            data-void-open-setup-details="cloud-sync"
            disabled={busy}
            onClick={onOpenSetup}
          >
            {gt`Change`}
          </Button>
        }
      />
      <SettingsRow
        title={gt`Password`}
        description={
          state.passwordOpen ? (
            <VoidStatus tone="needs-you">
              {gt`The last change did not come to an end. Sync once, then it says above which password counts. Keep both until then.`}
            </VoidStatus>
          ) : (
            gt`Your threads are encrypted with it. You need it to connect a PC.`
          )
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={busy || state.running !== null}
            onClick={onPassword}
          >
            {gt`Change password…`}
          </Button>
        }
      />
      <SettingsRow
        title={gt`Disconnect`}
        description={gt`Your threads stay on this PC and in the cloud.`}
        control={
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void disconnect()}>
            {busy ? <Spinner size="xs" /> : null}
            {gt`Disconnect`}
          </Button>
        }
      />
    </VoidSection>
  );
}
