// Void Code: before a new start in the cloud. It deletes what lies there, so this says first what that is: a PC that has
// the key looks and offers to fetch what only the cloud has; one without it, or a cloud whose key is damaged, cannot
// look, and says that. Whatever would be gone for ever has to be agreed to on its own.
import { useGT } from "gt-react";
import { type ReactNode, useEffect, useId, useState } from "react";

import { useStableCallback } from "../../../hooks/useStableCallback";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { WizardFooter, WizardPanel } from "../../ui/wizard";
import { VoidNotice } from "../../void/ui/VoidNotice";
import { SettingsGroup } from "../SettingsGroup";
import { ErrorLine, Waiting } from "./CloudSyncParts";
import { CloudSyncRestore, Problem } from "./CloudSyncRestoreDialog";
import {
  onlyInCloud,
  type CloudError,
  type CloudFetchThread,
  type CloudReportSummary,
} from "./cloudSync.logic";
import { cloudErrorText, runningText } from "./cloudSyncUi";
import { useCloudPreview, type CloudSyncHandle } from "./useCloudSync";

interface Steps {
  readonly cloud: CloudSyncHandle;
  readonly onBack: () => void;
  /** `unseen`: without knowing what is in the cloud. */
  readonly onAgreed: (unseen: boolean) => void;
}

export function CloudSyncAnewStep({
  known,
  broken,
  ...steps
}: Steps & {
  /** This PC has the key of what is there. */
  readonly known: boolean;
  /** Why the key in the cloud cannot be used; null: it is whole. */
  readonly broken: CloudError | null;
}) {
  return known && !broken ? <Seen {...steps} /> : <Closed {...steps} broken={broken} />;
}

/** The end of both ways: what is lost has to be ticked, then the red button. */
function Agree({
  onBack,
  onAgreed,
  loses,
  children,
  first,
}: {
  readonly onBack: () => void;
  readonly onAgreed: () => void;
  /** null: nothing gets lost. */
  readonly loses: string | null;
  readonly children: ReactNode;
  /** What to do instead. */
  readonly first?: ReactNode;
}) {
  const gt = useGT();
  const id = useId();
  const [agreed, setAgreed] = useState(false);
  return (
    <>
      <WizardPanel>
        <div className="space-y-4 text-sm">
          {children}
          {loses === null ? null : (
            <div className="flex items-start gap-2.5">
              <Checkbox id={id} checked={agreed} onCheckedChange={setAgreed} className="mt-px" />
              <label htmlFor={id} className="min-w-0 cursor-pointer text-pretty">
                {loses}
              </label>
            </div>
          )}
          <p className="text-pretty text-muted-foreground text-xs">
            {gt`After the new start this PC saves its threads once more. Your other PCs ask for the new password.`}
          </p>
        </div>
      </WizardPanel>
      <WizardFooter>
        <Button variant="ghost" onClick={onBack}>
          {gt`Back`}
        </Button>
        <Button
          variant="destructive-outline"
          disabled={loses !== null && !agreed}
          onClick={onAgreed}
        >
          {gt`Start anew`}
        </Button>
        {first}
      </WizardFooter>
    </>
  );
}

function Closed({
  broken,
  onBack,
  onAgreed,
}: Omit<Steps, "cloud"> & { broken: CloudError | null }) {
  const gt = useGT();
  return (
    <Agree
      onBack={onBack}
      onAgreed={() => onAgreed(true)}
      loses={gt`I understand: threads that lie only in the cloud and on none of my PCs are gone for ever.`}
    >
      {broken ? <ErrorLine>{cloudErrorText(broken, gt)}</ErrorLine> : null}
      <p className="text-pretty">
        {broken
          ? gt`Wait first until your cloud is done on this PC, and look again. Often the key is only on its way. If that does not help, nobody can read any more what lies there.`
          : gt`Without the password this PC cannot see what lies there. Is one of your PCs still connected? Then set a new password on it, on its page under “Your cloud”, and enter that one here. Nothing gets lost that way.`}
      </p>
      <p className="text-pretty">
        {gt`Threads of a PC you no longer have, or that you deleted here, may lie only in the cloud.`}
      </p>
    </Agree>
  );
}

const SHOWN = 5;

