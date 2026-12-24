// @vitest-environment jsdom
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  cleanup,
  fireEvent,
  render as renderBase,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { z } from "zod";
import { listenForBack } from "../../../../apps/admin/components/studio/back-listener";
import {
  ShellNavigationProvider,
  useShellNavigation,
  useStudioDirtyState,
  useStudioFullscreen,
} from "../../../../apps/admin/components/studio/shell-navigation-guard";
import { FragmentHistory } from "../../../../packages/ui/components/fragment-history";
import { shieldPageWhile } from "../../../../packages/ui/lib/page-shield";
import { hearTraversalsFirst } from "../../../../packages/ui/lib/traversals";

hearTraversalsFirst();

const push = vi.fn<(href: string) => void>();

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  push,
  replace: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "admin-test",
};

function render(ui: React.ReactElement) {
  return renderBase(ui, {
    wrapper: ({ children }) => (
      <AppRouterContext.Provider value={router}>
        {children}
      </AppRouterContext.Provider>
    ),
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  push.mockReset();
});

function Editor({
  dirty = true,
  fullscreen = false,
}: {
  dirty?: boolean;
  fullscreen?: boolean;
}) {
  useStudioDirtyState(dirty);
  const root = useRef<HTMLDivElement>(null);
  useStudioFullscreen(fullscreen, root);
  const { requestAction } = useShellNavigation();

  return (
    <div ref={root} tabIndex={-1}>
      <a href="/crm">CRM</a>
      <button
        type="button"
        onClick={() => requestAction(() => push("/reports"))}
      >
        Search result
      </button>
    </div>
  );
}

describe("shell editor navigation", () => {
  it("confirms links and page-search commands, and lets staff keep editing", async () => {
    const view = render(
      <ShellNavigationProvider>
        <Editor />
      </ShellNavigationProvider>,
    );

    fireEvent.click(view.getByRole("link", { name: "CRM" }));
    expect(view.getByRole("alertdialog").textContent).toContain(
      "Discard unsaved changes?",
    );
    fireEvent.click(view.getByRole("button", { name: "Keep editing" }));
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("button", { name: "Search result" }));
    fireEvent.click(view.getByRole("button", { name: "Discard changes" }));
    await waitFor(() =>
      expect(push).toHaveBeenCalledExactlyOnceWith("/reports"),
    );
  });

  it("leaves modified links alone and stops prompting once saved", () => {
    const view = render(
      <ShellNavigationProvider>
        <Editor />
      </ShellNavigationProvider>,
    );

    fireEvent.click(view.getByRole("link", { name: "CRM" }), { ctrlKey: true });
    expect(view.queryByRole("alertdialog")).toBeNull();
    view.rerender(
      <ShellNavigationProvider>
        <Editor dirty={false} />
      </ShellNavigationProvider>,
    );
    fireEvent.click(view.getByRole("button", { name: "Search result" }));
    expect(push).toHaveBeenCalledWith("/reports");
  });

  it("restores a blocked history traversal before asking to discard", () => {
    const go = vi.spyOn(history, "go").mockImplementation(() => {});

    const view = render(
      <ShellNavigationProvider>
        <Editor />
      </ShellNavigationProvider>,
    );

    history.pushState({}, "", "/email");
    const state = z.record(z.string(), z.unknown()).parse(history.state);
    fireEvent.popState(window, {
      state: { ...state, coreShellIndex: 0 },
    });
    expect(go).toHaveBeenCalledWith(1);
    fireEvent.popState(window, {
      state: {
        ...z.record(z.string(), z.unknown()).parse(history.state),
        coreShellIndex: 1,
      },
    });
    expect(view.getByRole("alertdialog")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Discard changes" }));
    expect(go).toHaveBeenLastCalledWith(-1);
  });

  it("answers Back before a router that listened before the editor loaded", () => {
    const go = vi.spyOn(history, "go").mockImplementation(() => {});
    const leave = vi.fn<(event: PopStateEvent) => void>();
    listenForBack();
    window.addEventListener("popstate", leave, true);

    try {
      const view = render(
        <ShellNavigationProvider>
          <Editor />
        </ShellNavigationProvider>,
      );

      history.pushState({}, "", "/email");
      const state = z.record(z.string(), z.unknown()).parse(history.state);
      const here = z.number().parse(state.coreShellIndex);
      fireEvent.popState(window, {
        state: { ...state, coreShellIndex: here - 1 },
      });
      expect(leave).not.toHaveBeenCalled();
      expect(go).toHaveBeenCalledWith(1);

      fireEvent.popState(window, { state });
      expect(leave).not.toHaveBeenCalled();
      fireEvent.click(view.getByRole("button", { name: "Discard changes" }));
      expect(go).toHaveBeenLastCalledWith(-1);

      fireEvent.popState(window, {
        state: { ...state, coreShellIndex: here - 1 },
      });
      expect(leave).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener("popstate", leave, true);
    }
  });

  it("still asks before Back leaves, once a covered page has refused Back", () => {
    const go = vi.spyOn(history, "go").mockImplementation(() => {});

    const view = render(
      <ShellNavigationProvider>
        <Editor />
        <span data-concealed="" />
      </ShellNavigationProvider>,
    );

    history.pushState({}, "", "/email");
    const state = z.record(z.string(), z.unknown()).parse(history.state);
    const here = z.number().parse(state.coreShellIndex);
    const back = { state: { ...state, coreShellIndex: here - 1 } };

    const dropShield = shieldPageWhile(
      view.container.querySelector("[data-concealed]"),
      "data-concealed",
    );

    fireEvent.popState(window, back);
    expect(go).not.toHaveBeenCalled();
    expect(view.queryByRole("alertdialog")).toBeNull();
    expect(location.pathname).toBe("/email");
    expect(history.state).toEqual(state);

    dropShield();
    fireEvent.popState(window, back);
    expect(go).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("asks once when Back leaves for a page's own place, and not when it stays on the page (FR-175)", async () => {
    const view = render(
      <ShellNavigationProvider>
        <FragmentHistory />
        <Editor />
      </ShellNavigationProvider>,
    );

    const followFragmentAsABrowser = (place: string) => {
      History.prototype.pushState.call(history, null, "", place);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    };

    history.pushState({}, "", "/contributions");
    followFragmentAsABrowser("#content");
    history.pushState({}, "", "/email");
    followFragmentAsABrowser("#content");

    history.back();
    await waitFor(() => expect(location.href).toMatch(/\/email$/));
    expect(view.queryByRole("alertdialog")).toBeNull();

    history.back();
    await expect(view.findAllByRole("alertdialog")).resolves.toHaveLength(1);
    expect(location.href).toMatch(/\/email$/);
    fireEvent.click(view.getByRole("button", { name: "Keep editing" }));
    expect(location.href).toMatch(/\/email$/);
  });

  it("returns over every entry a jump crossed, also the ones of a page's own places (FR-179)", () => {
    const go = vi.spyOn(history, "go").mockImplementation(() => {});

    const entries = Object.assign(new EventTarget(), {
      currentEntry: { index: 3 },
    });

    vi.stubGlobal("navigation", entries);

    const traverse = (to: number, coreShellIndex: number) => {
      const from = entries.currentEntry;
      entries.currentEntry = { index: to };
      entries.dispatchEvent(
        Object.assign(new Event("currententrychange"), {
          navigationType: "traverse",
          from,
        }),
      );
      fireEvent.popState(window, { state: { coreShellIndex } });
    };

    const shellIndex = () =>
      z.object({ coreShellIndex: z.number() }).parse(history.state)
        .coreShellIndex;

    try {
      const view = render(
        <ShellNavigationProvider>
          <Editor />
        </ShellNavigationProvider>,
      );

      const list = shellIndex();
      history.pushState({}, "", "/contributions");
      history.pushState({}, "", "/email");
      const editor = shellIndex();

      traverse(0, list);
      expect(go).toHaveBeenLastCalledWith(3);
      traverse(3, editor);
      fireEvent.click(view.getByRole("button", { name: "Discard changes" }));
      expect(go).toHaveBeenLastCalledWith(-3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not overwrite a later framework history wrapper during cleanup", () => {
    const originalPush = Object.getOwnPropertyDescriptor(history, "pushState");

    try {
      const view = render(
        <ShellNavigationProvider>
          <Editor dirty={false} />
        </ShellNavigationProvider>,
      );

      const wrappedPush = history.pushState.bind(history);

      const frameworkPush: History["pushState"] = function frameworkPush(
        this: History,
        data,
        unused,
        url,
      ) {
        wrappedPush(data, unused, url);
      };

      history.pushState = frameworkPush;
      view.unmount();
      expect(history).toHaveProperty("pushState", frameworkPush);
      history.pushState({}, "", "/crm");
      expect(
        z.record(z.string(), z.unknown()).parse(history.state).coreShellIndex,
      ).toBeUndefined();
    } finally {
      if (originalPush) {
        Object.defineProperty(history, "pushState", originalPush);
      } else {
        Reflect.deleteProperty(history, "pushState");
      }
    }
  });

  it("moves focus into fullscreen and restores the previous control on exit", () => {
    const view = render(
      <ShellNavigationProvider>
        <button type="button">Full screen</button>
        <Editor dirty={false} />
      </ShellNavigationProvider>,
    );

    const trigger = view.getByRole("button", { name: "Full screen" });
    trigger.focus();
    view.rerender(
      <ShellNavigationProvider>
        <button type="button">Full screen</button>
        <Editor dirty={false} fullscreen />
      </ShellNavigationProvider>,
    );
    expect(
      document.activeElement?.contains(view.getByRole("link", { name: "CRM" })),
    ).toBe(true);
    view.rerender(
      <ShellNavigationProvider>
        <button type="button">Full screen</button>
        <Editor dirty={false} />
      </ShellNavigationProvider>,
    );
    expect(document.activeElement).toBe(trigger);
  });
});
