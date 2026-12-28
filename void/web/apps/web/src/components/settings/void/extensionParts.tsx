// Void Code: the parts of a feature's settings page (ExtensionSettingsPage): the symbol, the switch, the rows of its
// settings and of its setup, and the setup dialog.
import { useGT, useLocale } from "gt-react";
import {
  CloudIcon,
  ExternalLinkIcon,
  GaugeIcon,
  type LucideIcon,
  MousePointerIcon,
  PuzzleIcon,
  SendIcon,
} from "lucide-react";
import { type ComponentType, type ReactNode, useState } from "react";

import { ensureLocalApi } from "../../../localApi";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import { SettingsRow } from "../settingsLayout";
import { CloudSyncSettingsPanel } from "./CloudSyncSettingsPanel";
import { CloudSyncSetupWizard } from "./CloudSyncSetupWizard";
import { ExtensionSetupDialog } from "./ExtensionSetupDialog";
import {
  blockingCheck,
  extensionBusy,
  extensionStatus,
  hostText,
  rowActions,
  type ExtensionAction,
  type ExtensionOption,
  type ExtensionView,
} from "./extensions.logic";
import { TelegramSettingsPanel } from "./TelegramSettingsPanel";
import { TelegramSetupWizard } from "./TelegramSetupWizard";
import type { ExtensionsHandle } from "./useExtensions";

export interface ExtensionPanel {
  readonly Settings: ComponentType<{
    extension: ExtensionView;
    handle: ExtensionsHandle;
    onOpenSetup: (kind?: string) => void;
    /** The page's first section with the switch; the panel's own rows follow in it. */
    main: (rows: ReactNode) => ReactNode;
    /** The page's last section, the setup; `offeredAbove` when the panel has the button for the next step already. */
    setup: (offeredAbove: boolean) => ReactNode;
  }>;
  readonly Setup: ComponentType<{
    extension: ExtensionView;
    handle: ExtensionsHandle;
    kind: string;
    onClose: (customize?: boolean) => void;
  }>;
  /** Its settings say themselves whether it is set up. The page's last section only comes when something else is missing. */
  readonly ownSetup?: boolean;
}

// The panels this window knows, by the name in feature.json. Static imports only: the window is one bundle.
const PANELS: Readonly<Record<string, ExtensionPanel>> = {
  telegram: { Settings: TelegramSettingsPanel, Setup: TelegramSetupWizard },
  "cloud-sync": {
    Settings: CloudSyncSettingsPanel,
    Setup: CloudSyncSetupWizard,
    ownSetup: true,
  },
};

/** Own keys only, so a name like "constructor" never picks up something of Object. */
export function panelOf(extension: ExtensionView): ExtensionPanel | null {
  const name = extension.panel;
  return name && Object.hasOwn(PANELS, name) ? (PANELS[name] ?? null) : null;
}

// The symbols feature.json may name ("icon"); any other gets the puzzle piece.
const ICONS: Readonly<Record<string, LucideIcon>> = {
  "mouse-pointer": MousePointerIcon,
  send: SendIcon,
  gauge: GaugeIcon,
  cloud: CloudIcon,
};

export function extensionIcon(extension: Pick<ExtensionView, "icon">): LucideIcon {
  const name = extension.icon;
  return name && Object.hasOwn(ICONS, name) ? (ICONS[name] ?? PuzzleIcon) : PuzzleIcon;
}

/** Why the feature cannot be managed here, or undefined when it can. */
export function useExtensionsUnavailable(
  handle: ExtensionsHandle,
  name: string,
  desktop: boolean,
): string | undefined {
  const gt = useGT();
  return !desktop
    ? gt`${{ name }} runs only in the Void Code app on the PC. Open it there to change its settings.`
    : handle.unreachable
      ? gt`${{ name }} isn't answering right now. Restart Void Code, then try again.`
      : undefined;
}

/**
 * The setup dialog of one extension at a time: the plain dialog with its checks, or the extension's own wizard
 * (feature.json "panel"). `dialog` goes anywhere in the page.
 */
