import { createFileRoute } from "@tanstack/react-router";

import { AppearanceSettingsPanel } from "../components/settings/AppearanceSettingsPanel";
import { GeneralSettingsPanel } from "../components/settings/SettingsPanels";
import { VoidSettingsPage } from "../components/settings/void/VoidSettingsPage";

function SidebarSettingsPage() {
  return (
    <VoidSettingsPage
      path="/settings/sidebar"
      panels={{ general: <GeneralSettingsPanel />, appearance: <AppearanceSettingsPanel /> }}
    />
  );
}

// Void Code: Settings → Appearance → Sidebar.
export const Route = createFileRoute("/_chat/settings/sidebar")({
  component: SidebarSettingsPage,
});
