// The menu, the tabs and the page look at one answer of the extension host.
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render, stubGlobal } from "../../../../test/render";
import type { ExtensionView } from "./extensions.logic";
import { useExtensions, useExtensionSwitches } from "./useExtensions";

const extension = (parts: Partial<ExtensionView> = {}): ExtensionView => ({
  id: "computer-use",
  name: "Computer Use",
  description: { en: "Control" },
  author: null,
  license: null,
  homepage: null,
  version: "1.0.0",
  enabled: true,
  ready: true,
  loadError: null,
  checkedAt: 1,
  checks: [],
  actions: [],
  operation: null,
  ...parts,
});

/** Every question to the host waits until the test answers it. */
function hostByHand() {
  const waiting: {
    readonly post: boolean;
    readonly answer: (body: object | null) => void;
    /** The app has read the answer. */
    read: boolean;
  }[] = [];
  const network = stubGlobal(
    "fetch",
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const question = {
          post: init?.method === "POST",
          read: false,
          answer: (body: object | null) => {
            if (body === null) return reject(new TypeError("Failed to fetch"));
            const response = Response.json(body);
            const json = () => {
              question.read = true;
              return Promise.resolve(body);
            };
            resolve(Object.assign(response, { json }));
          },
        };
        waiting.push(question);
      }),
  );
  return { waiting, [Symbol.dispose]: () => network[Symbol.dispose]() };
}

function Page({ name }: { readonly name: string }) {
  const handle = useExtensions(true);
  const on = handle.extensions?.[0]?.enabled;
  return (
    <button type="button" onClick={() => void handle.setEnabled("computer-use", !on)}>
      {`${name}: ${handle.unreachable ? "no answer" : on === undefined ? "?" : on ? "on" : "off"}`}
    </button>
  );
}

function Menu() {
  return <p>{`menu: ${useExtensionSwitches(true).get("computer-use") ?? "nothing"}`}</p>;
}

describe("useExtensions", () => {
  it("asks the host once for everyone who looks, and stops when nobody does", async () => {
    using _timers = fakeTimers();
    using host = hostByHand();
    await using screen = await render(
      <>
        <Page name="one" />
        <Page name="two" />
        <Menu />
      </>,
    );
    expect(host.waiting).toHaveLength(1);
    await act(async () => host.waiting[0]!.answer({ ok: true, extensions: [extension()] }));
    await vi.waitFor(() => expect(screen.container.textContent).toBe("one: ontwo: onmenu: on"));

    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(host.waiting).toHaveLength(2);
    // While something runs it asks more often.
    const operation = { action: "setup", phase: "running", message: null } as never;
    await act(async () =>
      host.waiting[1]!.answer({ ok: true, extensions: [extension({ operation })] }),
    );
    await act(() => vi.advanceTimersByTimeAsync(700));
    expect(host.waiting).toHaveLength(3);
    await act(async () => host.waiting[2]!.answer({ ok: true, extensions: [extension()] }));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(host.waiting).toHaveLength(3);

    await screen.unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event("focus"));
    expect(host.waiting).toHaveLength(3);
  });

  it("shows a switch everywhere at once, and no older answer turns it back", async () => {
    using host = hostByHand();
    await using screen = await render(
      <>
        <Page name="one" />
        <Page name="two" />
        <Menu />
      </>,
    );
    await act(async () => host.waiting[0]!.answer({ ok: true, extensions: [extension()] }));
    await vi.waitFor(() => expect(screen.container.textContent).toBe("one: ontwo: onmenu: on"));
    // The window comes back to the front: the host is asked, and answers after the switch.
    window.dispatchEvent(new Event("focus"));
    // Not the test's own mouse, which would bring the window to the front once more.
    await act(() => screen.container.querySelector("button")!.click());
    expect(host.waiting.map(({ post }) => post)).toEqual([false, false, true]);
    const off = "one: offtwo: offmenu: off";
    await act(async () =>
      host.waiting[2]!.answer({ ok: true, extension: extension({ enabled: false }) }),
    );
    await vi.waitFor(() => expect(screen.container.textContent).toBe(off));
    await act(async () => host.waiting[1]!.answer({ ok: true, extensions: [extension()] }));
    await act(() => vi.waitFor(() => expect(host.waiting[1]!.read).toBe(true)));
    expect(screen.container.textContent).toBe(off);
  });

  it("says when the host does not answer, and the menu then says nothing of it", async () => {
    using host = hostByHand();
    await using screen = await render(
      <>
        <Page name="one" />
        <Menu />
      </>,
    );
    await act(async () => host.waiting[0]!.answer(null));
    await vi.waitFor(() =>
      expect(screen.container.textContent).toBe("one: no answermenu: nothing"),
    );
  });

  it("has no switch in the menu for a feature that is not there on this system", async () => {
    using host = hostByHand();
    await using screen = await render(
      <>
        <Page name="one" />
        <Menu />
      </>,
    );
    const absent = extension({ enabled: false, ready: false, unsupported: true });
    await act(async () => host.waiting[0]!.answer({ ok: true, extensions: [absent] }));
    await vi.waitFor(() => expect(screen.container.textContent).toBe("one: offmenu: nothing"));
  });
});
