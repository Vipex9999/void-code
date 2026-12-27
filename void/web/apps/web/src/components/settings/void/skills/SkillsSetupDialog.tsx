// Void Code: "Take over your skills": what was found, what Void Code suggests for it, and a tick for everything. Then
// how far it is, skill by skill, and what came of it.
import { useGT, useLocale } from "gt-react";
import {
  BookOpenIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { useStableCallback } from "../../../../hooks/useStableCallback";
import { cn } from "../../../../lib/utils";
import { Button } from "../../../ui/button";
import { Checkbox } from "../../../ui/checkbox";
import { Dialog } from "../../../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../../ui/select";
import { Spinner } from "../../../ui/spinner";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../../../ui/wizard";
import { VoidIcon } from "../../../void/ui/VoidIcon";
import { VoidNotice } from "../../../void/ui/VoidNotice";
import { SettingsGroup } from "../../SettingsGroup";
import { isCounting, type SkillsOperation, type SkillsView } from "./skills.logic";
import {
  choicesOf,
  proposalOf,
  rowTick,
  suggestedKeys,
  type Proposal,
  type SetupAnswer,
  type SetupEntry,
  type SetupRow,
} from "./skillsSetup.logic";
import { keptReasonText, skillErrorText, sourceName, splitSkillId, tokensText } from "./skillTexts";
import { getSkills } from "./useSkills";
import type { SkillsSetup } from "./useSkillsSetup";

export function SkillsSetupDialog({
  setup,
  view,
  problem,
  hidden,
}: {
  readonly setup: SkillsSetup;
  readonly view: SkillsView;
  /** Why the page gets no fresh answer. */
  readonly problem: string | null;
  readonly hidden: ReadonlySet<string>;
}) {
  const gt = useGT();
  const { step } = setup;
  const running = step.step === "running";
  const undoing = "operation" in step && step.operation.kind === "undo";
  return (
    <Dialog open={setup.open} onOpenChange={(open) => (open ? undefined : setup.close())}>
      <WizardPopup size="wide" data-void-skills-setup={step.step}>
        <WizardHeader
          title={
            <span className="flex items-center gap-2.5">
              <VoidIcon icon={BookOpenIcon} on />
              {undoing ? gt`Undo taking over` : gt`Take over your skills`}
            </span>
          }
          description={
            step.step === "choose"
              ? gt`Void Code found ${{ skills: view.skills.length }} skills and ${{ plugins: view.plugins.length }} plugins. Skills you take over are then kept in one place, and all your providers can use them.`
              : running
                ? gt`You can close this window. It goes on by itself.`
                : undefined
          }
        />
        {step.step === "choose" ? (
          <Choose setup={setup} view={view} hidden={hidden} />
        ) : step.step === "interrupted" ? (
          <>
            <WizardPanel>
              <p className="text-sm">
                {gt`Void Code was restarted in the middle of it. What was half done has been taken back, and what was finished stays.`}
              </p>
            </WizardPanel>
            <WizardFooter>
              <Button variant="void-gold" onClick={setup.close}>{gt`Done`}</Button>
            </WizardFooter>
          </>
        ) : (
          <>
            <WizardPanel>
              <Progress operation={step.operation} view={view} problem={problem} />
            </WizardPanel>
            <WizardFooter
              leading={
                !running && !undoing && setup.canUndo ? (
                  <Button variant="outline" onClick={() => void setup.undo()}>
                    <Undo2Icon />
                    {gt`Undo`}
                  </Button>
                ) : undefined
              }
            >
              {running ? (
                <Button variant="outline" onClick={setup.close}>
                  {gt({ context: "button, closes the dialog" })`Close`}
                </Button>
              ) : (
                <Button variant="void-gold" onClick={setup.close}>{gt`Done`}</Button>
              )}
            </WizardFooter>
          </>
        )}
      </WizardPopup>
    </Dialog>
  );
}

function Progress({
  operation,
  view,
  problem,
}: {
  readonly operation: SkillsOperation;
  readonly view: SkillsView;
  readonly problem: string | null;
}) {
  const gt = useGT();
  const { kind, phase, done, total, current, results } = operation;
  const nameOf = (id: string) =>
    [...view.plugins, ...view.skills].find((entry) => entry.id === id)?.name ??
    splitSkillId(id).name;
  const failed = results.filter((result) => !result.ok);
  const worked = results.length - failed.length;
  const undoing = kind === "undo";
  const title =
    phase === "running"
      ? undoing
        ? gt`Putting everything back…`
        : gt`Taking over…`
      : phase === "failed"
        ? gt`It stopped before the end`
        : failed.length > 0
          ? gt`${{ count: worked }} of ${{ total: results.length }} worked`
          : undoing
            ? gt`Everything is back where it was`
            : gt`All done`;
  // While it runs, everything; afterwards only what somebody has to know.
  const rows = phase === "running" ? results.toReversed() : failed;
  return (
    <div className="space-y-4 text-sm">
      <div className="space-y-2" aria-live="polite">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="flex items-center gap-2 font-medium">
            {phase === "running" ? (
              <Spinner size="xs" />
            ) : failed.length > 0 || phase === "failed" ? (
              <CircleAlertIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
            ) : (
              <CircleCheckIcon aria-hidden className="size-4 shrink-0 text-void-gold-foreground" />
            )}
            {title}
          </h3>
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {gt`${{ done }} of ${{ total }}`}
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
          <div
            className="h-full rounded-full bg-void-gold transition-[width] duration-300 ease-out motion-reduce:transition-none"
            style={{ width: `${total === 0 ? 100 : Math.round((done / total) * 100)}%` }}
          />
        </div>
        {current === null ? null : (
          <p className="truncate text-muted-foreground text-xs">{nameOf(current)}</p>
        )}
      </div>
      {phase !== "running" && failed.length === 0 && phase !== "failed" ? (
        <p className="text-muted-foreground">
          {undoing
            ? gt`Your skills lie where they were before, and what was turned off is on again.`
            : gt`New threads see it at once. You can take it back at any time.`}
        </p>
      ) : null}
      {phase === "running" && problem !== null ? (
        <SettingsGroup>
          <VoidNotice placement="settings" tone="needs-you">
            {skillErrorText(problem)}
          </VoidNotice>
        </SettingsGroup>
      ) : null}
      {rows.length > 0 ? (
        <div className="space-y-1.5">
          {phase === "running" ? null : (
            <p className="text-muted-foreground">
              {undoing
                ? gt`These could not be put back. Nothing of them is lost.`
                : gt`These stayed as they were:`}
            </p>
          )}
          <SettingsGroup>
            {rows.map((result) => (
              <div key={result.id} className="flex items-start gap-2.5 px-3 py-2">
                {result.ok ? (
                  <CircleCheckIcon
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  />
                ) : (
                  <CircleAlertIcon
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0 text-warning-foreground"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="wrap-anywhere">{nameOf(result.id)}</div>
                  {result.ok ? null : (
                    <div className="text-muted-foreground text-xs">
                      {skillErrorText(result.error)}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </SettingsGroup>
        </div>
      ) : null}
    </div>
  );
}

function Choose({
  setup,
  view,
  hidden,
}: {
  readonly setup: SkillsSetup;
  readonly view: SkillsView;
  readonly hidden: ReadonlySet<string>;
}) {
  const gt = useGT();
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [keeps, setKeeps] = useState<ReadonlyMap<string, string>>(new Map());
  const [busy, setBusy] = useState(false);
  // Which plugins nobody needs is only known once the uses are counted. Asked once: a newer list must not change the
  // ticks meanwhile.
  const counting = isCounting(view);

  // Called from an effect, so it keeps one identity.
  const load = useStableCallback(async () => {
    const answer = await getSkills<SetupAnswer>("/setup");
    if (!answer.ok) {
      setProblem(answer.error);
      return;
    }
    const next = proposalOf(answer, view, hidden);
    setProposal(next);
    setTicked(suggestedKeys(next));
    setKeeps(new Map());
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the local service, outside React, once it can answer
  useEffect(() => {
    if (!counting) void load();
  }, [counting, load]);

  const start = async (choices: ReturnType<typeof choicesOf>) => {
    setBusy(true);
    setProblem(null);
    const error = await setup.start(choices);
    setBusy(false);
    if (error === null) return;
    // Something of it is no longer there, so the list is made anew.
    if (error === "unknown-id") await load();
    setProblem(error);
  };

  const rows = proposal ? [...proposal.adopt, ...proposal.off] : [];
  const choices = proposal ? choicesOf(proposal, ticked, keeps) : [];
  const nothing = proposal !== null && rows.length === 0;
  const list = (rows: readonly SetupRow[]) => (
    <SettingsGroup>
      {rows.map((row) => (
        <ChoiceRow
          key={`${row.kind}:${row.entries[0]!.key}`}
          row={row}
          view={view}
          ticked={ticked}
          disabled={busy}
          keep={keeps.get(row.entries[0]!.key)}
          onTick={(entries, on) => {
            const next = new Set(ticked);
            for (const { key } of entries)
              if (on) next.add(key);
              else next.delete(key);
            setTicked(next);
          }}
          onKeep={(id) => {
            const next = new Map(keeps);
            if (id === null) next.delete(row.entries[0]!.key);
            else next.set(row.entries[0]!.key, id);
            setKeeps(next);
          }}
        />
      ))}
    </SettingsGroup>
  );

  return (
    <>
      <WizardPanel>
        <div className="space-y-5">
          {problem === null ? null : (
            <SettingsGroup>
              <VoidNotice
                placement="settings"
                tone="needs-you"
                action={
                  proposal === null ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        setProblem(null);
                        void load();
                      }}
                    >
                      {gt`Try again`}
                    </Button>
                  ) : null
                }
              >
                {skillErrorText(problem)}
              </VoidNotice>
            </SettingsGroup>
          )}
          {proposal === null ? (
            problem === null ? (
              <p role="status" className="flex items-center gap-2 text-muted-foreground text-sm">
                <Spinner size="xs" tone="muted" />
                {counting
                  ? gt`Counting what Claude has used so far. Then you see what is worth taking over and what you can turn off.`
                  : gt`Looking through your skills…`}
              </p>
            ) : null
          ) : (
            <>
              {nothing ? (
                <p className="text-sm">
                  {gt`There is nothing left to take over. Your skills are where they belong.`}
                </p>
              ) : null}
              {proposal.adopt.length > 0 ? (
                <Group title={gt`Take over`} hint={gt`goes into the shared library`}>
                  {list(proposal.adopt)}
                </Group>
              ) : null}
              {proposal.off.length > 0 ? (
                <Group
                  title={gt`Turn off or hide`}
                  hint={gt`takes up space in every new Claude thread without helping there`}
                >
                  {list(proposal.off)}
                </Group>
              ) : null}
              <Kept
                proposal={proposal}
                action={
                  nothing ? null : (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void start([])}
                    >
                      {gt`Take over nothing`}
                    </Button>
                  )
                }
              />
            </>
          )}
        </div>
      </WizardPanel>
      <WizardFooter
        leading={
          nothing ? undefined : (
            <p className="max-w-md text-pretty text-muted-foreground text-xs">
              {gt`Everything is backed up first, and you can take it back. What you turn off is also missing in Claude Code outside Void Code.`}
            </p>
          )
        }
      >
        {nothing ? (
          <Button variant="void-gold" disabled={busy} onClick={() => void start([])}>
            {gt`Done`}
          </Button>
        ) : (
          <>
            <Button variant="ghost" disabled={busy} onClick={setup.close}>
              {gt`Later`}
            </Button>
            <Button
              variant="void-gold"
              disabled={busy || choices.length === 0}
              onClick={() => void start(choices)}
            >
              {busy ? <Spinner size="xs" /> : null}
              {gt`Take over`}
            </Button>
          </>
        )}
      </WizardFooter>
    </>
  );
}

function Group({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="space-y-2" aria-label={title}>
      <h3 className="font-medium text-sm">
        {title} <span className="ms-1 font-normal text-muted-foreground text-xs">{hint}</span>
      </h3>
      {children}
    </section>
  );
}

const NEWEST = "newest";

/** A few names, and how many more there are. */
function useNames() {
  const gt = useGT();
  const locale = useLocale();
  const join = (names: readonly string[]) =>
    new Intl.ListFormat(locale, { type: "conjunction" }).format(names);
  return {
    join,
    short: (names: readonly string[]) =>
      names.length <= 3
        ? names.join(", ")
        : gt`${{ names: names.slice(0, 3).join(", ") }} and ${{ count: names.length - 3 }} more`,
  };
}

function ChoiceRow({
  row,
  view,
  ticked,
  disabled,
  keep,
  onTick,
  onKeep,
}: {
  readonly row: SetupRow;
  readonly view: SkillsView;
  readonly ticked: ReadonlySet<string>;
  readonly disabled: boolean;
  /** The version chosen for a conflict; without one the newest is kept. */
  readonly keep: string | undefined;
  readonly onTick: (entries: readonly SetupEntry[], on: boolean) => void;
  readonly onKeep: (id: string | null) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const names = useNames();
  const contentId = useId();
  const { entries, kind } = row;
  const several = entries.length > 1;
  const [open, setOpen] = useState(kind === "own" && several);
  const { count, all, some } = rowTick(entries, ticked);
  const sources = names.join(
    [...new Set(entries.flatMap((entry) => entry.sources))].map((source) => sourceName(source)),
  );
  const title =
    kind === "own" && several ? gt`Your own skills` : names.short(entries.map(({ name }) => name));
  const plugins = view.plugins.filter(({ id }) => entries.some(({ key }) => key === id));
  const skills = plugins.reduce((sum, plugin) => sum + plugin.skills.length, 0);
  const services = [...new Set(plugins.flatMap((plugin) => plugin.mcpServers))];
  const about = {
    own: gt`From ${{ sources }}. They can still be used there.`,
    conflict: gt`In several places with different contents: ${{ sources }}`,
    cloud: gt`Created by you on claude.ai and copied to here. After that there are no more updates from claude.ai.`,
    plugins: `${plugins.length === 1 ? gt`Plugin` : gt`Plugins`}: ${[
      ...(skills === 0 ? [] : [skills === 1 ? gt`1 skill` : gt`${{ count: skills }} skills`]),
      ...(services.length === 0 ? [] : [gt`connections to ${{ services: names.short(services) }}`]),
    ].join(", ")}`,
    "cloud-off": gt`From claude.ai, and still there afterwards`,
    hide: gt`Hidden in Void Code only, needed by the Claude app`,
  }[kind];
  const cost = tokensText(
    entries.reduce((sum, entry) => sum + entry.tokens, 0),
    locale,
  );

  return (
    <div data-void-setup-row={kind}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 sm:flex-nowrap">
        <Checkbox
          checked={all}
          indeterminate={some}
          disabled={disabled}
          aria-label={title}
          onCheckedChange={(on) => onTick(entries, on)}
        />
        <div className={cn("min-w-0 flex-1", row.kind === "conflict" && "max-sm:basis-2/3")}>
          <div className="wrap-anywhere font-medium text-sm">{title}</div>
          <p className="text-muted-foreground text-xs">{about}</p>
        </div>
        {row.kind === "conflict" ? (
          <Select
            value={keep ?? NEWEST}
            disabled={disabled}
            onValueChange={(id) => onKeep(id === NEWEST ? null : id)}
          >
            <SelectTrigger
              size="sm"
              className="w-auto min-w-0 max-sm:ms-7"
              aria-label={gt`Which version of ${{ name: title }} to keep`}
            >
              <SelectValue>
                {(id: string) => {
                  const other = row.others.find((version) => version.id === id);
                  return other
                    ? gt`Keep the one from ${{ source: sourceName(other.source) }}`
                    : gt`Keep the newer one`;
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value={NEWEST}>
                {gt`Keep the newer one`}
                {row.newest ? (
                  <span className="ms-auto ps-4 text-muted-foreground">
                    {sourceName(row.newest)}
                  </span>
                ) : null}
              </SelectItem>
              {row.others.map(({ id, source }) => (
                <SelectItem key={id} value={id}>
                  {gt`Keep the one from ${{ source: sourceName(source) }}`}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : (
          <span className="shrink-0 text-end text-muted-foreground text-xs tabular-nums">
            {kind === "own" || kind === "cloud"
              ? several
                ? gt`${{ on: count }} of ${{ total: entries.length }}`
                : null
              : cost}
          </span>
        )}
        {several ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Show each of ${{ names: title }}`}
            aria-expanded={open}
            aria-controls={open ? contentId : undefined}
            onClick={() => setOpen(!open)}
          >
            <ChevronDownIcon
              className={cn(
                "transition-transform motion-reduce:transition-none",
                open && "rotate-180",
              )}
            />
          </Button>
        ) : null}
      </div>
      {open ? (
        <ul
          id={contentId}
          className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-x-4 gap-y-1.5 ps-10 pe-3 pb-2.5"
        >
          {entries.map((entry) => (
            <li key={entry.key} className="min-w-0">
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <Checkbox
                  className="mt-0.5"
                  checked={ticked.has(entry.key)}
                  disabled={disabled}
                  onCheckedChange={(on) => onTick([entry], on)}
                />
                <span className="wrap-anywhere min-w-0">{entry.name}</span>
              </label>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Kept({ proposal, action }: { readonly proposal: Proposal; readonly action: ReactNode }) {
  const gt = useGT();
  const contentId = useId();
  const names = useNames();
  const [open, setOpen] = useState(false);
  const { skills, plugins } = proposal.kept;
  const examples = [...skills.slice(0, plugins.length > 0 ? 2 : 3), ...plugins.slice(0, 1)];
  return (
    <section className="space-y-2" aria-label={gt`Stays as it is`}>
      <div className="flex items-baseline gap-3">
        <h3 className="min-w-0 flex-1 font-medium text-sm">
          {gt`Stays as it is`}{" "}
          <span className="ms-1 font-normal text-muted-foreground text-xs">
            {examples.length === 0
              ? gt`nothing`
              : gt`${{ skills: skills.length }} skills and ${{ plugins: plugins.length }} plugins, for example ${{ names: names.join(examples) }}`}
          </span>
        </h3>
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={open}
          aria-controls={open ? contentId : undefined}
          onClick={() => setOpen(!open)}
        >
          {open ? gt`Hide` : gt`Show`}
        </Button>
      </div>
      {open ? (
        <div id={contentId} className="space-y-3">
          {proposal.keep.length > 0 ? (
            <SettingsGroup>
              {proposal.keep.map(({ reason, names }) => (
                <div key={reason} className="px-3 py-2 text-xs">
                  <div className="text-muted-foreground">{keptReasonText(reason)}</div>
                  <div className="wrap-anywhere">{names.join(", ")}</div>
                </div>
              ))}
            </SettingsGroup>
          ) : null}
          {action}
        </div>
      ) : null}
    </section>
  );
}
