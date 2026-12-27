import { createFileRoute } from "@tanstack/react-router";

import { AppearanceSettingsPanel } from "../components/settings/AppearanceSettingsPanel";
import { VoidSettingsPage } from "../components/settings/void/VoidSettingsPage";

function TypographySettingsPage() {
  return (
    <VoidSettingsPage
      path="/settings/typography"
      panels={{ appearance: <AppearanceSettingsPanel /> }}
    />
  );
}

// Void Code: Settings → Appearance → Fonts.
export const Route = createFileRoute("/_chat/settings/typography")({
  component: TypographySettingsPage,
});
