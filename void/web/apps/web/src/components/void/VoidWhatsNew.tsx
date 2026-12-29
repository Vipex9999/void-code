// Void Code: "New in Void Code", once after an update, and again from the page About Void Code. Offers the switch
// of an extension only where it is new to this user; news about one the user already has stays plain news. Updates
// that only bring a new T3 Code have no points of their own, so the window stays closed for them. Someone who starts
// Void Code for the first time sees the Welcome page instead (whatsNewTurn).
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import { GiftIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { isElectron } from "~/env";
import { useClientSettings, useClientSettingsHydrationStatus } from "~/hooks/useSettings";
import { useProjects } from "~/state/entities";
import { extensionPagePath, hostText, type ExtensionView } from "../settings/void/extensions.logic";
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
import {
  fetchCurrentWhatsNew,
  fetchWhatsNew,
  isFirstStart,
  markWhatsNewSeen,
  noteFirstStart,
  OPEN_WHATS_NEW_EVENT,
  whatsNewExtensionIds,
  whatsNewTurn,
  type WhatsNewEntry,
} from "./voidWhatsNew";

// The server starts the extension host a moment after the window; ask a few times before giving up.
const ATTEMPTS = 6;
const RETRY_MS = 5_000;

export function VoidWhatsNew() {
  const [entries, setEntries] = useState<readonly WhatsNewEntry[] | null>(null);

  const settingsReady = useClientSettingsHydrationStatus() === "ready";
  const onboardingCompletedAt = useClientSettings((settings) => settings.onboardingCompletedAt);
  const onWelcomePage = useLocation({ select: ({ pathname }) => /^\/welcome\/?$/.test(pathname) });
  const projectCount = useProjects().length;
  const turn = whatsNewTurn({ settingsReady, onboardingCompletedAt, onWelcomePage, projectCount });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks a local service outside React once
  useEffect(() => {
    if (!isElectron || turn === "wait") return;
    if (turn === "first-start") noteFirstStart();
    if (isFirstStart()) return;
    let cancelled = false;
    let timer: number | undefined;
    const ask = (attempt: number) => {
      fetchWhatsNew().then(
        (found) => {
          if (!cancelled && found.length > 0) setEntries(found);
        },
        () => {
          if (!cancelled && attempt + 1 < ATTEMPTS) {
            timer = window.setTimeout(() => ask(attempt + 1), RETRY_MS);
          }
        },
      );
    };
    ask(0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [turn]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the page About Void Code, which shows the current points again on request
  useEffect(() => {
    if (!isElectron) return;
    let cancelled = false;
    const again = () => {
      fetchCurrentWhatsNew().then(
        (found) => {
          if (!cancelled && found.length > 0) setEntries(found);
        },
        () => undefined,
      );
    };
    window.addEventListener(OPEN_WHATS_NEW_EVENT, again);
    return () => {
      cancelled = true;
      window.removeEventListener(OPEN_WHATS_NEW_EVENT, again);
    };
  }, []);

  if (!entries) return null;
  return (
    <WhatsNewDialog
      entries={entries}
      onClose={() => {
        setEntries(null);
        void markWhatsNewSeen().catch(() => undefined);
      }}
    />
  );
}

export function WhatsNewDialog({
  entries,
  onClose,
}: {
  entries: readonly WhatsNewEntry[];
  onClose: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const navigate = useNavigate();
  const handle = useExtensions(true);
  const ids = whatsNewExtensionIds(entries);
  const extensions = ids.flatMap(
    (id) => handle.extensions?.find((extension) => extension.id === id) ?? [],
  );
  const newest = entries[0]?.version ?? "";

  const openSettings = (id: string) => {
    onClose();
    void navigate({ to: extensionPagePath(id) ?? "/settings/general" });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <GiftIcon aria-hidden className="size-4 shrink-0 text-void-gold-foreground" />
              {gt`New in Void Code`}
            </span>
          </DialogTitle>
          <DialogDescription>{gt`Version ${{ version: newest }}`}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            {entries.map((entry) => (
              <section key={entry.version} className="flex flex-col gap-2.5">
                {entries.length > 1 ? (
                  <h3 className="font-medium text-muted-foreground text-xs">
                    {gt`Version ${{ version: entry.version }}`}
                  </h3>
                ) : null}
                <ul className="flex flex-col gap-2.5">
                  {entry.items.map((item) => (
                    <li key={item.title.en} className="flex flex-col gap-0.5">
                      <span className="font-medium text-sm">{hostText(item.title, locale)}</span>
                      {item.text ? (
                        <span className="text-pretty text-muted-foreground text-sm leading-normal">
                          {hostText(item.text, locale)}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {extensions.length > 0 ? (
              <section className="flex flex-col gap-1.5">
                <h3 className="font-medium text-muted-foreground text-xs">
                  {gt`Turn it on right here`}
                </h3>
                <div className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70">
                  {extensions.map((extension) => (
                    <ExtensionSwitch
                      key={extension.id}
                      extension={extension}
                      onSetUp={() => openSettings(extension.id)}
                      onSwitch={(on) => handle.setEnabled(extension.id, on)}
                    />
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {gt`Got it`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ExtensionSwitch({
  extension,
  onSetUp,
  onSwitch,
}: {
  extension: ExtensionView;
  onSetUp: () => void;
  onSwitch: (on: boolean) => Promise<{ readonly ok: boolean; readonly error?: string }>;
}) {
  const gt = useGT();
  const [switching, setSwitching] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const setUpFirst = needsSetup || (!extension.enabled && !extension.ready);

  const turn = async (on: boolean) => {
    setSwitching(true);
    const answer = await onSwitch(on).finally(() => setSwitching(false));
    if (answer.error === "setup-required") setNeedsSetup(true);
  };

  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2.5">
      <div className="flex min-w-0 flex-col">
        <span className="font-medium text-sm">{extension.name}</span>
        <span className="text-muted-foreground text-xs">
          {extension.enabled ? gt`On` : setUpFirst ? gt`Needs a quick setup first` : gt`Off`}
        </span>
      </div>
      {setUpFirst && !extension.enabled ? (
        <Button size="xs" variant="outline" onClick={onSetUp}>
          {gt`Set up`}
        </Button>
      ) : (
        <Switch
          checked={extension.enabled}
          disabled={switching || extension.loadError !== null}
          aria-label={gt`Turn on ${{ name: extension.name }}`}
          onCheckedChange={(checked) => void turn(Boolean(checked))}
        />
      )}
    </div>
  );
}
