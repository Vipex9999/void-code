// Void Code: one skill in the list: its name, where it comes from, one line on what it is for, how often Claude used
// it, a menu and the switch.
import { useGT, useLocale, useMessages } from "gt-react";
import { EllipsisIcon, FileTextIcon, FolderOpenIcon, RefreshCwIcon, Undo2Icon } from "lucide-react";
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
import { canHide } from "./HideInVoid";
import { isKeptOutOfClaude, makerOf, usageOf, type Skill } from "./skills.logic";
import { sourceName, splitSkillId, usageLines } from "./skillTexts";

/** The parts a skill and a plugin share: text at the left, two short lines, then the controls. */
export function ListRow({
  name,
  facts,
  news,
  description,
  lines,
  off,
  below,
  children,
  ...marker
}: {
  readonly name: ReactNode;
  readonly facts: readonly string[];
  /** Something new about it, after the facts. */
  readonly news?: ReactNode;
  readonly description: string;
  readonly lines: readonly [string, string];
  readonly off: boolean;
  /** More about it, across the whole row. */
  readonly below?: ReactNode;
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
            {news ? <span className="text-xs">{news}</span> : null}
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
      {below}
    </div>
  );
}

export function SkillRow({
  skill,
  pending,
  locked,
  counting,
  now,
  hidden,
  below,
  onSwitch,
  onShare,
  onHide,
  onOpenFolder,
  onDetails,
  onReview,
}: {
  readonly skill: Skill;
  /** What the switch is being turned to right now. */
  readonly pending: boolean | undefined;
  /** Skills are being taken over, so nothing can be changed here. */
  readonly locked: boolean;
  readonly counting: boolean;
  readonly now: number;
  /** Hidden in Void Code alone. */
  readonly hidden: boolean;
  readonly onSwitch: (on: boolean) => void;
  readonly onShare: (on: boolean) => void;
  /** Left out where hiding would have no effect, and while that is being saved. */
  readonly onHide: ((hide: boolean) => void) | undefined;
  readonly onOpenFolder: () => void;
  readonly onDetails: () => void;
  /** Looks for a newer version of a skill that came from the net. */
  readonly onReview: () => void;
  readonly below?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const on = pending ?? skill.on;
  const busy = locked || pending !== undefined;
  const facts = [
    sourceName(skill.source, m),
    skill.origin ? gt`by ${{ name: makerOf(skill.origin) }}` : null,
    skill.source === "library" && !skill.shared ? gt`not in Claude` : null,
    isKeptOutOfClaude(skill) ? gt`off in Claude's settings` : null,
    hidden ? gt`hidden in Void Code` : null,
    skill.duplicateOf
      ? gt`also in ${{ source: sourceName(splitSkillId(skill.duplicateOf).source, m) }}`
      : null,
  ].filter((fact): fact is string => fact !== null);

  return (
    <ListRow
      data-void-skill={skill.id}
      name={
        <button
          type="button"
          onClick={onDetails}
          className="max-w-full cursor-pointer truncate rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {skill.name}
        </button>
      }
      facts={facts}
      below={below}
      news={
        skill.origin?.update?.skipped === false ? (
          <button
            type="button"
            onClick={onReview}
            className="cursor-pointer rounded-sm text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {gt`new version`}
          </button>
        ) : null
      }
      description={skill.description}
      lines={usageLines(usageOf(skill, counting), skill.tokens, now, locale, m)}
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
          <MenuItem onClick={onDetails}>
            <FileTextIcon />
            {skill.editable ? gt`Read and edit` : gt`Read`}
          </MenuItem>
          <MenuItem onClick={onOpenFolder}>
            <FolderOpenIcon />
            {gt`Open folder`}
          </MenuItem>
          {skill.origin && skill.editable ? (
            <MenuItem disabled={busy} onClick={onReview}>
              <RefreshCwIcon />
              {skill.origin.update ? gt`See the new version` : gt`Look for a new version`}
            </MenuItem>
          ) : null}
          {isKeptOutOfClaude(skill) ? (
            <MenuItem disabled={busy} onClick={() => onSwitch(true)}>
              <Undo2Icon />
              {gt`Turn on in Claude again`}
            </MenuItem>
          ) : null}
          {canHide(skill) ? <MenuSeparator /> : null}
          {skill.source === "library" ? (
            <MenuCheckboxItem
              checked={skill.shared}
              disabled={busy}
              onCheckedChange={(checked) => onShare(Boolean(checked))}
            >
              {gt`Also use in Claude and Antigravity`}
            </MenuCheckboxItem>
          ) : null}
          {canHide(skill) ? (
            <MenuCheckboxItem
              checked={hidden}
              disabled={busy || onHide === undefined}
              onCheckedChange={(checked) => onHide?.(Boolean(checked))}
            >
              {gt`Hide only in Void Code`}
            </MenuCheckboxItem>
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
