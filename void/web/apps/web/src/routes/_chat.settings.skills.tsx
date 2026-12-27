import { createFileRoute } from "@tanstack/react-router";

import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { SkillsPanel } from "../components/settings/void/skills/SkillsPanel";

function SkillsSettingsPage() {
  return (
    <SettingsPageContainer>
      <SkillsPanel />
    </SettingsPageContainer>
  );
}

// Void Code: Settings → Skills & Plugins.
export const Route = createFileRoute("/_chat/settings/skills")({
  component: SkillsSettingsPage,
});
