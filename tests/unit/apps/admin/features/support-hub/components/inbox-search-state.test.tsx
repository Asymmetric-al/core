// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InboxToolbar } from "../../../../../../../apps/admin/features/support-hub/components/toolbar/InboxToolbar";
import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

const hooks = vi.hoisted(() => ({
  q: "",
  setState: vi.fn(async () => new URLSearchParams()),
}));

vi.mock(
  "../../../../../../../apps/admin/node_modules/nuqs/dist/index.js",
  async (original) => ({
    ...(await original<
      typeof import("../../../../../../../apps/admin/node_modules/nuqs/dist/index.js")
    >()),
    useQueryStates: () => [
      {
        q: hooks.q,
        view: "all",
        layout: "board",
        status: "all",
        label: [],
        assignee: "",
        id: "",
        section: "inbox",
      },
      hooks.setState,
    ],
  }),
);

function mountToolbar() {
  const { client, wrapper } = supportQueries();
  client.setQueryData(keys.agents, []);
  client.setQueryData(keys.labels, []);

  return render(<InboxToolbar />, { wrapper });
}

beforeEach(() => {
  hooks.q = "";
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("InboxToolbar search", () => {
  it("shows persisted search and debounces the latest typed draft for 200 ms", () => {
    hooks.q = "receipt";
    mountToolbar();

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    expect(search.value).toBe("receipt");
    expect(hooks.setState).not.toHaveBeenCalled();

    fireEvent.change(search, { target: { value: "thank" } });
    advance(100);
    fireEvent.change(search, { target: { value: "thank you" } });
    expect(search.value).toBe("thank you");
    advance(199);
    expect(hooks.setState).not.toHaveBeenCalled();
    advance(1);
    expect(hooks.setState).toHaveBeenCalledExactlyOnceWith({ q: "thank you" });
  });

  it("clears the visible search immediately and persists it after the debounce", () => {
    hooks.q = "receipt";
    mountToolbar();

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(search.value).toBe("");
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    expect(hooks.setState).not.toHaveBeenCalled();
    advance(200);
    expect(hooks.setState).toHaveBeenCalledExactlyOnceWith({ q: "" });
  });

  it("replaces a pending draft when a saved view or URL changes the persisted search", () => {
    hooks.q = "receipt";
    const { rerender } = mountToolbar();

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    search.focus();
    fireEvent.change(search, { target: { value: "unsaved search" } });
    advance(100);
    hooks.q = "urgent";
    rerender(<InboxToolbar />);
    expect(search.value).toBe("urgent");
    expect(document.activeElement).toBe(search);
    advance(200);
    expect(hooks.setState).not.toHaveBeenCalled();
  });

  it("keeps a cleared search when the earlier debounced query lands late", () => {
    const { rerender } = mountToolbar();

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    fireEvent.change(search, { target: { value: "jkes" } });
    advance(200);
    expect(hooks.setState).toHaveBeenCalledExactlyOnceWith({ q: "jkes" });

    // Select all + Backspace before the URL reflects "jkes".
    fireEvent.change(search, { target: { value: "" } });
    advance(200);
    hooks.q = "jkes";
    rerender(<InboxToolbar />);
    expect(search.value).toBe("");

    advance(200);
    expect(hooks.setState).toHaveBeenLastCalledWith({ q: "" });
    hooks.q = "";
    rerender(<InboxToolbar />);
    advance(200);
    expect(search.value).toBe("");
    expect(hooks.setState.mock.calls).toEqual([[{ q: "jkes" }], [{ q: "" }]]);
  });

  it("keeps typing ahead of debounced queries that land one by one", () => {
    const { rerender } = mountToolbar();

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    fireEvent.change(search, { target: { value: "jk" } });
    advance(200);
    fireEvent.change(search, { target: { value: "jkes" } });
    advance(200);
    fireEvent.change(search, { target: { value: "jkes r" } });

    hooks.q = "jk";
    rerender(<InboxToolbar />);
    expect(search.value).toBe("jkes r");
    hooks.q = "jkes";
    rerender(<InboxToolbar />);
    expect(search.value).toBe("jkes r");

    advance(200);
    expect(hooks.setState.mock.calls).toEqual([
      [{ q: "jk" }],
      [{ q: "jkes" }],
      [{ q: "jkes r" }],
    ]);
    hooks.q = "jkes r";
    rerender(<InboxToolbar />);
    advance(200);
    expect(search.value).toBe("jkes r");
    expect(hooks.setState).toHaveBeenCalledTimes(3);
  });

  it("keeps typing that follows Reset filters before the reset lands", () => {
    hooks.q = "receipt";
    const { rerender } = mountToolbar();

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(hooks.setState).toHaveBeenCalledExactlyOnceWith({
      q: "",
      status: "all",
      label: [],
      assignee: "",
    });
    fireEvent.change(search, { target: { value: "urgent" } });

    hooks.q = "";
    rerender(<InboxToolbar />);
    expect(search.value).toBe("urgent");
    advance(200);
    expect(hooks.setState).toHaveBeenLastCalledWith({ q: "urgent" });
  });

  it("follows back and forward navigation after its own query has landed", () => {
    const { rerender } = mountToolbar();

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    fireEvent.change(search, { target: { value: "receipt" } });
    advance(200);
    hooks.q = "receipt";
    rerender(<InboxToolbar />);
    expect(search.value).toBe("receipt");

    hooks.q = "";
    rerender(<InboxToolbar />);
    expect(search.value).toBe("");
    hooks.q = "receipt";
    rerender(<InboxToolbar />);
    expect(search.value).toBe("receipt");
    advance(200);
    expect(hooks.setState).toHaveBeenCalledExactlyOnceWith({ q: "receipt" });
  });

  it("cancels a pending URL update when the toolbar unmounts", () => {
    const { unmount } = mountToolbar();
    fireEvent.change(
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Search conversations",
      }),
      {
        target: { value: "pending" },
      },
    );
    unmount();
    advance(200);
    expect(hooks.setState).not.toHaveBeenCalled();
  });
});