export function useExtensionSetup(handle: ExtensionsHandle, onCustomize?: (id: string) => void) {
  const [setup, setSetup] = useState<{ readonly id: string; readonly kind: string } | null>(null);
  const wizardId = setup?.id ?? null;
  const wizard = handle.extensions?.find((extension) => extension.id === wizardId) ?? null;
  // An extension that failed to load gets the plain dialog, which says so.
  const wizardPanel = wizard && !wizard.loadError ? panelOf(wizard) : null;
  const dialog =
    wizard && wizardPanel && setup ? (
      <wizardPanel.Setup
        extension={wizard}
        handle={handle}
        kind={setup.kind}
        onClose={(customize) => {
          setSetup(null);
          if (customize) onCustomize?.(wizard.id);
        }}
      />
    ) : wizard ? (
      <ExtensionSetupDialogContainer
        extension={wizard}
        handle={handle}
        onClose={() => setSetup(null)}
      />
    ) : null;
  return {
    wizardId,
    openSetup: (id: string, kind = "setup") => setSetup({ id, kind }),
    dialog,
  };
}

/** On and off. Turning on something that is not set up yet opens its setup instead. */
export function ExtensionSwitch({
  extension,
  handle,
  wizardOpen,
  onOpenSetup,
}: {
  extension: ExtensionView;
  handle: ExtensionsHandle;
  wizardOpen: boolean;
  onOpenSetup: () => void;
}) {
  const gt = useGT();
  const [switching, setSwitching] = useState(false);
  const turn = async (on: boolean) => {
    if (on && !extension.ready) {
      onOpenSetup();
      return;
    }
    setSwitching(true);
    const answer = await handle.setEnabled(extension.id, on).finally(() => setSwitching(false));
    if (answer.error === "setup-required") onOpenSetup();
    else if (!answer.ok)
      toastManager.add({
        type: "error",
        title: gt`Couldn't switch ${{ name: extension.name }}`,
        description: answer.error ?? "",
      });
  };
  return (
    <Switch
      checked={extension.enabled || wizardOpen}
      disabled={
        switching ||
        extensionBusy(extension) ||
        extension.loadError !== null ||
        extension.unsupported === true
      }
      aria-label={gt`Turn on ${{ name: extension.name }}`}
      onCheckedChange={(checked) => void turn(Boolean(checked))}
    />
  );
}

