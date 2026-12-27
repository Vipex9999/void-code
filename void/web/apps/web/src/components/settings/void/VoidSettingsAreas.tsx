// The left side of the settings: seven areas. Each opens its first tab; the tabs are above the page (VoidSettingsTabs.tsx).
import { useMessages } from "gt-react";
import {
  BotIcon,
  FolderGit2Icon,
  type LucideIcon,
  MessageSquareTextIcon,
  NetworkIcon,
  PaletteIcon,
  Settings2Icon,
  WrenchIcon,
} from "lucide-react";

import { cn } from "../../../lib/utils";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../../ui/sidebar";
import { handleSettingsSectionKeyDown } from "../settingsSectionNavigation";
import { useVoidAreas } from "./useVoidSettingsMenu";
import { VOID_AREA_LABELS } from "./voidSettingsLabels";
import { voidPlaceOf, type VoidAreaIcon, type VoidTabPath } from "./voidSettingsPlaces";
import { VoidWarningMark } from "./VoidSwitchMark";
import { useVoidSwitchSentence, useVoidSwitchStates } from "./voidSwitchStates";

const ICONS: Readonly<Record<VoidAreaIcon, LucideIcon>> = {
  Settings2Icon,
  PaletteIcon,
  MessageSquareTextIcon,
  BotIcon,
  FolderGit2Icon,
  NetworkIcon,
  WrenchIcon,
};

export function VoidSettingsAreas({
  pathname,
  expanded,
  onOpen,
  onPreload,
}: {
  readonly pathname: string;
  /** Whether the narrow menu, otherwise only symbols, is open over the page. */
  readonly expanded: boolean;
  readonly onOpen: (path: VoidTabPath) => void;
  readonly onPreload: (path: VoidTabPath) => void;
}) {
  const m = useMessages();
  const areas = useVoidAreas();
  const states = useVoidSwitchStates();
  const sentence = useVoidSwitchSentence();
  const active = voidPlaceOf(pathname)?.area.id;

  return (
    <div onKeyDown={handleSettingsSectionKeyDown}>
      <SidebarMenu>
        {areas.map(({ id, icon, tabs }) => {
          const Icon = ICONS[icon];
          const first = tabs[0]!.path;
          const trouble = tabs.find((tab) => tab.switch && states[tab.switch] === "needs-you");
          const label = trouble && sentence(trouble.switch, states);
          return (
            <SidebarMenuItem key={id}>
              <SidebarMenuButton
                data-settings-section={id}
                aria-current={active === id ? "page" : undefined}
                isActive={active === id}
                className="relative"
                onPointerEnter={() => onPreload(first)}
                onFocus={() => onPreload(first)}
                onClick={() => onOpen(first)}
              >
                <Icon />
                <span className={cn("truncate", !expanded && "max-md:sr-only")}>
                  {m(VOID_AREA_LABELS[id])}
                </span>
                {label ? (
                  // Not the button's own symbol, which would take the menu's grey.
                  <span
                    className={cn(
                      "ms-auto shrink-0",
                      // At the corner of the symbol, on a round spot in the menu's colour.
                      !expanded &&
                        "max-md:absolute max-md:start-5 max-md:top-0.5 max-md:rounded-full max-md:bg-sidebar",
                    )}
                  >
                    <VoidWarningMark label={label} />
                  </span>
                ) : null}
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </div>
  );
}
