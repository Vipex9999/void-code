// T3 Code's own section, row, fold and page parts, rendered with and without a view around them.
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { getTranslationsSnapshot, GTProvider } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { initializeI18n } from "../../../i18n/initializeI18n";
import { AdvancedSettings } from "../AdvancedSettings";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settingsLayout";
import type { VoidPanelRule } from "./voidSettingsPlaces";
import { VoidSettingsView } from "./VoidSettingsView";

initializeI18n();
const translations = await getTranslationsSnapshot("en");
const router = createRouter({
  routeTree: createRootRoute(),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
await router.load();

/** The markup with the app's language and router around it, and no server connected. */
const html = (ui: ReactNode) =>
  renderToStaticMarkup(
    <GTProvider locale="en" translations={translations}>
      <RouterContextProvider router={router}>{ui}</RouterContextProvider>
    </GTProvider>,
  );

function ContrastPanel() {
  return (
    <SettingsPageContainer>
      <SettingsSection id="interface" title="Interface">
        <SettingsRow id="contrast" title="Contrast" />
        <SettingsRow id="chat-width" title="Chat width">
          <SettingsRow title="Inside chat width" />
          <SettingsSection title="Section inside">
            <SettingsRow title="Inside the section" />
          </SettingsSection>
        </SettingsRow>
        <SettingsRow title="Without an id" />
        <AdvancedSettings targetIds={["animations", "context"]}>
          <SettingsRow id="animations" title="Animations" />
          <SettingsRow id="context" title="Context" />
        </AdvancedSettings>
      </SettingsSection>
      <SettingsSection id="fonts" title="Fonts">
        <SettingsRow id="code-font" title="Code font" />
      </SettingsSection>
      <SettingsSection title="Section without an id">
        <SettingsRow id="other" title="Other" />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

const view = (...rules: (VoidPanelRule | undefined)[]) =>
  html(
    <VoidSettingsView
      parts={rules.map((rule, index) => ({
        id: String(index),
        panel: <ContrastPanel />,
        ...(rule ? { rule } : {}),
      }))}
    />,
  );

/** Headings in the order of the page; "Advanced" stands for the fold, closed as on opening. */
const outline = (markup: string) =>
  [...markup.matchAll(/<h[23][^>]*>(?:<[^>]*>)*([^<]*)|(Advanced)<\/button>/g)].map(
    (match) => match[1] ?? match[2],
  );

describe("settings parts and the view around them", () => {
  it("show a page without a view as T3 Code has it", () => {
    expect(outline(html(<ContrastPanel />))).toEqual([
      "Interface",
      "Contrast",
      "Chat width",
      "Inside chat width",
      "Section inside",
      "Inside the section",
      "Without an id",
      "Advanced",
      "Fonts",
      "Code font",
      "Section without an id",
      "Other",
    ]);
  });

  it("show a whole panel in a view exactly like the page alone", () => {
    expect(view(undefined)).toBe(html(<ContrastPanel />));
  });

  it("divide a panel without losing or doubling anything", () => {
    const here = { rows: { only: ["contrast", "animations"] } };
    const rest = { rows: { except: ["contrast", "animations"] } };
    const one = view({ sections: { only: ["interface"] }, parts: { interface: here } });
    const other = view({ sections: { except: ["fonts"] }, parts: { interface: rest } });
    expect(outline(one)).toEqual(["Interface", "Contrast", "Advanced"]);
    expect(outline(other)).toEqual([
      "Interface",
      "Chat width",
      // What a shown row holds belongs to it, whatever the rules say.
      "Inside chat width",
      "Section inside",
      "Inside the section",
      "Without an id",
      "Advanced",
      "Section without an id",
      "Other",
    ]);
    expect(outline(view({ sections: { only: ["fonts"] } }))).toEqual(["Fonts", "Code font"]);
  });

  it("drop a fold with nothing left in it, and can have another heading", () => {
    const rule = { rows: { only: ["chat-width"] }, title: "In the chat" };
    const markup = view({
      sections: { only: ["interface"] },
      parts: { interface: rule },
    });
    expect(outline(markup)).toEqual([
      "In the chat",
      "Chat width",
      "Inside chat width",
      "Section inside",
      "Inside the section",
    ]);
  });

  it("bring rows to the top and leave the others in place", () => {
    const rule = { first: ["chat-width"] };
    const markup = view({
      sections: { only: ["interface"] },
      parts: { interface: rule },
    });
    expect(outline(markup)).toEqual([
      "Interface",
      "Chat width",
      "Inside chat width",
      "Section inside",
      "Inside the section",
      "Contrast",
      "Without an id",
      "Advanced",
    ]);
  });

  it("have one page around several panels", () => {
    const markup = view({ sections: { only: ["fonts"] } }, { sections: { only: ["interface"] } });
    expect(markup.match(/data-settings-page-scroll/g)).toHaveLength(1);
    expect(outline(markup).slice(0, 3)).toEqual(["Fonts", "Code font", "Interface"]);
  });
});
