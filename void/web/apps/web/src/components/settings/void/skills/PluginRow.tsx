// Void Code: one Claude plugin in the list: what it brings, how often Claude used it, and the switch. Void Code's own
// ones have pages of their own, so they get the way there instead.
import { Link } from "@tanstack/react-router";
import { useGT, useLocale, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../../../../lib/utils";
import { Button } from "../../../ui/button";
import { Switch } from "../../../ui/switch";
import { ListRow } from "./SkillRow";
import { usageOf, type SkillPlugin } from "./skills.logic";
import { usageLines } from "./skillTexts";

const OWN_PAGES = {
  "token-optimizer@void-code": "/settings/token-optimizer",
  "void-computer@void-code": "/settings/computer-use",
} as const;

const ownPage = (id: string) =>
  Object.hasOwn(OWN_PAGES, id) ? OWN_PAGES[id as keyof typeof OWN_PAGES] : null;

export function PluginRow({
  plugin,
  pending,
  locked,
  counting,
  now,
  onSwitch,
}: {
  readonly plugin: SkillPlugin;
  /** What the switch is being turned to right now. */
  readonly pending: boolean | undefined;
  readonly locked: boolean;
  readonly counting: boolean;
  readonly now: number;
  readonly onSwitch: (on: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const contentId = useId();
  const [open, setOpen] = useState(false);
  const on = pending ?? plugin.on;
  const page = ownPage(plugin.id);
  const { skills, mcpServers, hooks } = plugin;
  const contents = [
    { title: gt`Skills`, names: skills },
    { title: gt`Connections`, names: mcpServers },
    { title: gt`Works by itself at`, names: hooks },
  ].filter(({ names }) => names.length > 0);
  const facts = [
    skills.length === 0
      ? null
      : skills.length === 1
        ? gt`1 skill`
        : gt`${{ count: skills.length }} skills`,
    mcpServers.length === 0
      ? null
      : mcpServers.length === 1
        ? gt`1 connection`
        : gt`${{ count: mcpServers.length }} connections`,
    hooks.length === 0 ? null : gt`works by itself`,
  ].filter((fact): fact is string => fact !== null);

  return (
    <ListRow
      data-void-plugin={plugin.id}
      name={
        contents.length === 0 ? (
          plugin.name
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? contentId : undefined}
            onClick={() => setOpen(!open)}
            className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span className="truncate">{plugin.name}</span>
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                open && "rotate-180",
              )}
            />
          </button>
        )
      }
      facts={facts}
      description={plugin.description}
      lines={usageLines(usageOf(plugin, counting), plugin.tokens, now, locale, m)}
      off={!on}
      below={
        open ? (
          <dl
            id={contentId}
            className="grid gap-1 px-3 pb-2.5 text-xs leading-normal sm:px-4 @lg:grid-cols-[auto_1fr] @lg:gap-x-3"
          >
            {contents.map(({ title, names }) => (
              <div key={title} className="@lg:contents">
                <dt className="text-muted-foreground">{title}</dt>
                <dd className="text-foreground/80 [overflow-wrap:anywhere]">{names.join(", ")}</dd>
              </div>
            ))}
          </dl>
        ) : null
      }
    >
      {plugin.managed ? (
        page ? (
          <Button
            size="xs"
            variant="outline"
            aria-label={gt`Open ${{ name: plugin.name }}`}
            render={<Link to={page} />}
          >
            {gt`Open`}
          </Button>
        ) : null
      ) : (
        <Switch
          checked={on}
          disabled={locked || pending !== undefined}
          aria-label={gt`Turn on ${{ name: plugin.name }}`}
          onCheckedChange={(checked) => onSwitch(Boolean(checked))}
        />
      )}
    </ListRow>
  );
}