/** This PC can read what is there: which threads would be gone, and a way to fetch them before. */
function Seen(steps: Steps) {
  const gt = useGT();
  const { cloud } = steps;
  const [stage, setStage] = useState<"look" | "choose" | "run">("look");
  /** How the fetching before ended, when that was not well. */
  const [ended, setEnded] = useState<CloudReportSummary | null>(null);
  const running = cloud.state?.running ?? null;
  const over = stage === "run" && cloud.state !== null && running === null;
  const lookAgain = useStableCallback(() => {
    const report = cloud.state?.report ?? null;
    setEnded(report?.end === "done" ? null : report);
    setStage("look");
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the run is the local service's, outside React
  useEffect(() => {
    if (over) lookAgain();
  }, [over, lookAgain]);

  if (stage === "choose")
    return (
      <CloudSyncRestore
        cloud={cloud}
        later={gt`Back`}
        beforeAnew
        onLater={() => setStage("look")}
        onStarted={() => setStage("run")}
      />
    );
  if (stage === "run")
    return (
      <>
        <WizardPanel>
          <Waiting>
            {running && running.phase === "fetch" && running.total > 0
              ? gt`Fetching threads: ${{ done: running.done }} of ${{ total: running.total }}`
              : running
                ? runningText(running, gt)
                : gt`Fetching threads…`}
          </Waiting>
        </WizardPanel>
        <WizardFooter>
          <Button variant="outline" onClick={() => void cloud.post("cancel")}>
            {gt`Stop`}
          </Button>
        </WizardFooter>
      </>
    );
  return <Looked {...steps} ended={ended} onFetch={() => setStage("choose")} />;
}

function Looked({
  cloud,
  onBack,
  onAgreed,
  ended,
  onFetch,
}: Steps & { readonly ended: CloudReportSummary | null; readonly onFetch: () => void }) {
  const gt = useGT();
  const { preview, error, again } = useCloudPreview<CloudFetchThread>("fetch", cloud);
  if (error)
    return (
      <Agree
        onBack={onBack}
        onAgreed={() => onAgreed(true)}
        loses={gt`I understand: threads that lie only in the cloud and on none of my PCs are gone for ever.`}
      >
        <Problem error={error} onAgain={again} />
        <p className="text-pretty">
          {gt`So it is not known whether threads lie only in the cloud. Try it again before you start anew.`}
        </p>
      </Agree>
    );
  if (!preview)
    return (
      <>
        <WizardPanel>
          <Waiting>{gt`Looking whether the cloud has threads that this PC doesn't…`}</Waiting>
        </WizardPanel>
        <WizardFooter>
          <Button variant="outline" onClick={onBack}>
            {gt`Back`}
          </Button>
        </WizardFooter>
      </>
    );
  const threads = onlyInCloud(preview.threads);
  const safe = threads.length === 0 && !preview.waits;
  return (
    <Agree
      onBack={onBack}
      onAgreed={() => onAgreed(false)}
      loses={
        safe
          ? null
          : gt`I understand: what this PC has not fetched, and none of my other PCs has, is gone for ever.`
      }
      first={
        threads.length === 0 ? null : (
          <Button variant="void-gold" onClick={onFetch}>
            {gt`Fetch them first`}
          </Button>
        )
      }
    >
      {ended?.end === "failed" && ended.error ? (
        <ErrorLine>{cloudErrorText(ended.error, gt)}</ErrorLine>
      ) : null}
      {preview.notes.length === 0 ? null : (
        <SettingsGroup>
          {preview.notes.map((note) => (
            <VoidNotice key={note} placement="settings" tone="needs-you">
              {note}
            </VoidNotice>
          ))}
        </SettingsGroup>
      )}
      {threads.length === 0 ? (
        <p>
          {safe
            ? gt`Everything in the cloud is on this PC, too. Nothing gets lost.`
            : gt`Everything that has arrived in the cloud so far is on this PC, too.`}
        </p>
      ) : (
        <>
          <p className="text-pretty">
            {threads.length === 1
              ? gt`1 thread in the cloud is missing on this PC, or is newer there:`
              : gt`${{ count: threads.length }} threads in the cloud are missing on this PC, or are newer there:`}
          </p>
          <SettingsGroup>
            {threads.slice(0, SHOWN).map((thread) => (
              <div
                key={thread.id}
                data-void-cloud-only=""
                className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 sm:flex-nowrap sm:px-4"
              >
                <span className="min-w-0 flex-1 truncate">
                  {thread.title}
                  {thread.from ? (
                    <span className="text-muted-foreground text-xs"> · {thread.from}</span>
                  ) : null}
                </span>
                <span className="text-muted-foreground text-xs">
                  {thread.state === "deleted_here"
                    ? gt`Deleted on this PC`
                    : thread.state === "newer"
                      ? gt`Newer in the cloud`
                      : thread.state === "conflict"
                        ? gt`Continued on both PCs`
                        : gt`Missing on this PC`}
                </span>
              </div>
            ))}
            {threads.length > SHOWN ? (
              <p className="px-3 py-2 text-muted-foreground text-xs sm:px-4">
                {gt`and ${{ count: threads.length - SHOWN }} more`}
              </p>
            ) : null}
          </SettingsGroup>
        </>
      )}
    </Agree>
  );
}
