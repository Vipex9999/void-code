import { createFileRoute } from "@tanstack/react-router";

import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { SkillsPanel } from "../components/settings/void/skills/SkillsPanel";

function SkillsSettingsPage() {
  const { setup } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <SettingsPageContainer>
      <SkillsPanel
        setup={setup === "skills"}
        // Otherwise the dialog would be back with every reload.
        onSetupClose={() => {
          if (setup) void navigate({ search: ({ setup: _, ...rest }) => rest, replace: true });
        }}
      />
    </SettingsPageContainer>
  );
}

// Void Code: Settings → Skills & Plugins. "?setup=skills" opens the window that takes the skills over.
export const Route = createFileRoute("/_chat/settings/skills")({
  validateSearch: (search: Record<string, unknown>): { setup?: "skills" } =>
    search.setup === "skills" ? { setup: "skills" } : {},
  component: SkillsSettingsPage,
});
