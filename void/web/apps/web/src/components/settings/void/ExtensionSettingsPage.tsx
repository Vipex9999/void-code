// Void Code: the settings page of one feature: Computer Use, Telegram Remote, Cloud Sync, Token Optimizer. Built from
// T3 Code's sections and rows like every other page: first the switch, then the feature's settings while it is on, then
// the setup with what takes the feature out again. Telegram Remote and Cloud Sync bring their own settings
// (extensionParts.tsx).
import { useGT, useLocale } from "gt-react";
import type { ReactNode } from "react";

import { isElectron } from "~/env";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { VoidIcon } from "../../void/ui/VoidIcon";
import { VoidSection } from "../../void/ui/VoidSection";
import { VoidStatus } from "../../void/ui/VoidStatus";
import { SettingsPageContainer, SettingsRow, SettingsUnavailableGroup } from "../settingsLayout";
import {
  AboutRow,
  ActionRow,
  extensionIcon,
  ExtensionSwitch,
  OptionRow,
  panelOf,
  SetupRow,
  useExtensionSetup,
  useExtensionsUnavailable,
} from "./extensionParts";
import {
  blockingCheck,
  hostText,
  rowActions,
  type ExtensionPageId,
  type ExtensionView,
} from "./extensions.logic";
import { useExtensions, type ExtensionsHandle } from "./useExtensions";

// The name the page has before the host answers; the host's own name wins once it is there.
const PAGE_NAMES: Readonly<Record<ExtensionPageId, string>> = {
  "computer-use": "Computer Use",
  telegram: "Telegram Remote",
  "cloud-sync": "Cloud Sync",
  "token-optimizer": "Token Optimizer",
};

export function ExtensionSettingsPage({
  id,
  desktop = isElectron,
}: {
  readonly id: ExtensionPageId;
  /** The features run only in the desktop app: their host is a service on this computer. */
  readonly desktop?: boolean;
}) {
  const gt = useGT();
  const handle = useExtensions(desktop);
  const setup = useExtensionSetup(handle);
  const extension = handle.extensions?.find((candidate) => candidate.id === id) ?? null;
  const name = extension?.name ?? PAGE_NAMES[id];
  const unavailable = useExtensionsUnavailable(handle, name, desktop);

  /** The page's first section. The search finds the page under the same id. */
  const main = (rows: ReactNode) => (
    <VoidSection
      id={id}
      title={name}
      icon={
        extension ? <VoidIcon icon={extensionIcon(extension)} on={extension.enabled} /> : undefined
      }
    >
      {rows}
    </VoidSection>
  );

  return (
    <SettingsPageContainer>
      {unavailable !== undefined ? (
        main(
          <SettingsUnavailableGroup message={unavailable}>
            <SettingsRow
              title={name}
              control={
                desktop ? (
                  <Button size="sm" variant="outline" onClick={() => void handle.refresh()}>
                    {gt`Try again`}
                  </Button>
                ) : null
              }
            />
          </SettingsUnavailableGroup>,
        )
      ) : handle.extensions === null ? (
        main(
          <SettingsRow
            title={name}
            status={
              <span className="flex items-center gap-1.5">
                <Spinner size="xs" tone="muted" />
                {gt`Checking…`}
              </span>
            }
          />,
        )
      ) : extension === null ? (
        main(
          <SettingsRow
            title={name}
            description={gt`This version of Void Code comes without ${{ name }}.`}
          />,
        )
      ) : (
        <FeatureSettings
          extension={extension}
          handle={handle}
          main={main}
          wizardOpen={setup.wizardId === extension.id}
          onOpenSetup={(kind) => setup.openSetup(extension.id, kind)}
        />
      )}
      {setup.dialog}
    </SettingsPageContainer>
  );
}

function FeatureSettings({
  extension,
  handle,
  main,
  wizardOpen,
  onOpenSetup,
}: {
  extension: ExtensionView;
  handle: ExtensionsHandle;
  main: (rows: ReactNode) => ReactNode;
  wizardOpen: boolean;
  onOpenSetup: (kind?: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { name, loadError } = extension;
  const panel = loadError ? null : panelOf(extension);
  const actions = rowActions(extension);

  const switchRow = (
    <SettingsRow
      data-void-extension-page={extension.id}
      title={name}
      description={hostText(extension.summary ?? extension.description, locale)}
      status={
        extension.unsupported ? (
          <span data-void-not-available>
            <VoidStatus>{gt`Not available on Linux yet`}</VoidStatus>
          </span>
        ) : loadError ? (
          gt`Couldn't load ${{ name }}: ${{ error: loadError }}`
        ) : undefined
      }
      control={
        <ExtensionSwitch
          extension={extension}
          handle={handle}
          wizardOpen={wizardOpen}
          onOpenSetup={() => onOpenSetup()}
        />
      }
    />
  );

  if (extension.unsupported) return main(switchRow);

  // A feature that did not load has nothing to set up; its line above says why.
  const nothingToSetUp =
    extension.builtIn && (loadError || (panel?.ownSetup && blockingCheck(extension) === null));
  const setupSection = (offeredAbove = false) =>
    nothingToSetUp ? null : (
      <VoidSection title={gt`Setup`}>
        {loadError ? null : (
          <SetupRow
            extension={extension}
            offeredAbove={offeredAbove}
            onOpenSetup={() => onOpenSetup()}
          />
        )}
        {extension.builtIn ? null : <AboutRow extension={extension} />}
        {actions
          .filter((action) => action.kind === "danger")
          .map((action) => (
            <ActionRow key={action.id} extension={extension} action={action} handle={handle} />
          ))}
      </VoidSection>
    );

  return (
    <>
      {extension.enabled && panel ? (
        <panel.Settings
          extension={extension}
          handle={handle}
          onOpenSetup={onOpenSetup}
          main={(rows) =>
            main(
              <>
                {switchRow}
                {rows}
              </>,
            )
          }
          setup={setupSection}
        />
      ) : (
        <>
          {main(
            <>
              {switchRow}
              {extension.enabled ? (
                <>
                  {(extension.options ?? []).map((option) => (
                    <OptionRow
                      key={option.id}
                      extension={extension}
                      option={option}
                      handle={handle}
                    />
                  ))}
                  {actions
                    .filter((action) => action.kind !== "danger")
                    .map((action) => (
                      <ActionRow
                        key={action.id}
                        extension={extension}
                        action={action}
                        handle={handle}
                      />
                    ))}
                </>
              ) : null}
            </>,
          )}
          {setupSection()}
        </>
      )}
    </>
  );
}
