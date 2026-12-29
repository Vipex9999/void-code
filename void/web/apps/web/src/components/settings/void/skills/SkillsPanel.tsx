// Void Code: Skills & Plugins, every skill and Claude plugin on this computer in one place. The panel draws no page
// frame and knows nothing of the menu around it; its route does that (routes/_chat.settings.skills.tsx).
import { Tabs } from "@base-ui/react/tabs";
import { useGT, useLocale, useMessages } from "gt-react";
import { BookOpenIcon, CompassIcon, DownloadIcon, SearchIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { isElectron } from "~/env";
import { Button } from "../../../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../../ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../../ui/select";
import { Skeleton } from "../../../ui/skeleton";
import { Spinner } from "../../../ui/spinner";
import { VoidIcon } from "../../../void/ui/VoidIcon";
import { VoidNotice } from "../../../void/ui/VoidNotice";
import { SettingsGroup } from "../../SettingsGroup";
import { SettingsUnavailableGroup } from "../../settingsLayout";
import { ArchivedSkills } from "./ArchivedSkills";
import { missingCount } from "./discover.logic";
import { DiscoverPanel, type StartThread } from "./DiscoverPanel";
import { PluginRow } from "./PluginRow";
import { Question } from "./Question";
import { SkillDetails } from "./SkillDetails";
import { SkillRow } from "./SkillRow";
import {
  isCounting,
  isTakingOver,
  SKILL_SORTS,
  skillsSummary,
  sortPlugins,
  sortProblems,
  sourcesOf,
  visibleSkills,
  withNewVersion,
  type SkillFilter,
  type SkillProblem,
  type SkillSort,
  type SkillsView,
} from "./skills.logic";
import { skillErrorText, skillProblemText, sourceName, tokensText } from "./skillTexts";
import { SkillsSetupDialog } from "./SkillsSetupDialog";
import { TurnOffUnused } from "./TurnOffUnusedDialog";
import { UpdateReview } from "./UpdateReview";
import { useDiscover } from "./useDiscover";
import { useHideInVoid, type HideInVoid } from "./useHideInVoid";
import { useSkillActions, type SkillActions } from "./useSkillActions";
import { useSkillMenuRefresh } from "./useSkillMenuRefresh";
import { useSkills, type SkillsHandle } from "./useSkills";
import { useSkillsSetup, type SkillsSetup } from "./useSkillsSetup";

const TAB =
  "-mb-px flex cursor-pointer items-baseline gap-1.5 border-transparent border-b-2 px-0.5 pb-2 font-medium text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-active:border-void-gold-foreground data-active:text-foreground";

export type SkillsTab = "skills" | "discover" | "plugins";

/** The service answers the desktop app only; a browser says so instead (`desktop` differs in tests alone). */
export function SkillsPanel({
  desktop = isElectron,
  setup: asked = false,
  onSetupClose,
  tab: firstTab = "skills",
  query: firstQuery = "",
  onTab,
  onStartThread,
}: {
  readonly desktop?: boolean;
  /** Opened to take skills over (?setup=skills). */
  readonly setup?: boolean;
  readonly onSetupClose?: () => void;
  /** Where the page opens, and what is searched for there (?tab=discover&q=…). */
  readonly tab?: SkillsTab;
  readonly query?: string;
  readonly onTab?: (tab: SkillsTab) => void;
  /** Opens a new thread with these words in it. */
  readonly onStartThread?: StartThread | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const refreshMenu = useSkillMenuRefresh();
  const handle = useSkills(desktop, refreshMenu);
  const actions = useSkillActions(handle);
  const { view, problem } = handle;
  const hiding = useHideInVoid(view?.skills ?? [], refreshMenu);
  const setup = useSkillsSetup(handle, hiding, asked, onSetupClose);
  const [tab, setTab] = useState<SkillsTab>(firstTab);
  const [wanted, setWanted] = useState(firstQuery);
  // The skill whose details are open; every tab can open them.
  const [details, setDetails] = useState<string | null>(null);
  const turnTo = (next: SkillsTab) => {
    setTab(next);
    onTab?.(next);
  };
  const discover = (query: string) => {
    setWanted(query);
    turnTo("discover");
  };

  return (
    <section className="space-y-4" aria-labelledby="void-skills-title" data-void-skills="">
      <header className="space-y-1 px-3 sm:px-4">
        <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
          <h2
            id="void-skills-title"
            className="flex items-center gap-2 font-semibold text-base text-foreground"
          >
            <VoidIcon icon={BookOpenIcon} on />
            {gt`Skills & plugins`}
          </h2>
          {view === null || !desktop ? null : (
            <Button size="xs" variant="outline" onClick={setup.show}>
              {gt`Take over skills …`}
            </Button>
          )}
        </div>
        <p className="text-pretty text-muted-foreground text-xs">
          {gt`Instructions your agents look up when they need them. Kept once, for every provider.`}
        </p>
      </header>
      {!desktop ? (
        <SettingsGroup>
          <SettingsUnavailableGroup
            message={gt`Skills are files on this computer. Open the Void Code desktop app to manage them.`}
          >
            {null}
          </SettingsUnavailableGroup>
        </SettingsGroup>
      ) : view === null ? (
        problem === null ? (
          <LoadingRows />
        ) : (
          <SettingsGroup data-void-skills-state="unreachable">
            <VoidNotice
              placement="settings"
              tone="needs-you"
              action={
                <Button size="xs" variant="outline" onClick={() => void handle.refresh()}>
                  {gt`Try again`}
                </Button>
              }
            >
              {skillErrorText(problem, m)}
            </VoidNotice>
          </SettingsGroup>
        )
      ) : (
        <Tabs.Root
          value={tab}
          onValueChange={(value) => turnTo(value as SkillsTab)}
          className="space-y-3"
        >
          <Tabs.List className="flex gap-5 border-border/60 border-b px-3 max-[24rem]:gap-3 max-[24rem]:px-1 sm:px-4">
            <Tabs.Tab value="skills" className={TAB}>
              {gt`Skills`}
              <Count of={view.skills.length} />
            </Tabs.Tab>
            <Tabs.Tab value="discover" className={TAB}>
              {gt`Discover`}
            </Tabs.Tab>
            <Tabs.Tab value="plugins" className={TAB}>
              {gt`Plugins`}
              <Count of={view.plugins.length} />
            </Tabs.Tab>
          </Tabs.List>
          <Notices view={view} problem={problem} setup={setup} />
          <Tabs.Panel value="skills" className="space-y-3 outline-none">
            <SkillsList
              view={view}
              actions={actions}
              hiding={hiding}
              change={handle.change}
              onDetails={setDetails}
              onDiscover={discover}
            />
            <ArchivedSkills view={view} actions={actions} />
          </Tabs.Panel>
          <Tabs.Panel value="discover" className="space-y-3 outline-none">
            <DiscoverPanel
              view={view}
              query={wanted}
              onQuery={setWanted}
              change={handle.change}
              onShow={setDetails}
              onStartThread={onStartThread}
            />
          </Tabs.Panel>
          <Tabs.Panel value="plugins" className="space-y-3 outline-none">
            <PluginsList view={view} actions={actions} hiding={hiding} />
          </Tabs.Panel>
          <p className="px-3 text-muted-foreground text-xs sm:px-4">
            {gt`Changes are certain in new threads. A thread that is already running may keep its old list.`}
          </p>
          <TakenOver setup={setup} view={view} />
          <OtherProblems problems={sortProblems(view.problems).others} />
          <SkillDetails
            id={details}
            view={view}
            actions={actions}
            change={handle.change}
            onClose={() => setDetails(null)}
          />
          <SkillsSetupDialog setup={setup} view={view} problem={problem} hidden={hiding.hidden} />
        </Tabs.Root>
      )}
    </section>
  );
}

function Count({ of }: { readonly of: number }) {
  return (
    <span className="font-normal text-muted-foreground text-xs tabular-nums max-[24rem]:hidden">
      {of}
    </span>
  );
}

function LoadingRows() {
  const gt = useGT();
  return (
    <SettingsGroup
      role="status"
      aria-label={gt`Looking for skills…`}
      data-void-skills-state="loading"
    >
      {[0, 1, 2, 3, 4].map((row) => (
        <div key={row} className="flex items-center gap-4 px-3 py-3 sm:px-4">
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-36" />
            <Skeleton className="h-3 w-4/5" />
          </div>
          <Skeleton shape="pill" className="h-4 w-7" />
        </div>
      ))}
    </SettingsGroup>
  );
}

/** What the user has to know at once: skills being taken over, an old list, and what stands in the way of switching. */
function Notices({
  view,
  problem,
  setup,
}: {
  readonly view: SkillsView;
  readonly problem: string | null;
  readonly setup: SkillsSetup;
}) {
  const gt = useGT();
  const m = useMessages();
  const { step } = setup;
  const undoing = "operation" in step && step.operation.kind === "undo";
  const progress =
    step.step === "running"
      ? undoing
        ? gt`Skills are being put back: ${{ done: step.operation.done }} of ${{ total: step.operation.total }}`
        : gt`Skills are being taken over: ${{ done: step.operation.done }} of ${{ total: step.operation.total }}`
      : step.step === "finished"
        ? undoing
          ? gt`Your skills have been put back.`
          : gt`Your skills have been taken over.`
        : null;
  const lines = [
    ...(problem === null ? [] : [skillErrorText(problem, m)]),
    ...sortProblems(view.problems).urgent.map((entry) => skillProblemText(entry, m)),
  ];
  if (lines.length === 0 && progress === null) return null;
  return (
    <SettingsGroup>
      {progress === null ? null : (
        <VoidNotice
          placement="settings"
          icon={step.step === "running" ? <Spinner size="xs" tone="muted" /> : undefined}
          action={
            <Button size="xs" variant="outline" onClick={setup.show}>
              {gt`Show`}
            </Button>
          }
        >
          {progress}
        </VoidNotice>
      )}
      {lines.map((line) => (
        <VoidNotice key={line} placement="settings" tone="needs-you">
          {line}
        </VoidNotice>
      ))}
    </SettingsGroup>
  );
}

/** When skills were taken over, and the way back. */
function TakenOver({ setup, view }: { readonly setup: SkillsSetup; readonly view: SkillsView }) {
  const gt = useGT();
  const locale = useLocale();
  const [asking, setAsking] = useState(false);
  const { backupAt } = view.setup;
  if (!setup.canUndo || isTakingOver(view)) return null;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(backupAt ?? 0);
  return (
    <p className="flex flex-wrap items-center gap-x-2 px-3 text-muted-foreground text-xs sm:px-4">
      {backupAt === null
        ? gt`Taking over hid skills in Void Code.`
        : gt`Skills were taken over on ${{ date }}.`}
      <Button size="xs" variant="link" onClick={() => setAsking(true)}>
        {gt`Undo taking over …`}
      </Button>
      <Question
        open={asking}
        title={gt`Undo taking over?`}
        confirm={gt`Undo`}
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          void setup.undo();
        }}
      >
        {gt`Your skills go back to where they were, and what was turned off or hidden is there again.`}
      </Question>
    </p>
  );
}

