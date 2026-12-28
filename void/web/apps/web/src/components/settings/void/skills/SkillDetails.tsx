// Void Code: one skill in full: its text to read and to edit, its files, and what was changed on it. Saving names the
// text it started from, so a change made elsewhere in the meantime is never overwritten.
import { useGT, useLocale, useMessages } from "gt-react";
import { ArchiveIcon, ExternalLinkIcon, FolderOpenIcon, PencilIcon } from "lucide-react";
import { useEffect, useState } from "react";

import ChatMarkdown from "../../../ChatMarkdown";
import { Button } from "../../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../../ui/dialog";
import { Skeleton } from "../../../ui/skeleton";
import { Spinner } from "../../../ui/spinner";
import { Textarea } from "../../../ui/textarea";
import { VoidNotice } from "../../../void/ui/VoidNotice";
import { VoidTechDetails } from "../../../void/ui/VoidTechDetails";
import { SettingsGroup } from "../../SettingsGroup";
import {
  isChanged,
  readableText,
  readOnlyReason,
  sizeText,
  type SkillItem,
} from "./SkillDetails.logic";
import { Question } from "./Question";
import { githubUrl } from "./discover.logic";
import { isTakingOver, makerOf, type SkillsView } from "./skills.logic";
import {
  historyText,
  skillErrorText,
  sourceName,
  splitSkillId,
  tokensText,
  whenText,
} from "./skillTexts";
import type { SkillActions } from "./useSkillActions";
import { getSkills, type SkillsHandle } from "./useSkills";

interface DetailsProps {
  readonly view: SkillsView;
  readonly actions: SkillActions;
  readonly change: SkillsHandle["change"];
  readonly onClose: () => void;
}

/** The dialog around a skill; `id` null keeps it closed. A text being edited is not thrown away without a question. */
export function SkillDetails({
  id,
  onClose,
  ...props
}: DetailsProps & { readonly id: string | null }) {
  const gt = useGT();
  const [unsaved, setUnsaved] = useState(false);
  const [asking, setAsking] = useState(false);
  const close = () => {
    setUnsaved(false);
    setAsking(false);
    onClose();
  };
  return (
    <Dialog
      open={id !== null}
      onOpenChange={(open) => {
        if (open) return;
        if (unsaved) setAsking(true);
        else close();
      }}
    >
      <DialogPopup className="max-w-3xl" data-void-skill-details="">
        {id === null ? null : (
          <Details key={id} id={id} onClose={close} onUnsaved={setUnsaved} {...props} />
        )}
        <Question
          open={asking}
          title={gt`Discard your changes?`}
          confirm={gt`Discard`}
          onCancel={() => setAsking(false)}
          onConfirm={close}
        >
          {gt`The text you edited has not been saved.`}
        </Question>
      </DialogPopup>
    </Dialog>
  );
}

type Loaded =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly error: string }
  | { readonly state: "ready"; readonly item: SkillItem };

async function readSkill(id: string): Promise<Loaded> {
  const answer = await getSkills<SkillItem>(`/item?id=${encodeURIComponent(id)}`);
  return answer.ok ? { state: "ready", item: answer } : { state: "failed", error: answer.error };
}

