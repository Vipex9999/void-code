// Void Code: "Pick features", what the app can do beyond the chat, one line each. Nothing goes on by itself: "Set up"
// opens the setup the settings have too, or the settings page of a feature that has its setup there.
import { useNavigate } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import {
  BookOpenIcon,
  GaugeIcon,
  type LucideIcon,
  MousePointerIcon,
  PanelBottomCloseIcon,
  ScanIcon,
  SendIcon,
} from "lucide-react";
import { type ReactNode, useRef } from "react";

import { persistClientSettingsUpdate, useClientSettings } from "~/hooks/useSettings";
import { useExtensionSetup } from "../settings/void/extensionParts";
import { hostText } from "../settings/void/extensions.logic";
import { useExtensions } from "../settings/void/useExtensions";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Switch } from "../ui/switch";
import { VoidIcon } from "./ui/VoidIcon";
import { VoidStatus } from "./ui/VoidStatus";

// Names are brands and the same in every language; the sentence comes from the feature itself.
const FEATURES = [
  { id: "token-optimizer", name: "Token Optimizer", icon: GaugeIcon },
  { id: "computer-use", name: "Computer Use", icon: MousePointerIcon },
  { id: "telegram", name: "Telegram Remote", icon: SendIcon },
] as const;

export function VoidPickFeatures({ onClose }: { readonly onClose: () => void }) {
  const gt = useGT();
  const locale = useLocale();
  const navigate = useNavigate();
  const handle = useExtensions(true);
  const setup = useExtensionSetup(handle);
  const doneRef = useRef<HTMLButtonElement>(null);
  const snapShots = useClientSettings((settings) => settings.snapShotEnabled);
  const keepRunning = useClientSettings((settings) => settings.keepRunningInTray);
  const on = <VoidStatus>{gt`On`}</VoidStatus>;

  const openPage = (to: "/settings/snap-shot" | "/settings/skills") => {
    onClose();
    void navigate({ to });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="sm:max-w-xl" initialFocus={doneRef} data-void-pick-features="">
        <DialogHeader>
          <DialogTitle>{gt`Pick features`}</DialogTitle>
          <DialogDescription>
            {gt`Turn on only what you need. Everything is in the settings too.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className="divide-y divide-border/60 rounded-lg border border-border/70">
            {FEATURES.map(({ id, name, icon }) => {
              const extension = handle.extensions?.find((candidate) => candidate.id === id);
              // Not there on this system yet, such as Computer Use on Linux: nothing to pick.
              if (extension?.unsupported) return null;
              return (
                <FeatureRow
                  key={id}
                  id={id}
                  icon={icon}
                  on={extension?.enabled === true}
                  name={extension?.name ?? name}
                  text={
                    extension
                      ? hostText(extension.summary ?? extension.description, locale)
                      : handle.unreachable
                        ? gt`${{ name }} isn't answering right now. Restart Void Code, then try again.`
                        : gt`Checking…`
                  }
                >
                  {extension?.enabled ? (
                    on
                  ) : (
                    <Button
                      size="xs"
                      variant="outline"
                      aria-label={gt`Set up ${{ name }}`}
                      disabled={!extension}
                      onClick={() => setup.openSetup(id)}
                    >
                      {gt`Set up`}
                    </Button>
                  )}
                </FeatureRow>
              );
            })}
            <FeatureRow
              id="snap-shot"
              icon={ScanIcon}
              on={snapShots}
              name="SnapShots"
              text={gt`Take a picture of a window with a shortcut and give it to the agent.`}
            >
              {snapShots ? (
                on
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={gt`Set up ${{ name: "SnapShots" }}`}
                  onClick={() => openPage("/settings/snap-shot")}
                >
                  {gt`Set up`}
                </Button>
              )}
            </FeatureRow>
            <FeatureRow
              id="skills"
              icon={BookOpenIcon}
              name={gt`Skills & plugins`}
              text={gt`See what else your agents can do, and turn it on or off.`}
            >
              <Button
                size="xs"
                variant="outline"
                aria-label={gt`Look at skills and plugins`}
                onClick={() => openPage("/settings/skills")}
              >
                {gt({ context: "button that opens a page to look at" })`View`}
              </Button>
            </FeatureRow>
            <FeatureRow
              id="tray"
              icon={PanelBottomCloseIcon}
              on={keepRunning}
              name={gt`Keep running in tray`}
              text={gt`Agents keep working when you close the window.`}
            >
              <Switch
                checked={keepRunning}
                aria-label={gt`Keep running in tray`}
                onCheckedChange={(checked) =>
                  void persistClientSettingsUpdate((current) => ({
                    ...current,
                    keepRunningInTray: Boolean(checked),
                  })).catch(() => undefined)
                }
              />
            </FeatureRow>
          </ul>
        </DialogPanel>
        <DialogFooter>
          <Button ref={doneRef} type="button" onClick={onClose}>
            {gt`Done`}
          </Button>
        </DialogFooter>
        {setup.dialog}
      </DialogPopup>
    </Dialog>
  );
}

function FeatureRow({
  id,
  icon,
  on = false,
  name,
  text,
  children,
}: {
  readonly id: string;
  readonly icon: LucideIcon;
  readonly on?: boolean;
  readonly name: string;
  readonly text: string;
  readonly children: ReactNode;
}) {
  return (
    <li
      data-void-feature={id}
      data-on={on ? "" : undefined}
      className="flex items-center gap-3 px-3.5 py-2.5"
    >
      <VoidIcon icon={icon} on={on} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{name}</p>
        <p className="text-xs leading-relaxed text-pretty text-muted-foreground">{text}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </li>
  );
}
