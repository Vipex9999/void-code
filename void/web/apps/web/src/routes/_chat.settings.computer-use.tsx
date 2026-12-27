import { createFileRoute } from "@tanstack/react-router";

import { ExtensionSettingsPage } from "../components/settings/void/ExtensionSettingsPage";

function ComputerUseSettingsPage() {
  return <ExtensionSettingsPage id="computer-use" />;
}

// Void Code: Settings → Agents → Computer Use.
export const Route = createFileRoute("/_chat/settings/computer-use")({
  component: ComputerUseSettingsPage,
});
