import { createFileRoute } from "@tanstack/react-router";

import { AboutSettingsPanel } from "../components/settings/SettingsPanels";
import { VoidAboutPanel } from "../components/settings/void/VoidAboutPanel";
import { VoidSettingsPage } from "../components/settings/void/VoidSettingsPage";

function VoidAboutSettingsPage() {
  return (
    <VoidSettingsPage
      path="/settings/void-about"
      panels={{ "void-about": <VoidAboutPanel />, about: <AboutSettingsPanel /> }}
    />
  );
}

// Void Code: Settings → System → About Void Code.
export const Route = createFileRoute("/_chat/settings/void-about")({
  component: VoidAboutSettingsPage,
});
