import { createFileRoute } from "@tanstack/react-router";

import { SettingsPageContainer, SettingsSearchTarget } from "../components/settings/settingsLayout";
import { SkillsPanel, type SkillsTab } from "../components/settings/void/skills/SkillsPanel";
import { useHandleNewThread } from "../hooks/useHandleNewThread";

function SkillsSettingsPage() {
  const { setup, tab, q } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  return (
    <SettingsPageContainer>
      <SettingsSearchTarget id="skills" className="rounded-xl">
        <SkillsPanel
          tab={tab ?? "skills"}
          query={q ?? ""}
          onTab={(next) =>
            void navigate({
              search: ({ tab: _, ...rest }) => (next === "skills" ? rest : { ...rest, tab: next }),
              replace: true,
            })
          }
          onStartThread={
            defaultProjectRef === null
              ? undefined
              : (prompt) => void handleNewThread(defaultProjectRef, { prompt })
          }
          setup={setup === "skills"}
          // Otherwise the dialog would be back with every reload.
          onSetupClose={() => {
            if (setup) void navigate({ search: ({ setup: _, ...rest }) => rest, replace: true });
          }}
        />
      </SettingsSearchTarget>
    </SettingsPageContainer>
  );
}

const TABS: ReadonlySet<unknown> = new Set<SkillsTab>(["discover", "plugins"]);

// Void Code: Settings → Agents → Skills & plugins. "?setup=skills" opens the window that takes the skills over,
// "?tab=discover&q=pdf" the search for skills to install.
export const Route = createFileRoute("/_chat/settings/skills")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { setup?: "skills"; tab?: SkillsTab; q?: string } => ({
    ...(search.setup === "skills" ? { setup: "skills" as const } : {}),
    ...(TABS.has(search.tab) ? { tab: search.tab as SkillsTab } : {}),
    ...(typeof search.q === "string" ? { q: search.q.slice(0, 200) } : {}),
  }),
  component: SkillsSettingsPage,
});
