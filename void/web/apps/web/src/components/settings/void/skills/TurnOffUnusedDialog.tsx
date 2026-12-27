// Void Code: "Turn off unused …": the skills and plugins Claude never used, as a list to tick before anything happens.
// It only turns off; nothing is deleted.
import { useGT, useLocale } from "gt-react";
import { useState } from "react";

import { Button } from "../../../ui/button";
import { Checkbox } from "../../../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../../ui/dialog";
import { Spinner } from "../../../ui/spinner";
import { SettingsGroup } from "../../SettingsGroup";
import {
  isTakingOver,
  unusedOf,
  type Skill,
  type SkillPlugin,
  type SkillsView,
} from "./skills.logic";
import { sourceName, tokensText } from "./skillTexts";
import type { SkillActions } from "./useSkillActions";

/** The button, shown while there is something unused, with its dialog. */
export function TurnOffUnused({
  view,
  actions,
  hidden,
}: {
  readonly view: SkillsView;
  readonly actions: SkillActions;
  readonly hidden: ReadonlySet<string>;
}) {
  const gt = useGT();
  // The list as it was on opening: it must not shrink under the pointer while the switching goes on.
  const [unused, setUnused] = useState<ReturnType<typeof unusedOf> | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const now = unusedOf(view, hidden);
  const some = now.skills.length + now.plugins.length > 0;

  const turnOff = async (ids: readonly string[]) => {
    setBusy(true);
    // What did not work is said in a message, and its row still shows it as on.
    await actions.turn(ids, false);
    setBusy(false);
    setOpen(false);
  };

  return (
    <>
      {some ? (
        <Button
          size="xs"
          variant="outline"
          disabled={isTakingOver(view)}
          onClick={() => {
            setUnused(now);
            setOpen(true);
          }}
        >
          {gt`Turn off unused …`}
        </Button>
      ) : null}
      <Dialog open={open} onOpenChange={(next) => (busy ? undefined : setOpen(next))}>
        <DialogPopup>
          {unused ? (
            <UnusedList
              skills={unused.skills}
              plugins={unused.plugins}
              busy={busy}
              onTurnOff={(ids) => void turnOff(ids)}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}

function UnusedList({
  skills,
  plugins,
  busy,
  onTurnOff,
}: {
  readonly skills: readonly Skill[];
  readonly plugins: readonly SkillPlugin[];
  readonly busy: boolean;
  readonly onTurnOff: (ids: readonly string[]) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const all = [...plugins, ...skills];
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set(all.map(({ id }) => id)));
  const chosen = all.filter(({ id }) => ticked.has(id));
  const groups = [
    { title: gt`Plugins`, entries: plugins },
    { title: gt`Skills`, entries: skills },
  ].filter(({ entries }) => entries.length > 0);

  const toggle = (id: string, on: boolean) => {
    const next = new Set(ticked);
    if (on) next.add(id);
    else next.delete(id);
    setTicked(next);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`Turn off unused`}</DialogTitle>
        <DialogDescription>
          {gt`Claude has never used these. They are only turned off, and you can turn them on again at any time.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {groups.map(({ title, entries }) => (
          <section key={title} className="space-y-1.5" aria-label={title}>
            <h3 className="font-medium text-foreground text-sm">{title}</h3>
            <SettingsGroup>
              {entries.map((entry) => (
                <label
                  key={entry.id}
                  className="flex cursor-pointer items-start gap-3 px-3 py-2 text-sm"
                >
                  <Checkbox
                    className="mt-0.5"
                    checked={ticked.has(entry.id)}
                    disabled={busy}
                    onCheckedChange={(checked) => toggle(entry.id, checked)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="wrap-anywhere text-foreground">{entry.name}</span>
                    {"source" in entry ? (
                      <span className="ms-2 text-muted-foreground text-xs">
                        {sourceName(entry.source)}
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-muted-foreground text-xs leading-5 tabular-nums">
                    {tokensText(entry.tokens, locale)}
                  </span>
                </label>
              ))}
            </SettingsGroup>
          </section>
        ))}
        <p className="text-muted-foreground text-xs">
          {gt`Only Claude's uses are counted. What you turn off is also missing in Claude Code outside Void Code, and skills from the library are missing in your other providers.`}
        </p>
      </DialogPanel>
      <DialogFooter variant="bare">
        <DialogClose render={<Button variant="ghost" disabled={busy} />}>{gt`Cancel`}</DialogClose>
        <Button
          data-slot="dialog-action"
          variant="void-gold"
          disabled={chosen.length === 0 || busy}
          onClick={() => onTurnOff(chosen.map(({ id }) => id))}
        >
          {busy ? <Spinner size="xs" /> : null}
          {gt`Turn off ${{ count: chosen.length }}`}
        </Button>
      </DialogFooter>
    </>
  );
}
