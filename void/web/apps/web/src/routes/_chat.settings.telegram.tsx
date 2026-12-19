import { createFileRoute } from "@tanstack/react-router";

import { ExtensionSettingsPage } from "../components/settings/void/ExtensionSettingsPage";

function TelegramSettingsPage() {
  return <ExtensionSettingsPage id="telegram" />;
}

// Void Code: Settings → Void Code → one extension's own page.
export const Route = createFileRoute("/_chat/settings/telegram")({
  component: TelegramSettingsPage,
});
