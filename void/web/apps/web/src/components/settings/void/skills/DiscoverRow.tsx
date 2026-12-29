// Void Code: one line in the tab "Discover": a symbol, a name, who it is by, one sentence, and at the end what can be
// done with it.
import { useGT } from "gt-react";
import {
  AudioLinesIcon,
  CheckIcon,
  CloudIcon,
  CodeXmlIcon,
  DownloadIcon,
  EllipsisIcon,
  FileTextIcon,
  NotebookPenIcon,
  PaletteIcon,
  PresentationIcon,
  TablePropertiesIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../../ui/menu";
import { VoidIcon } from "../../../void/ui/VoidIcon";
import { markWords, type DiscoverCategory, type DiscoverSkill, type Here } from "./discover.logic";

const ICONS: Readonly<Record<DiscoverCategory, LucideIcon>> = {
  documents: FileTextIcon,
  design: PaletteIcon,
  notes: NotebookPenIcon,
  media: AudioLinesIcon,
  code: CodeXmlIcon,
  cloud: CloudIcon,
};
const iconOf = ({ category, name }: DiscoverSkill): LucideIcon =>
  name === "xlsx" ? TablePropertiesIcon : name === "pptx" ? PresentationIcon : ICONS[category];

/** What was typed stands out in a text that has it. */
export function Marked({ text, query }: { readonly text: string; readonly query: string }) {
  let at = 0;
  return markWords(text, query).map((piece) => {
    const key = at;
    at += piece.text.length;
    return piece.hit ? (
      <mark key={key} className="bg-transparent font-medium text-foreground">
        {piece.text}
      </mark>
    ) : (
      <span key={key}>{piece.text}</span>
    );
  });
}

/** The look all lines of the tab share. */
export function DiscoverLine({
  icon,
  on = false,
  title,
  facts = [],
  children,
  action,
  ...marker
}: {
  readonly icon: LucideIcon;
  /** It is on this computer. */
  readonly on?: boolean;
  readonly title: ReactNode;
  readonly facts?: readonly string[];
  readonly children: ReactNode;
  readonly action: ReactNode;
  readonly "data-void-discover"?: string;
}) {
  return (
    <div {...marker} className="@container">
      <div className="flex items-center gap-3 px-3 py-2.5 sm:px-4">
        <VoidIcon icon={icon} on={on} className="hidden @sm:block" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <h4 className="min-w-0 font-medium text-foreground text-sm [overflow-wrap:anywhere]">
              {title}
            </h4>
            {facts.length === 0 ? null : (
              <span className="min-w-0 text-muted-foreground text-xs">{facts.join(" · ")}</span>
            )}
          </div>
          <p className="line-clamp-3 text-muted-foreground text-xs leading-normal @lg:line-clamp-2">
            {children}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">{action}</div>
      </div>
    </div>
  );
}

export function DiscoverRow({
  skill,
  query,
  here,
  locked,
  onLook,
  onShow,
}: {
  readonly skill: DiscoverSkill;
  readonly query: string;
  readonly here: Here | null;
  readonly locked: boolean;
  /** Opens the window that shows it before it is installed. */
  readonly onLook: () => void;
  /** Shows the one that is there. */
  readonly onShow: (id: string) => void;
}) {
  const gt = useGT();
  const there = here?.kind === "installed" || here?.kind === "cloud";
  const facts = [
    skill.by,
    skill.notes.includes("scripts") ? gt`with scripts` : null,
    skill.notes.includes("needs-key") ? gt`needs a key or an account` : null,
    skill.english ? gt`described in English` : null,
    here?.kind === "same-name" ? gt`you have one of this name` : null,
  ].filter((fact): fact is string => fact !== null);

  return (
    <DiscoverLine
      data-void-discover={skill.id}
      icon={iconOf(skill)}
      on={there}
      title={
        <button
          type="button"
          onClick={() => (here?.kind === "installed" ? onShow(here.id) : onLook())}
          className="cursor-pointer rounded-sm text-start underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <Marked text={skill.title} query={query} />
        </button>
      }
      facts={facts}
      action={
        there ? (
          <>
            <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
              <CheckIcon aria-hidden className="size-3.5" />
              <span className="@max-md:sr-only">
                {here.kind === "cloud" ? gt`There already, from claude.ai` : gt`Installed`}
              </span>
            </span>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`More for ${{ name: skill.title }}`}
                  />
                }
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={() => onShow(here.id)}>
                  <FileTextIcon />
                  {gt`Show`}
                </MenuItem>
                {here.kind === "cloud" ? (
                  <MenuItem disabled={locked} onClick={onLook}>
                    <DownloadIcon />
                    {gt`Install for all providers …`}
                  </MenuItem>
                ) : null}
              </MenuPopup>
            </Menu>
          </>
        ) : (
          <Button
            size="xs"
            variant="outline"
            disabled={locked}
            aria-label={gt`Install ${{ name: skill.title }}`}
            onClick={onLook}
          >
            <DownloadIcon />
            <span className="@max-md:hidden">{gt`Install`}</span>
          </Button>
        )
      }
    >
      <Marked text={skill.text} query={query} />
    </DiscoverLine>
  );
}
