// Void Code: the tab "Discover": skills one can install, found by what somebody types. Installing always leads through
// the window that shows a skill first (InstallDialog.tsx).
import { useGT, useLocale, useMessages } from "gt-react";
import { BookOpenIcon, ChevronRightIcon, LinkIcon, PenToolIcon, SearchIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Button } from "../../../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../../ui/input-group";
import { Skeleton } from "../../../ui/skeleton";
import { Toggle } from "../../../ui/toggle";
import { VoidNotice } from "../../../void/ui/VoidNotice";
import { SettingsGroup } from "../../SettingsGroup";
import {
  DISCOVER_CATEGORIES,
  hereAs,
  looksLikeLink,
  type DiscoverAnswer,
  type DiscoverCategory,
} from "./discover.logic";
import { DiscoverLine, DiscoverRow, Marked } from "./DiscoverRow";
import { InstallDialog, type InstallRequest } from "./InstallDialog";
import { isTakingOver, visibleSkills, type SkillsView } from "./skills.logic";
import { categoryName, skillErrorText, sourceName, whenText } from "./skillTexts";
import { useDiscover } from "./useDiscover";
import type { SkillsHandle } from "./useSkills";

/** What opens a new thread with these words in it. */
export type StartThread = (prompt: string) => void;

export function DiscoverPanel({
  view,
  query,
  onQuery,
  change,
  onShow,
  onStartThread,
}: {
  readonly view: SkillsView;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly change: SkillsHandle["change"];
  /** Shows a skill that is there. */
  readonly onShow: (id: string) => void;
  /** Left out where no thread can be started. */
  readonly onStartThread: StartThread | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [category, setCategory] = useState<DiscoverCategory | null>(null);
  const [request, setRequest] = useState<InstallRequest | null>(null);
  const { answer, problem } = useDiscover({ query, category, locale });
  const asked = query.trim() !== "";
  const locked = isTakingOver(view);
  const offered = new Set(
    answer?.skills.map((skill) => hereAs(skill, view.skills)?.id).filter((id) => id !== undefined),
  );
  const own = asked
    ? visibleSkills(view.skills, { query, source: "all", sort: "used" }, locale)
        .filter(({ id }) => !offered.has(id))
        .slice(0, 3)
    : [];

  // Somebody may paste the link where they search.
  const fromLink = () => setRequest({ link: looksLikeLink(query) ? query.trim() : "" });

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="min-w-52 flex-1">
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={gt`Search skills to install`}
            placeholder={gt`What should your agent be able to do? For example: merge PDFs`}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
          />
        </InputGroup>
        <Button variant="outline" disabled={locked} onClick={fromLink}>
          <LinkIcon />
          {gt`GitHub link …`}
        </Button>
      </div>
      <div className="flex flex-wrap gap-1 px-1" role="group" aria-label={gt`Categories`}>
        {[null, ...DISCOVER_CATEGORIES].map((entry) => (
          <Toggle
            key={entry ?? "all"}
            size="segmented"
            variant="pill"
            pressed={category === entry}
            onPressedChange={() => setCategory(entry)}
          >
            {categoryName(entry, m)}
          </Toggle>
        ))}
      </div>
      {problem === null ? null : (
        <SettingsGroup>
          <VoidNotice placement="settings" tone="needs-you">
            {skillErrorText(problem, m)}
          </VoidNotice>
        </SettingsGroup>
      )}
      {answer === null ? (
        problem === null ? (
          <Waiting />
        ) : null
      ) : (
        <Section title={<Heading answer={answer} asked={asked} category={category} />}>
          {answer.skills.length === 0 ? (
            <p className="px-3 py-6 text-center text-muted-foreground text-sm sm:px-4">
              {gt`There is nothing for this yet.`}
            </p>
          ) : (
            answer.skills.map((skill) => (
              <DiscoverRow
                key={skill.id}
                skill={skill}
                query={query}
                here={hereAs(skill, view.skills)}
                locked={locked}
                onLook={() =>
                  setRequest({ id: skill.id, title: skill.title, text: skill.text, by: skill.by })
                }
                onShow={onShow}
              />
            ))
          )}
        </Section>
      )}
      {own.length === 0 ? null : (
        <Section title={gt`You have already`}>
          {own.map((skill) => (
            <DiscoverLine
              key={skill.id}
              icon={BookOpenIcon}
              on
              title={<Marked text={skill.name} query={query} />}
              facts={[sourceName(skill.source, m)]}
              action={
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={gt`Show ${{ name: skill.name }}`}
                  onClick={() => onShow(skill.id)}
                >
                  <span className="@max-md:hidden">{gt`Show`}</span>
                  <ChevronRightIcon />
                </Button>
              }
            >
              <Marked text={skill.description} query={query} />
            </DiscoverLine>
          ))}
        </Section>
      )}
      {!asked ? null : (
        <Section title={gt`Not what you need?`}>
          <DiscoverLine
            icon={LinkIcon}
            title={gt`Get a skill from GitHub`}
            action={
              <Button size="xs" variant="outline" disabled={locked} onClick={fromLink}>
                {gt`Paste link …`}
              </Button>
            }
          >
            {gt`Paste the link to a skill. Void Code checks it more strictly than the ones in the list.`}
          </DiscoverLine>
          {onStartThread === undefined ? null : (
            <DiscoverLine
              icon={PenToolIcon}
              title={gt`Have one made`}
              action={
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    onStartThread(
                      [
                        gt`Write a new skill for me and put it into Void Code's library: a folder of its own in .agents/skills in my user folder.`,
                        gt`It should be able to do this: ${{ wish: query.trim() }}`,
                        gt`Ask me first about anything that is unclear.`,
                      ].join("\n\n"),
                    )
                  }
                >
                  {gt`Open thread`}
                </Button>
              }
            >
              {gt`Say in a new thread what the skill should do. Your agent writes it.`}
            </DiscoverLine>
          )}
        </Section>
      )}
      <InstallDialog
        request={request}
        change={change}
        locked={locked}
        onShow={onShow}
        onClose={() => setRequest(null)}
      />
    </>
  );
}

