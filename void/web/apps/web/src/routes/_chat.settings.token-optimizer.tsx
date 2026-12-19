import { createFileRoute } from "@tanstack/react-router";

import { ExtensionSettingsPage } from "../components/settings/void/ExtensionSettingsPage";

function TokenOptimizerSettingsPage() {
  return <ExtensionSettingsPage id="token-optimizer" />;
}

// Void Code: Settings → Void Code → one extension's own page.
export const Route = createFileRoute("/_chat/settings/token-optimizer")({
  component: TokenOptimizerSettingsPage,
});
