// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { InboxToolbar } from "../../../../../../../apps/admin/features/support-hub/components/toolbar/InboxToolbar";
import {
  debounce,
  useQueryState,
} from "../../../../../../../apps/admin/node_modules/nuqs/dist/index.js";
import {
  NuqsTestingAdapter,
  withNuqsTestingAdapter,
} from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";

import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

function mountToolbar(searchParams = "") {
  const { client, wrapper, fetchSupport } = supportQueries();
  client.setQueryData(keys.agents, []);
  client.setQueryData(keys.labels, []);
  onTestFinished(() => {
    expect(fetchSupport).not.toHaveBeenCalled();
  });

  const { result: query } = renderHook(
    () => useQueryState("q", { limitUrlUpdates: debounce(Infinity) }),
    {
      wrapper: withNuqsTestingAdapter({ searchParams }),
    },
  );

  const updates = vi.fn<(query: string) => void>();

  function toolbar(params: string, hasMemory: boolean) {
    return (
      <NuqsTestingAdapter
        searchParams={params}
        hasMemory={hasMemory}
        onUrlUpdate={({ queryString }) => updates(queryString)}
      >
        <InboxToolbar />
      </NuqsTestingAdapter>
    );
  }

  const { unmount, rerender } = render(toolbar(searchParams, false), {
    wrapper,
  });

  function navigate(q: string) {
    rerender(toolbar(q ? new URLSearchParams({ q }).toString() : "", true));
  }

  async function keepUrlPending(send: () => void) {
    const [persisted, setQuery] = query.current;

    await act(async () => {
      send();
      await setQuery(persisted);
    });
  }

  async function advanceWithUrlPending(ms: number) {
    await keepUrlPending(() => {
      vi.advanceTimersByTime(ms);
      vi.advanceTimersByTime(1);
    });
  }

  return {
    updates,
    navigate,
    advanceWithUrlPending,
    keepUrlPending,
    query,
    unmount,
  };
}

beforeEach(() => {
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
    const { updates, query } = mountToolbar("?q=receipt");

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    expect(search.value).toBe("receipt");
    expect(updates).not.toHaveBeenCalled();

    fireEvent.change(search, { target: { value: "thank" } });
    advance(100);
    fireEvent.change(search, { target: { value: "thank you" } });
    expect(search.value).toBe("thank you");
    advance(199);
    expect(query.current[0]).toBe("receipt");
    expect(updates).not.toHaveBeenCalled();
    advance(1);
    expect(query.current[0]).toBe("thank you");
    advance(1);
    expect(updates).toHaveBeenCalledExactlyOnceWith("?q=thank+you");
  });

  it("clears the visible search immediately and persists it after the debounce", () => {
    const { updates, query } = mountToolbar("?q=receipt");

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(search.value).toBe("");
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    expect(updates).not.toHaveBeenCalled();
    expect(query.current[0]).toBe("receipt");
    advance(200);
    expect(query.current[0]).toBeNull();
    advance(1);
    expect(updates).toHaveBeenCalledExactlyOnceWith("");
  });

  it("replaces a pending draft when a saved view or URL changes the persisted search", () => {
    const { updates, navigate } = mountToolbar("?q=receipt");

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    search.focus();
    fireEvent.change(search, { target: { value: "unsaved search" } });
    advance(100);
    navigate("urgent");
    expect(search.value).toBe("urgent");
    expect(document.activeElement).toBe(search);
    advance(200);
    advance(1);
    expect(updates).not.toHaveBeenCalled();
  });

  it("keeps a cleared search when the earlier debounced query lands late", async () => {
    const { updates, navigate, advanceWithUrlPending } = mountToolbar();

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    fireEvent.change(search, { target: { value: "jkes" } });
    await advanceWithUrlPending(200);
    expect(updates).toHaveBeenCalledExactlyOnceWith("?q=jkes");

    // Select all + Backspace before the URL reflects "jkes".
    fireEvent.change(search, { target: { value: "" } });
    advance(200);
    navigate("jkes");
    expect(search.value).toBe("");

    advance(200);
    advance(1);
    expect(updates).toHaveBeenLastCalledWith("");
    navigate("");
    advance(200);
    advance(1);
    expect(search.value).toBe("");
    expect(updates.mock.calls).toEqual([["?q=jkes"], [""]]);
  });

  it("keeps typing ahead of debounced queries that land one by one", async () => {
    const { updates, navigate, advanceWithUrlPending } = mountToolbar();

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    fireEvent.change(search, { target: { value: "jk" } });
    await advanceWithUrlPending(200);
    fireEvent.change(search, { target: { value: "jkes" } });
    await advanceWithUrlPending(200);
    fireEvent.change(search, { target: { value: "jkes r" } });

    navigate("jk");
    expect(search.value).toBe("jkes r");
    navigate("jkes");
    expect(search.value).toBe("jkes r");

    advance(200);
    advance(1);
    expect(updates.mock.calls).toEqual([["?q=jk"], ["?q=jkes"], ["?q=jkes+r"]]);
    navigate("jkes r");
    advance(200);
    advance(1);
    expect(search.value).toBe("jkes r");
    expect(updates).toHaveBeenCalledTimes(3);
  });

  it("keeps typing that follows Reset filters before the reset lands", async () => {
    const { updates, navigate, keepUrlPending } = mountToolbar(
      "?q=receipt&status=open&label=vip&assignee=me",
    );

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    await keepUrlPending(() => {
      fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
      vi.advanceTimersByTime(0);
    });
    expect(updates).toHaveBeenCalledExactlyOnceWith("");
    fireEvent.change(search, { target: { value: "urgent" } });

    navigate("");
    expect(search.value).toBe("urgent");
    advance(200);
    advance(1);
    expect(updates).toHaveBeenLastCalledWith("?q=urgent");
  });

  it("follows back and forward navigation after its own query has landed", () => {
    const { updates, navigate } = mountToolbar();

    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Search conversations",
    });

    fireEvent.change(search, { target: { value: "receipt" } });
    advance(200);
    advance(1);
    navigate("receipt");
    expect(search.value).toBe("receipt");

    navigate("");
    expect(search.value).toBe("");
    navigate("receipt");
    expect(search.value).toBe("receipt");
    advance(200);
    advance(1);
    expect(updates).toHaveBeenCalledExactlyOnceWith("?q=receipt");
  });

  it("cancels a pending URL update when the toolbar unmounts", () => {
    const { updates, unmount } = mountToolbar();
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
    advance(1);
    expect(updates).not.toHaveBeenCalled();
  });
});
