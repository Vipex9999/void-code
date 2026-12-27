import { createFileRoute } from "@tanstack/react-router";

import { GeneralSettingsPanel } from "../components/settings/SettingsPanels";
import { ExtensionSettingsPage } from "../components/settings/void/ExtensionSettingsPage";
import { VoidSettingsPage } from "../components/settings/void/VoidSettingsPage";

function TokenOptimizerSettingsPage() {
  return (
    <VoidSettingsPage
      path="/settings/token-optimizer"
      panels={{
        "token-optimizer": <ExtensionSettingsPage id="token-optimizer" />,
        general: <GeneralSettingsPanel />,
      }}
    />
  );
}

// Void Code: Settings → Chat → Usage display.
export const Route = createFileRoute("/_chat/settings/token-optimizer")({
  component: TokenOptimizerSettingsPage,
});
