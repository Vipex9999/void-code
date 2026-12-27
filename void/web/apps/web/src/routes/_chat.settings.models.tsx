import { createFileRoute } from "@tanstack/react-router";

import { ThreadsSettingsPanel } from "../components/settings/SettingsPanels";
import { VoidSettingsPage } from "../components/settings/void/VoidSettingsPage";

function ModelsSettingsPage() {
  return (
    <VoidSettingsPage path="/settings/models" panels={{ threads: <ThreadsSettingsPanel /> }} />
  );
}

// Void Code: Settings → Agents → Model & permissions.
export const Route = createFileRoute("/_chat/settings/models")({
  component: ModelsSettingsPage,
});