function Section({ title, children }: { readonly title: ReactNode; readonly children: ReactNode }) {
  const id = useId();
  return (
    <section className="space-y-2 pt-1" aria-labelledby={id}>
      <h3 id={id} className="px-3 font-medium text-foreground text-xs sm:px-4">
        {title}
      </h3>
      <SettingsGroup>{children}</SettingsGroup>
    </section>
  );
}

/** What the list below is, and at its end how large the whole one is, or where the search takes place. */
function Heading({
  answer,
  asked,
  category,
}: {
  readonly answer: DiscoverAnswer;
  readonly asked: boolean;
  readonly category: DiscoverCategory | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const number = (value: number) => new Intl.NumberFormat(locale).format(value);
  const { found, skills, count, makers, at } = answer;
  const [now] = useState(Date.now);
  return (
    <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
      <span role="status">
        {asked
          ? found === 1
            ? gt`1 hit`
            : gt`${{ count: number(found) }} hits`
          : category === null
            ? gt`Good to start with`
            : categoryName(category, m)}
      </span>
      <span className="font-normal text-muted-foreground">
        {skills.length < found
          ? gt`${{ shown: number(skills.length) }} of ${{ total: number(found) }} shown. Search to find the others.`
          : asked
            ? gt`The search runs on your PC. What you type stays here.`
            : gt`${{ count: number(count) }} skills by ${{ makers: number(makers) }} makers · list from ${{ when: whenText(at, now, locale, m) }}`}
      </span>
    </span>
  );
}

function Waiting() {
  const gt = useGT();
  return (
    <SettingsGroup role="status" aria-label={gt`Looking for skills…`}>
      {[0, 1, 2, 3].map((row) => (
        <div key={row} className="space-y-2 px-3 py-3 sm:px-4">
          <Skeleton className="h-3.5 w-36" />
          <Skeleton className="h-3 w-3/5" />
        </div>
      ))}
    </SettingsGroup>
  );
}
