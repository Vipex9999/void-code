import { createFileRoute } from "@tanstack/react-router";

import { ExtensionSettingsPage } from "../components/settings/void/ExtensionSettingsPage";

function ComputerUseSettingsPage() {
  return <ExtensionSettingsPage id="computer-use" />;
}

// Void Code: Settings → Void Code → one extension's own page.
export const Route = createFileRoute("/_chat/settings/computer-use")({
  component: ComputerUseSettingsPage,
});
