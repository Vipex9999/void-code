// Void Code: one skill in the list: its name, where it comes from, one line on what it is for, how often Claude used
// it, a menu and the switch.
import { useGT, useLocale } from "gt-react";
import { EllipsisIcon, FolderOpenIcon, Undo2Icon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../../../lib/utils";
import { Button } from "../../../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../../../ui/menu";
import { Switch } from "../../../ui/switch";
import { isKeptOutOfClaude, usageOf, type Skill } from "./skills.logic";
import { sourceName, splitSkillId, usageLines } from "./skillTexts";

/** The parts a skill and a plugin share: text at the left, two short lines, then the controls. */
export function ListRow({
  name,
  facts,
  description,
  lines,
  off,
  children,
  ...marker
}: {
  readonly name: ReactNode;
  readonly facts: readonly string[];
  readonly description: string;
  readonly lines: readonly [string, string];
  readonly off: boolean;
  readonly children: ReactNode;
  readonly "data-void-skill"?: string;
  readonly "data-void-plugin"?: string;
}) {
  return (
    <div {...marker} className="@container">
      <div className="flex items-center gap-3 px-3 py-2 sm:px-4">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <h3
              className={cn(
                "min-w-0 max-w-full truncate font-medium text-sm",
                off ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {name}
            </h3>
            <span className="min-w-0 truncate text-muted-foreground text-xs">
              {facts.join(" · ")}
            </span>
          </div>
          <p className="line-clamp-2 text-muted-foreground text-xs leading-normal @lg:line-clamp-1">
            {description}
          </p>
          <p className="text-muted-foreground text-xs leading-normal @lg:hidden">
            {lines.join(" · ")}
          </p>
        </div>
        <div className="hidden w-32 shrink-0 text-end text-muted-foreground text-xs leading-normal @lg:block">
          <div className={off ? undefined : "text-foreground/80"}>{lines[0]}</div>
          <div>{lines[1]}</div>
        </div>
        <div className="flex shrink-0 items-center gap-2">{children}</div>
      </div>
    </div>
  );
}

export function SkillRow({
  skill,
  pending,
  locked,
  counting,
  now,
  onSwitch,
  onShare,
  onOpenFolder,
}: {
  readonly skill: Skill;
  /** What the switch is being turned to right now. */
  readonly pending: boolean | undefined;
  /** Skills are being taken over, so nothing can be changed here. */
  readonly locked: boolean;
  readonly counting: boolean;
  readonly now: number;
  readonly onSwitch: (on: boolean) => void;
  readonly onShare: (on: boolean) => void;
  readonly onOpenFolder: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const on = pending ?? skill.on;
  const busy = locked || pending !== undefined;
  const facts = [
    sourceName(skill.source),
    skill.source === "library" && !skill.shared ? gt`not in Claude` : null,
    isKeptOutOfClaude(skill) ? gt`off in Claude's settings` : null,
    skill.duplicateOf
      ? gt`also in ${{ source: sourceName(splitSkillId(skill.duplicateOf).source) }}`
      : null,
  ].filter((fact): fact is string => fact !== null);

  return (
    <ListRow
      data-void-skill={skill.id}
      name={skill.name}
      facts={facts}
      description={skill.description}
      lines={usageLines(usageOf(skill, counting), skill.tokens, now, locale)}
      off={!on}
    >
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`More for ${{ name: skill.name }}`}
            />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={onOpenFolder}>
            <FolderOpenIcon />
            {gt`Open folder`}
          </MenuItem>
          {isKeptOutOfClaude(skill) ? (
            <MenuItem disabled={busy} onClick={() => onSwitch(true)}>
              <Undo2Icon />
              {gt`Turn on in Claude again`}
            </MenuItem>
          ) : null}
          {skill.source === "library" ? (
            <>
              <MenuSeparator />
              <MenuCheckboxItem
                checked={skill.shared}
                disabled={busy}
                onCheckedChange={(checked) => onShare(Boolean(checked))}
              >
                {gt`Also use in Claude and Antigravity`}
              </MenuCheckboxItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      <Switch
        checked={on}
        disabled={busy}
        aria-label={gt`Turn on ${{ name: skill.name }}`}
        onCheckedChange={(checked) => onSwitch(Boolean(checked))}
      />
    </ListRow>
  );
}
