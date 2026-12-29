// Void Code: the newer version of a skill, below its row: what is new, line by line, before anybody decides. New scripts
// and rights stand first. The service compares and checks (void/extensions/skills/install.mjs); nothing is replaced
// before a button here is pressed, and what the user changed themselves only with a button that says so.
import { useGT, useLocale, useMessages } from "gt-react";
import { ArrowRightIcon, CircleAlertIcon, FileCodeIcon, InfoIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "../../../../lib/utils";
import { Button } from "../../../ui/button";
import { Spinner } from "../../../ui/spinner";
import { toastManager } from "../../../ui/toast";
import { worthKnowing, type FileAnswer, type FileChange, type Report } from "./discover.logic";
import { Findings, Fold, Found, Quiet } from "./SkillReport";
import { skillErrorText } from "./skillTexts";
import { diffLines, orderedChanges, versionDates, type DiffLine } from "./update.logic";
import { useLook } from "./useLook";
import { getSkills, type SkillsHandle } from "./useSkills";

/** As many files are open from the start, and as many lines of one are there before somebody asks for all of them. */
const OPEN = 3;
const LINES = 300;

export function UpdateReview({
  id,
  name,
  change,
  locked,
  onClose,
}: {
  readonly id: string;
  readonly name: string;
  readonly change: SkillsHandle["change"];
  /** Skills are being taken over. */
  readonly locked: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { looked, look, used } = useLook({ update: id });
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const report = looked.state === "ready" ? looked.report : null;
  const update = report?.update ?? null;

  const decide = async (path: string, body: object) => {
    setBusy(true);
    setProblem(null);
    const answer = await change(path, { token: report?.token, ...body });
    setBusy(false);
    if (answer.ok) {
      used();
      onClose();
      return true;
    }
    setProblem(answer.error);
    // Something is different from what is shown here, so it is looked at anew.
    if (["looked-too-long", "changed", "changed-by-you", "unknown-id"].includes(answer.error))
      void look();
    return false;
  };
  const take = async (mine: boolean) => {
    if (!(await decide("/discover/update", { mine }))) return;
    toastManager.add({
      type: "success",
      title: gt`${{ name }} is up to date`,
      description: gt`The old version is kept. The way back is under History in the skill.`,
    });
  };

  return (
    <section
      aria-label={gt`New version of ${{ name }}`}
      data-void-skill-update=""
      className="space-y-3 px-3 pt-1 pb-3 text-xs sm:px-4"
    >
      {problem === null ? null : (
        <p role="status" className="text-foreground">
          {skillErrorText(problem, m)}
        </p>
      )}
      {looked.state === "loading" ? (
        <p role="status" className="flex items-center gap-2 text-muted-foreground">
          <Spinner size="xs" tone="muted" />
          {gt`Being loaded from GitHub and compared…`}
        </p>
      ) : looked.state === "failed" ? (
        <Line text={skillErrorText(looked.error, m)}>
          <Button size="xs" variant="ghost" onClick={onClose}>
            {gt({ context: "button, closes the dialog" })`Close`}
          </Button>
          <Button size="xs" variant="outline" onClick={() => void look()}>
            {gt`Try again`}
          </Button>
        </Line>
      ) : report === null || update === null ? (
        <Line text={gt`You have the newest version.`}>
          <Button size="xs" variant="ghost" onClick={onClose}>
            {gt({ context: "button, closes the dialog" })`Close`}
          </Button>
        </Line>
      ) : (
        <>
          <Difference report={report} update={update} />
          {report.token === null ? (
            <Line text={gt`Your version stays as it is.`}>
              <Button size="xs" variant="outline" onClick={onClose}>
                {gt({ context: "button, closes the dialog" })`Close`}
              </Button>
            </Line>
          ) : update.yours ? (
            <Line
              text={gt`You changed this skill yourself. If you take the new version, yours is kept, and you find it under History.`}
            >
              <Button
                size="xs"
                variant="outline"
                disabled={locked || busy}
                onClick={() => void decide("/discover/skip", {})}
              >
                {gt`Keep mine`}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={locked || busy}
                onClick={() => void take(true)}
              >
                {busy ? <Spinner size="xs" /> : null}
                {gt`Take the new one`}
              </Button>
            </Line>
          ) : (
            <Line text={gt`The old version is kept. The way back is under History in the skill.`}>
              <Button size="xs" variant="ghost" onClick={onClose}>
                {gt`Later`}
              </Button>
              <Button
                size="xs"
                variant="void-gold"
                disabled={locked || busy}
                onClick={() => void take(false)}
              >
                {busy ? <Spinner size="xs" /> : null}
                {gt({ context: "button, takes the newer version of a skill" })`Update`}
              </Button>
            </Line>
          )}
        </>
      )}
    </section>
  );
}

/** A sentence, and what can be done about it at its end. */
function Line({ text, children }: { readonly text: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p className="min-w-52 flex-1 text-pretty text-muted-foreground">{text}</p>
      <div className="ms-auto flex gap-2">{children}</div>
    </div>
  );
}

function Difference({
  report,
  update,
}: {
  readonly report: Report;
  readonly update: NonNullable<Report["update"]>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { from, to } = versionDates(update.date, report.from.date, locale);
  const { stops, token } = report;
  const notes = worthKnowing(report.notes);
  const news = notes.filter(({ code }) => update.notes.includes(code));
  const files = orderedChanges(update);
  const count = files.length;
  return (
    <>
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          {from ?? gt`Unknown`}
          <ArrowRightIcon aria-label={gt`becomes`} className="size-3 text-muted-foreground" />
          {to ?? gt`Unknown`}
        </span>
        <Quiet>
          {[
            count === 1 ? gt`1 file changed` : gt`${{ count }} files changed`,
            update.scripts.length + update.changedScripts.length === 0
              ? gt`no new or changed scripts`
              : null,
            stops.length + notes.length === 0 ? gt`no known warning signs` : null,
          ]
            .filter((fact) => fact !== null)
            .join(" · ")}
        </Quiet>
      </p>
      {stops.length +
        update.scripts.length +
        update.changedScripts.length +
        news.length +
        update.tools.length ===
      0 ? null : (
        <div className="-mx-3 sm:-mx-4">
          {stops.length === 0 ? null : (
            <Found
              icon={CircleAlertIcon}
              warns
              title={gt`Void Code doesn't install the new version`}
              action={null}
            >
              <Findings findings={stops} />
            </Found>
          )}
          {update.scripts.length === 0 ? null : (
            <Found
              icon={FileCodeIcon}
              title={
                update.scripts.length === 1
                  ? gt`1 new script`
                  : gt`${{ count: update.scripts.length }} new scripts`
              }
              action={null}
            >
              <p className="[overflow-wrap:anywhere]">{update.scripts.join(", ")}</p>
            </Found>
          )}
          {update.changedScripts.length === 0 ? null : (
            <Found
              icon={FileCodeIcon}
              title={
                update.changedScripts.length === 1
                  ? gt`1 changed script`
                  : gt`${{ count: update.changedScripts.length }} changed scripts`
              }
              action={null}
            >
              <p className="[overflow-wrap:anywhere]">{update.changedScripts.join(", ")}</p>
            </Found>
          )}
          {news.length + update.tools.length === 0 ? null : (
            <Found icon={InfoIcon} title={gt`New in this version`} action={null}>
              <Findings findings={news} />
              {update.tools.length === 0 ? null : (
                <p className="[overflow-wrap:anywhere]">
                  {gt`Without asking: ${{ tools: update.tools.join(", ") }}`}
                </p>
              )}
            </Found>
          )}
        </div>
      )}
      {token === null ? null : (
        <div className="space-y-2">
          {files.map((file, at) => (
            <ChangedFile
              key={file.path}
              token={token}
              file={file}
              first={at < OPEN && file.kind !== "removed"}
            />
          ))}
        </div>
      )}
    </>
  );
}

type Compared =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly error: string }
  /** A picture or the like, or two texts with nothing in common. */
  | { readonly state: "none" }
  /** `cut`: one of the two is too long to be read to its end here. */
  | { readonly state: "ready"; readonly lines: readonly DiffLine[]; readonly cut: boolean };

const NOTHING = { ok: true, text: "", cut: false } as const;

/** Reads the file as it is here and as it is going to be, and compares them. */
async function compare(token: string, { path, was, kind }: FileChange): Promise<Compared> {
  const read = (file: string, old: boolean) =>
    getSkills<FileAnswer>(
      `/discover/file?${new URLSearchParams({ token, path: file, ...(old ? { old: "1" } : {}) })}`,
    );
  const [before, after] = await Promise.all([
    was === null ? NOTHING : read(was, true),
    kind === "removed" ? NOTHING : read(path, false),
  ]);
  if (!before.ok) return { state: "failed", error: before.error };
  if (!after.ok) return { state: "failed", error: after.error };
  if (before.text === null || after.text === null) return { state: "none" };
  const lines = diffLines(before.text, after.text);
  return lines === null
    ? { state: "none" }
    : { state: "ready", lines, cut: before.cut || after.cut };
}

function ChangedFile({
  token,
  file,
  first,
}: {
  readonly token: string;
  readonly file: FileChange;
  readonly first: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(first);
  const [compared, setCompared] = useState<Compared>({ state: "loading" });
  const asked = useRef(false);
  const { path, was, kind } = file;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the file from a local service, outside React
  useEffect(() => {
    if (!open || asked.current) return;
    asked.current = true;
    void compare(token, file).then(setCompared);
  }, [open, token, file]);
  const kinds = {
    changed: undefined,
    added: gt({ context: "a file" })`new`,
    renamed: gt({ context: "a file" })`renamed`,
    removed: gt({ context: "a file" })`gone`,
  };
  return (
    <div className="overflow-hidden rounded-lg border border-border/60">
      <Fold
        inner
        open={open}
        onOpenChange={setOpen}
        label={kind === "renamed" && was !== null ? `${was} → ${path}` : path}
        size={kinds[kind]}
      >
        {compared.state === "loading" ? (
          <div className="px-3 py-2">
            <Spinner size="xs" tone="muted" />
          </div>
        ) : compared.state === "ready" && (compared.lines.length > 0 || compared.cut) ? (
          <Lines path={path} lines={compared.lines} cut={compared.cut} />
        ) : (
          <p className="border-border/60 border-t px-3 py-2 text-muted-foreground">
            {compared.state === "failed"
              ? skillErrorText(compared.error, m)
              : compared.state === "none"
                ? gt`There are no lines to compare here.`
                : gt`The text is the same.`}
          </p>
        )}
      </Fold>
    </div>
  );
}

const SIGNS: Readonly<Record<DiffLine["kind"], string>> = {
  same: " ",
  added: "+",
  removed: "-",
  gap: "…",
};

/** Plain text, line by line; nothing in it is drawn or run. */
function Lines({
  path,
  lines,
  cut,
}: {
  readonly path: string;
  readonly lines: readonly DiffLine[];
  readonly cut: boolean;
}) {
  const gt = useGT();
  const [all, setAll] = useState(false);
  const more = all ? 0 : Math.max(0, lines.length - LINES);
  return (
    <div
      role="region"
      tabIndex={0}
      aria-label={path}
      className="max-h-80 overflow-auto border-border/60 border-t bg-background py-1 font-mono text-2xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {(more === 0 ? lines : lines.slice(0, LINES)).map(({ kind, text }, at) => (
        <div
          // Lines have nothing else to be told apart by, and never move.
          // eslint-disable-next-line react/no-array-index-key
          key={at}
          className={cn(
            "flex gap-2 px-3 text-muted-foreground",
            kind === "added" && "bg-diff-addition/10 text-diff-addition-foreground",
            kind === "removed" && "bg-diff-deletion/10 text-diff-deletion-foreground",
          )}
        >
          <span aria-hidden className="w-2 shrink-0 select-none">
            {SIGNS[kind]}
          </span>
          <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {kind === "added" ? <span className="sr-only">{gt`new:`} </span> : null}
            {kind === "removed" ? <span className="sr-only">{gt`gone:`} </span> : null}
            {text}
          </span>
        </div>
      ))}
      {more === 0 ? null : (
        <div className="px-3 py-1 font-sans">
          <Button size="xs" variant="outline" onClick={() => setAll(true)}>
            {more === 1 ? gt`Show 1 more line` : gt`Show ${{ count: more }} more lines`}
          </Button>
        </div>
      )}
      {cut && more === 0 ? (
        <p className="px-3 pt-1 font-sans text-muted-foreground text-xs">
          {gt`The rest is too long to show here.`}
        </p>
      ) : null}
    </div>
  );
}
