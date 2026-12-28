// The whole app on one of its settings pages, with an invented environment, for the browser tests of the settings. A test
// that uses it swaps the sign-in and the connection itself (vi.mock has to stand in the test file).
import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS } from "@t3tools/contracts";
import { type ClientSettings, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "../src/AppRoot";
import type { ExtensionView } from "../src/components/settings/void/extensions.logic";
import { extensionHostUrl } from "../src/components/settings/void/useExtensions";
import * as primaryAuth from "../src/environments/primary/auth";
import { __setClientSettingsForTests } from "../src/hooks/useSettings";
import { getRouter } from "../src/router";
import { answerRpc, installFakeEnvironment } from "./fakeEnvironment";
import { render, stubGlobal } from "./render";

// The app fetches a page when it is opened. Here all of them are fetched before the first test, whose time is limited.
const pages = getRouter(createMemoryHistory());
await Promise.all(
  Object.values(pages.routesById)
    .filter(({ id }) => id.startsWith("/_chat/settings") || "/_chat/settings".startsWith(id))
    .map((route) => pages.loadRouteChunk(route)),
);

/** An invented extension host: it switches and says so, and counts how often it was asked for all of them. */
export function fakeExtensionHost(initial: readonly ExtensionView[]) {
  let extensions = initial;
  let asked = 0;
  return {
    asked: () => asked,
    set: (id: string, parts: Partial<ExtensionView>) => {
      extensions = extensions.map((extension) =>
        extension.id === id ? { ...extension, ...parts } : extension,
      );
    },
    answer(url: URL, init?: RequestInit): Response {
      if (init?.method !== "POST") {
        asked += 1;
        return Response.json({ ok: true, extensions });
      }
      const [id, what] = url.pathname.split("/").slice(3);
      if (what === "enabled") {
        this.set(id!, { enabled: JSON.parse(String(init.body)).enabled === true });
      }
      return Response.json({
        ok: true,
        extension: extensions.find((extension) => extension.id === id),
      });
    },
  };
}

export async function openSettings(
  path: string,
  options: {
    readonly width?: number;
    readonly height?: number;
    readonly client?: Partial<ClientSettings>;
    readonly server?: Record<string, unknown>;
    readonly host?: ReturnType<typeof fakeExtensionHost>;
    /** Other local services of Void Code; whatever it leaves out does not answer. */
    readonly services?: (url: URL, init?: RequestInit) => Response | undefined;
    readonly threads?: Parameters<typeof installFakeEnvironment>[0];
    readonly environment?: Parameters<typeof installFakeEnvironment>[1];
  } = {},
) {
  await using stack = new AsyncDisposableStack();
  // Last of all, when the app is gone: what it kept in the window must not reach the next test.
  stack.defer(() => localStorage.clear());
  stack.use(
    installFakeEnvironment(options.threads ?? [], {
      ...options.environment,
      ...(options.server === undefined ? {} : { settings: options.server }),
    }),
  );
  stack.use(
    answerRpc(WS_METHODS.voidPlanFolders, () =>
      Effect.succeed({
        projectsRoot: "/home/render/Projects",
        scratchRoot: "/home/render/Scratch",
        customProjects: false,
        customScratch: false,
        items: [],
      }),
    ),
  );
  // Only the invented environment answers: Void Code's own services belong to a real app on this computer.
  const answer = globalThis.fetch;
  stack.use(
    stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (options.host && url.href.startsWith(extensionHostUrl())) {
        return options.host.answer(url, init);
      }
      const served = options.services?.(url, init);
      if (served) return served;
      if (url.origin !== location.origin) throw new TypeError("Failed to fetch");
      return answer(input, init);
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    ...options.client,
  });
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  await page.viewport(options.width ?? 1280, options.height ?? 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  // AppRoot owns the application router.
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
  return { app: stack.move(), router, screen };
}