/** What the feature needs on this computer: that all of it is there, or the first thing that is missing. */
export function SetupRow({
  extension,
  offeredAbove = false,
  onOpenSetup,
}: {
  extension: ExtensionView;
  /** The feature's own settings have the button for the next step already. */
  offeredAbove?: boolean;
  onOpenSetup: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const status = extensionStatus(extension);
  const busy = extensionBusy(extension);
  // A step with a row of its own (such as taking the feature out) says there how it went.
  const ownRow = rowActions(extension).some((action) => action.id === extension.operation?.action);
  const missing = blockingCheck(extension);
  const step = missing ? hostText(missing.title, locale) : null;
  const needsSetup =
    status.kind === "setup" || status.kind === "failed" || (status.kind === "working" && !ownRow);

  let detail: ReactNode;
  if (status.kind === "failed" && !ownRow) {
    detail = (
      <span className="text-destructive">
        {hostText(status.detail, locale) || gt`Setup failed. Try again.`}
      </span>
    );
  } else if (status.kind === "warning") {
    detail = gt`${{ step: hostText(status.check.title, locale) }}: ${{ detail: hostText(status.check.detail, locale) }}`;
  } else if (status.kind !== "working" && missing) {
    detail = hostText(missing.detail, locale) || undefined;
  }

  return (
    <SettingsRow
      title={
        step !== null
          ? gt`Still to set up: ${{ step }}`
          : extension.ready
            ? gt`Everything is in place`
            : gt`What ${{ name: extension.name }} needs`
      }
      description={detail}
      status={
        status.kind === "working" ? (
          <span className="flex items-center gap-1.5">
            <Spinner size="xs" tone="muted" />
            {hostText(status.detail, locale) || gt`Working…`}
          </span>
        ) : undefined
      }
      control={
        <>
          {needsSetup && (busy || !offeredAbove) ? (
            <Button
              size="sm"
              variant="outline"
              data-void-open-setup={extension.id}
              onClick={onOpenSetup}
            >
              {busy ? gt`Show progress` : gt`Set up`}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            data-void-open-setup-details={extension.id}
            onClick={onOpenSetup}
          >
            {gt`Details`}
          </Button>
        </>
      }
    />
  );
}

export function OptionRow({
  extension,
  option,
  handle,
}: {
  extension: ExtensionView;
  option: ExtensionOption;
  handle: ExtensionsHandle;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [saving, setSaving] = useState(false);
  return (
    <SettingsRow
      title={hostText(option.label, locale)}
      description={option.description ? hostText(option.description, locale) : undefined}
      control={
        <Switch
          checked={option.value}
          disabled={saving}
          aria-label={hostText(option.label, locale)}
          onCheckedChange={(checked) => {
            setSaving(true);
            void handle
              .setOption(extension.id, option.id, Boolean(checked))
              .then((answer) => {
                if (!answer.ok)
                  toastManager.add({
                    type: "error",
                    title: gt`Couldn't change ${{ setting: hostText(option.label, locale) }}`,
                    description: answer.error ?? "",
                  });
              })
              .finally(() => setSaving(false));
          }}
        />
      }
    />
  );
}

/** A step the user starts from the page. A failure stands in its row until the next step runs. */
export function ActionRow({
  extension,
  action,
  handle,
}: {
  extension: ExtensionView;
  action: ExtensionAction;
  handle: ExtensionsHandle;
}) {
  const locale = useLocale();
  const operation = extension.operation?.action === action.id ? extension.operation : null;
  const failed = operation?.phase === "failed" ? hostText(operation.message, locale) : "";
  return (
    <SettingsRow
      title={hostText(action.title ?? action.label, locale)}
      description={action.description ? hostText(action.description, locale) : undefined}
      status={
        failed ? (
          <span role="alert" className="text-destructive [overflow-wrap:anywhere]">
            {failed}
          </span>
        ) : undefined
      }
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={extensionBusy(extension)}
          onClick={() => void runRowAction(extension, action, handle, locale)}
        >
          {operation?.phase === "running" ? <Spinner size="xs" /> : null}
          {hostText(action.label, locale)}
        </Button>
      }
    />
  );
}

async function runRowAction(
  extension: ExtensionView,
  action: ExtensionAction,
  handle: ExtensionsHandle,
  locale: string,
) {
  if (action.confirm) {
    const confirmed = await ensureLocalApi().dialogs.confirm(hostText(action.confirm, locale), {
      variant: action.kind === "danger" ? "destructive" : "default",
    });
    if (!confirmed) return;
  }
  await handle.runAction(extension.id, action.id);
}

/** For a feature made by someone else: its version, who made it, under which license, and where it comes from. */
export function AboutRow({ extension }: { extension: ExtensionView }) {
  const gt = useGT();
  const { author, homepage, license, version } = extension;
  const facts = [
    version ? gt`Version ${{ version }}` : null,
    author ? gt`By ${{ author: author.name }}` : null,
    license ? gt`License: ${{ license: license.name }}` : null,
  ].filter((fact): fact is string => fact !== null);
  return (
    <SettingsRow
      title={gt`About ${{ name: extension.name }}`}
      description={facts.join(" · ")}
      control={
        homepage ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void ensureLocalApi().shell.openExternal(homepage)}
          >
            {gt`Source`}
            <ExternalLinkIcon />
          </Button>
        ) : undefined
      }
    />
  );
}

function ExtensionSetupDialogContainer({
  extension,
  handle,
  onClose,
}: {
  extension: ExtensionView;
  handle: ExtensionsHandle;
  onClose: () => void;
}) {
  const gt = useGT();
  const [checking, setChecking] = useState(false);
  return (
    <ExtensionSetupDialog
      extension={extension}
      checking={checking}
      onRunAction={(action) => void handle.runAction(extension.id, action)}
      onCheckAgain={() => {
        setChecking(true);
        void handle.check(extension.id).finally(() => setChecking(false));
      }}
      onTurnOn={() => {
        void handle.setEnabled(extension.id, true).then((answer) => {
          if (answer.ok) {
            onClose();
            toastManager.add({
              type: "success",
              title: gt`${{ name: extension.name }} is on`,
            });
          }
        });
      }}
      onClose={onClose}
    />
  );
}
