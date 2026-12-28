// Void Code: the skills that were put away, in a quiet place below the list and closed until asked for. Each one can
// be brought back or looked at in its folder; nothing here deletes anything.
import { useGT, useLocale, useMessages } from "gt-react";
import { ChevronDownIcon, FolderOpenIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../../ui/collapsible";
import { SettingsGroup } from "../../SettingsGroup";
import { isTakingOver, type SkillsView } from "./skills.logic";
import { sourceName, whenText } from "./skillTexts";
import type { SkillActions } from "./useSkillActions";

export function ArchivedSkills({
  view,
  actions,
}: {
  readonly view: SkillsView;
  readonly actions: SkillActions;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  // Which one is on its way back: a second click must not ask for it again.
  const [bringing, setBringing] = useState<string | null>(null);
  if (view.archived.length === 0) return null;
  const locked = bringing !== null || isTakingOver(view);
  return (
    <Collapsible data-void-skills-archived="">
      <CollapsibleTrigger className="mx-3 flex cursor-pointer items-center gap-1 rounded-sm text-muted-foreground text-xs hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:mx-4 [&[data-panel-open]>svg]:rotate-180">
        {gt`Archived (${{ count: view.archived.length }})`}
        <ChevronDownIcon
          aria-hidden
          className="size-3.5 transition-transform motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <SettingsGroup className="mt-2">
          {view.archived.map(({ changeId, name, source, at }) => (
            <div
              key={changeId}
              data-void-archived={name}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 sm:px-4"
            >
              <div className="min-w-0 flex-1 basis-40">
                <p className="font-medium text-foreground text-sm [overflow-wrap:anywhere]">
                  {name}
                </p>
                <p className="text-muted-foreground text-xs leading-normal">
                  {[
                    sourceName(source, m),
                    gt`archived ${{ when: whenText(at, view.scannedAt, locale, m) }}`,
                  ].join(" · ")}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={locked}
                  aria-label={gt`Bring back ${{ name }}`}
                  onClick={() => {
                    setBringing(changeId);
                    void actions.restore(changeId, name).finally(() => setBringing(null));
                  }}
                >
                  {gt`Bring back`}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={gt`Open folder of ${{ name }}`}
                  onClick={() => void actions.openArchived(changeId)}
                >
                  <FolderOpenIcon />
                  {gt`Open folder`}
                </Button>
              </div>
            </div>
          ))}
        </SettingsGroup>
      </CollapsiblePanel>
    </Collapsible>
  );
}