function Details({
  id,
  view,
  actions,
  change,
  onClose,
  onUnsaved,
}: DetailsProps & {
  readonly id: string;
  readonly onUnsaved: (unsaved: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  // The text being edited, null while it is only read.
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [putAway, setPutAway] = useState(false);
  const listed = view.skills.find((skill) => skill.id === id);
  const item = loaded.state === "ready" ? loaded.item : null;
  const skill = item?.skill ?? listed;
  const locked = busy || isTakingOver(view);
  const date = skill?.origin?.date ?? null;
  const asOf =
    date === null ? null : new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);

  const edit = (text: string | null) => {
    setDraft(text);
    onUnsaved(text !== null && item !== null && isChanged(text, item.markdown));
  };

  /** Reads it again; what was being edited is over then. */
  const reload = async () => {
    setLoaded(await readSkill(id));
    setProblem(null);
    setDraft(null);
    onUnsaved(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the skill from a local service outside React
  useEffect(() => {
    let current = true;
    void readSkill(id).then((answer) => (current ? setLoaded(answer) : undefined));
    return () => {
      current = false;
    };
  }, [id]);

  const working = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work();
    setBusy(false);
  };

  const save = async (markdown: string, baseHash: string) => {
    const answer = await change("/save", { id, markdown, baseHash });
    if (answer.ok) await reload();
    else setProblem(answer.error);
  };

  const reason = skill ? readOnlyReason(skill) : null;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{skill?.name ?? splitSkillId(id).name}</DialogTitle>
        {skill ? <DialogDescription>{skill.description}</DialogDescription> : null}
        {skill ? (
          <p className="text-muted-foreground text-xs">
            {[
              sourceName(skill.source, m),
              sizeText(skill.sizeBytes, locale),
              gt`${{ tokens: tokensText(skill.tokens, locale, m) }} per new thread`,
            ].join(" · ")}
          </p>
        ) : null}
        {skill?.origin ? (
          <p className="text-muted-foreground text-xs">
            {[
              gt`by ${{ name: makerOf(skill.origin) }}`,
              asOf === null ? null : gt`as of ${{ date: asOf }}`,
            ]
              .filter((fact) => fact !== null)
              .join(" · ")}
            {" · "}
            <a
              href={githubUrl(skill.origin)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline"
            >
              {gt`${{ repository: skill.origin.repo }} on GitHub`}
              <ExternalLinkIcon aria-hidden className="size-3" />
            </a>
          </p>
        ) : null}
      </DialogHeader>
      <DialogPanel>
        {loaded.state === "failed" ? (
          <SettingsGroup>
            <VoidNotice
              placement="settings"
              tone="needs-you"
              action={
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void working(reload)}
                >
                  {gt`Try again`}
                </Button>
              }
            >
              {skillErrorText(loaded.error, m)}
            </VoidNotice>
          </SettingsGroup>
        ) : item === null ? (
          <div role="status" aria-label={gt`Reading the skill…`} className="space-y-2.5">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-11/12" />
            <Skeleton className="h-3 w-3/5" />
          </div>
        ) : draft === null ? (
          <>
            <ReadOnly reason={reason} />
            <SettingsGroup className="px-4 py-3">
              <ChatMarkdown
                className="text-sm"
                text={readableText(item.markdown)}
                cwd={undefined}
                parseRawHtml={false}
              />
            </SettingsGroup>
            <History
              item={item}
              now={view.scannedAt}
              locked={locked}
              onUndo={(changeId) =>
                void working(async () => {
                  await actions.undo(changeId, item.skill.name);
                  await reload();
                })
              }
            />
            <VoidTechDetails>
              <div>{id}</div>
              {item.files.map((file) => (
                <div key={file.path}>
                  {file.path} · {sizeText(file.size, locale)}
                </div>
              ))}
            </VoidTechDetails>
          </>
        ) : (
          <>
            {problem === null ? null : (
              <SettingsGroup>
                <VoidNotice
                  placement="settings"
                  tone="needs-you"
                  action={
                    problem === "changed" ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void working(reload)}
                      >
                        {gt`Load the new text`}
                      </Button>
                    ) : null
                  }
                >
                  {problem === "changed"
                    ? gt`Another program changed this skill in the meantime, so nothing was saved. Your text is still here: copy what you need before you load the new one.`
                    : skillErrorText(problem, m)}
                </VoidNotice>
              </SettingsGroup>
            )}
            <Textarea
              size="sm"
              rows={18}
              spellCheck={false}
              aria-label={gt`Text of ${{ name: item.skill.name }}`}
              value={draft}
              disabled={busy}
              onChange={(event) => edit(event.target.value)}
            />
            <p className="text-muted-foreground text-xs">
              {gt`The description at the top tells your agents when to look this skill up.`}
            </p>
          </>
        )}
      </DialogPanel>
      <DialogFooter variant="bare" className="sm:justify-between">
        {item === null ? null : draft === null ? (
          <>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button variant="ghost" onClick={() => void actions.openFolder(id)}>
                <FolderOpenIcon />
                {gt`Open folder`}
              </Button>
              {item.skill.editable ? (
                <Button variant="ghost" disabled={locked} onClick={() => setPutAway(true)}>
                  <ArchiveIcon />
                  {gt`Put away …`}
                </Button>
              ) : null}
            </div>
            {item.skill.editable ? (
              <Button variant="outline" disabled={locked} onClick={() => edit(item.markdown)}>
                <PencilIcon />
                {gt`Edit`}
              </Button>
            ) : null}
          </>
        ) : (
          <div className="flex flex-col-reverse gap-2 sm:ms-auto sm:flex-row">
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setProblem(null);
                edit(null);
              }}
            >
              {gt`Cancel`}
            </Button>
            <Button
              variant="void-gold"
              disabled={locked || problem === "changed" || !isChanged(draft, item.markdown)}
              onClick={() => void working(() => save(draft, item.hash))}
            >
              {busy ? <Spinner size="xs" /> : null}
              {gt`Save`}
            </Button>
          </div>
        )}
      </DialogFooter>
      <Question
        open={putAway}
        title={gt`Put ${{ name: skill?.name ?? "" }} away?`}
        confirm={gt`Put away`}
        onCancel={() => setPutAway(false)}
        onConfirm={() => {
          setPutAway(false);
          void working(async () => {
            if (await actions.archive(id)) onClose();
          });
        }}
      >
        {gt`It disappears from the list and from all your agents. Void Code keeps its files, and you can bring it back under Archived below the list.`}
      </Question>
    </>
  );
}

function ReadOnly({ reason }: { readonly reason: ReturnType<typeof readOnlyReason> }) {
  const gt = useGT();
  if (reason === null) return null;
  return (
    <p className="text-muted-foreground text-xs">
      {reason === "cloud"
        ? gt`This skill comes from claude.ai and is updated there, so you can only read it here.`
        : reason === "link"
          ? gt`This skill belongs to another program, so you can only read it here.`
          : gt`This skill can only be read here.`}
    </p>
  );
}

const SHOWN = 5;

function History({
  item,
  now,
  locked,
  onUndo,
}: {
  readonly item: SkillItem;
  readonly now: number;
  readonly locked: boolean;
  readonly onUndo: (changeId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [all, setAll] = useState(false);
  const { history } = item;
  if (history.length === 0) return null;
  const rows = all ? history : history.slice(0, SHOWN);
  return (
    <section className="space-y-1.5" aria-label={gt`History`}>
      <h3 className="font-medium text-foreground text-sm">{gt`History`}</h3>
      <SettingsGroup>
        {rows.map((entry) => (
          <div key={entry.id} className="flex min-h-9 items-center gap-3 px-3 py-1.5 text-xs">
            <span className="min-w-0 flex-1 text-foreground">{historyText(entry.kind, m)}</span>
            {entry.canUndo ? (
              <Button
                size="xs"
                variant="outline"
                disabled={locked}
                onClick={() => onUndo(entry.id)}
              >
                {gt`Undo`}
              </Button>
            ) : null}
            <span className="text-muted-foreground">{whenText(entry.at, now, locale, m)}</span>
          </div>
        ))}
      </SettingsGroup>
      {rows.length < history.length ? (
        <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
          {gt`Show all ${{ count: history.length }}`}
        </Button>
      ) : null}
    </section>
  );
}