function OtherProblems({ problems }: { readonly problems: readonly SkillProblem[] }) {
  const gt = useGT();
  const m = useMessages();
  if (problems.length === 0) return null;
  return (
    <Collapsible className="mx-3 sm:mx-4">
      <CollapsibleTrigger className="rounded-sm text-muted-foreground text-xs underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring">
        {problems.length === 1 ? gt`Show 1 note` : gt`Show ${{ count: problems.length }} notes`}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ul className="space-y-1 pt-1.5 text-muted-foreground text-xs [overflow-wrap:anywhere]">
          {problems.map((problem) => (
            <li key={`${problem.source}:${problem.name}:${problem.code}`}>
              {skillProblemText(problem, m)}
            </li>
          ))}
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** The line between the search and the list: a sentence, and at its end what can be done with the whole list. */
export function ListSummary({
  counting,
  children,
  action,
}: {
  readonly counting: boolean;
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  const gt = useGT();
  return (
    <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-2 px-3 text-muted-foreground text-xs sm:px-4">
      <span>{children}</span>
      {counting ? (
        <span role="status" className="flex items-center gap-1.5">
          <Spinner size="xs" tone="muted" />
          {gt`Counting uses…`}
        </span>
      ) : null}
      {action ? <span className="ms-auto">{action}</span> : null}
    </div>
  );
}

interface ListProps {
  readonly view: SkillsView;
  readonly actions: SkillActions;
  readonly hiding: HideInVoid;
}

function PluginsList({ view, actions, hiding }: ListProps) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const counting = isCounting(view);
  const on = view.plugins.filter((plugin) => plugin.on);
  if (view.plugins.length === 0)
    return (
      <Empty size="compact" data-void-skills-state="empty">
        <EmptyHeader>
          <EmptyTitle>{gt`No plugins yet`}</EmptyTitle>
          <EmptyDescription>{gt`Claude's plugins show up here by themselves.`}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <>
      <ListSummary
        counting={counting}
        action={<TurnOffUnused view={view} actions={actions} hidden={hiding.hidden} />}
      >
        {gt`${{ on: on.length }} of ${{ total: view.plugins.length }} on`}
        {" · "}
        {gt`in Claude ${{
          tokens: tokensText(
            on.reduce((sum, plugin) => sum + plugin.tokens, 0),
            locale,
            m,
          ),
        }} per new thread`}
      </ListSummary>
      <SettingsGroup>
        {sortPlugins(view.plugins, locale).map((plugin) => (
          <PluginRow
            key={plugin.id}
            plugin={plugin}
            pending={actions.pending.get(plugin.id)}
            locked={isTakingOver(view)}
            counting={counting}
            now={view.scannedAt}
            onSwitch={(next) => void actions.turn([plugin.id], next)}
          />
        ))}
      </SettingsGroup>
    </>
  );
}

function SkillsList({
  view,
  actions,
  hiding,
  change,
  onDetails,
  onDiscover,
}: ListProps & {
  readonly change: SkillsHandle["change"];
  readonly onDetails: (id: string) => void;
  /** Goes on with the search among the skills one can install. */
  readonly onDiscover: (query: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [filter, setFilter] = useState<SkillFilter>({ query: "", source: "all", sort: "used" });
  // The skill whose newer version is shown below its row, and whether only those that have one are listed.
  const [reviewed, setReviewed] = useState<string | null>(null);
  const [asked, setNewOnly] = useState(false);
  const news = withNewVersion(view.skills);
  const newOnly = asked && news.length > 0;
  const sources = sourcesOf(view.skills);
  // The last skill of the chosen source may have gone in the meantime.
  const source = sources.some((entry) => entry.source === filter.source) ? filter.source : "all";
  const shown = newOnly
    ? visibleSkills(news, { query: "", source: "all", sort: filter.sort }, locale)
    : visibleSkills(view.skills, { ...filter, source }, locale);
  const summary = skillsSummary(view.skills, hiding.hidden);
  const counting = isCounting(view);
  const sortNames: Readonly<Record<SkillSort, string>> = {
    used: gt`Most used`,
    recent: gt`Last used`,
    name: gt`Name`,
    tokens: gt`Most tokens`,
  };
  const sourceLabel = (value: SkillFilter["source"]) =>
    value === "all" ? gt({ context: "every origin of a skill" })`All` : sourceName(value, m);

  if (view.skills.length === 0)
    return (
      <Empty size="compact" data-void-skills-state="empty">
        <EmptyHeader>
          <EmptyTitle>{gt`No skills yet`}</EmptyTitle>
          <EmptyDescription>
            {gt`Skills from Claude, Codex, Antigravity, Gemini CLI and OpenCode show up here by themselves.`}
          </EmptyDescription>
          <Button className="mt-4" size="xs" variant="outline" onClick={() => onDiscover("")}>
            <CompassIcon />
            {gt`Discover skills`}
          </Button>
        </EmptyHeader>
      </Empty>
    );

  return (
    <>
      {news.length === 0 ? null : (
        <SettingsGroup>
          <VoidNotice
            placement="settings"
            icon={<DownloadIcon />}
            action={
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setNewOnly(!newOnly);
                  setReviewed(newOnly || news.length > 1 ? null : news[0]!.id);
                }}
              >
                {newOnly ? gt`Show all skills` : news.length === 1 ? gt`Look` : gt`Show only these`}
              </Button>
            }
          >
            <span className="text-foreground">
              {news.length === 1
                ? gt`There is a new version of 1 skill.`
                : gt`There is a new version of ${{ count: news.length }} skills.`}
            </span>
          </VoidNotice>
        </SettingsGroup>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="min-w-52 flex-1">
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={gt`Search skills`}
            placeholder={gt`Search skills`}
            value={filter.query}
            onChange={(event) => {
              setNewOnly(false);
              setFilter({ ...filter, query: event.target.value });
            }}
          />
        </InputGroup>
        <Select
          value={source}
          onValueChange={(value) => {
            setNewOnly(false);
            setFilter({ ...filter, source: value ?? "all" });
          }}
        >
          <SelectTrigger className="w-auto min-w-0">
            <span className="text-muted-foreground max-sm:sr-only">{gt`Origin:`}</span>
            <SelectValue>{sourceLabel}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value="all">{sourceLabel("all")}</SelectItem>
            {sources.map((entry) => (
              <SelectItem key={entry.source} value={entry.source}>
                {sourceName(entry.source, m)}
                <span className="ms-auto ps-4 text-muted-foreground tabular-nums">
                  {entry.count}
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Select
          value={filter.sort}
          onValueChange={(value) => setFilter({ ...filter, sort: value ?? "used" })}
        >
          <SelectTrigger className="w-auto min-w-0">
            <span className="text-muted-foreground max-sm:sr-only">{gt`Sorted:`}</span>
            <SelectValue>{(value: SkillSort) => sortNames[value]}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {SKILL_SORTS.map((sort) => (
              <SelectItem key={sort} value={sort}>
                {sortNames[sort]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <ListSummary
        counting={counting}
        action={<TurnOffUnused view={view} actions={actions} hidden={hiding.hidden} />}
      >
        {gt`${{ on: summary.on }} of ${{ total: summary.total }} on`}
        {" · "}
        {gt`in Claude ${{ tokens: tokensText(summary.tokens, locale, m) }} per new thread`}
      </ListSummary>
      <p role="status" className="sr-only">
        {gt`${{ count: shown.length }} shown`}
      </p>
      {shown.length === 0 ? (
        <Empty size="compact" data-void-skills-state="no-match">
          <EmptyHeader>
            <EmptyTitle>{gt`Nothing found`}</EmptyTitle>
            <EmptyDescription>
              <Button
                size="xs"
                variant="outline"
                onClick={() => setFilter({ ...filter, query: "", source: "all" })}
              >
                {gt`Show all skills`}
              </Button>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <SettingsGroup>
          {shown.map((skill) => (
            <SkillRow
              key={skill.id}
              skill={skill}
              pending={actions.pending.get(skill.id)}
              locked={isTakingOver(view)}
              counting={counting}
              now={view.scannedAt}
              hidden={hiding.hidden.has(skill.id)}
              onHide={hiding.saving ? undefined : (hide) => void hiding.setHidden([skill], hide)}
              onSwitch={(on) => void actions.turn([skill.id], on)}
              onShare={(on) => void actions.share(skill.id, on)}
              onOpenFolder={() => void actions.openFolder(skill.id)}
              onDetails={() => onDetails(skill.id)}
              onReview={() => setReviewed(skill.id)}
              below={
                reviewed === skill.id ? (
                  <UpdateReview
                    id={skill.id}
                    name={skill.name}
                    change={change}
                    locked={isTakingOver(view)}
                    onClose={() => setReviewed(null)}
                  />
                ) : null
              }
            />
          ))}
        </SettingsGroup>
      )}
      <MoreToInstall view={view} query={filter.query} onDiscover={onDiscover} />
    </>
  );
}

/** What was searched for can also be found among the skills one can install. */
function MoreToInstall({
  view,
  query,
  onDiscover,
}: {
  readonly view: SkillsView;
  readonly query: string;
  readonly onDiscover: (query: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const asked = query.trim().length >= 3;
  const { answer } = useDiscover({ active: asked, query, locale });
  const count = answer === null ? 0 : missingCount(answer, view.skills);
  if (!asked || count === 0) return null;
  return (
    <p className="px-3 sm:px-4">
      <Button size="xs" variant="outline" onClick={() => onDiscover(query)}>
        <CompassIcon />
        {count === 1 ? gt`1 more to install` : gt`${{ count }} more to install`}
      </Button>
    </p>
  );
}
