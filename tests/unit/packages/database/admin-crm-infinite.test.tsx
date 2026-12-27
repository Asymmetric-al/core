// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { useAdminCrmRecordsInfiniteGrid } from "../../../../packages/database/hooks/admin-crm-infinite";
import { useGridStaging } from "../../../../packages/database/hooks/use-grid-staging";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

const RECORDS = [
  { id: "rec-1", displayName: "Ada", lifecycleStatus: "active" },
  { id: "rec-2", displayName: "Ben", lifecycleStatus: "lapsed" },
  { id: "rec-3", displayName: "Cy", lifecycleStatus: "prospect" },
  { id: "rec-4", displayName: "Di", lifecycleStatus: "lapsed" },
];

function readFetchUrl(input: RequestInfo | URL) {
  if (input instanceof Request) {
    return input.url;
  }

  if (input instanceof URL) {
    return input.toString();
  }

  return input;
}

function recordsFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(
      input instanceof Request ? input.url : input,
      "http://localhost",
    );

    const statuses = url.searchParams.getAll("status");

    const rows = statuses.length
      ? RECORDS.filter((row) => statuses.includes(row.lifecycleStatus))
      : RECORDS;

    return {
      ok: true,
      json: async () => ({
        configured: true,
        missing: [],
        mode: "local",
        rows,
        hasMore: false,
        nextCursor: null,
      }),
    };
  });
}

function pagedRecordsFetch(pages: { id: string; displayName?: string }[][]) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(
      input instanceof Request ? input.url : input,
      "http://localhost",
    );

    const index = Number(url.searchParams.get("after") ?? 0);
    const hasMore = index + 1 < pages.length;

    return Response.json({
      configured: true,
      missing: [],
      mode: "local",
      rows: pages[index],
      hasMore,
      nextCursor: hasMore ? String(index + 1) : null,
    });
  });
}

function numberedIds(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, index) =>
    String(from + index),
  );
}

type BoundaryState = { error: Error | null };

class CaptureErrors extends React.Component<
  { children: React.ReactNode; errors: Error[] },
  BoundaryState
> {
  constructor(props: { children: React.ReactNode; errors: Error[] }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error) {
    this.props.errors.push(error);
  }

  render() {
    return this.state.error ? null : this.props.children;
  }
}

function wrapperCapturing(errors: Error[]) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryProvider>
        <CaptureErrors errors={errors}>{children}</CaptureErrors>
      </QueryProvider>
    );
  };
}

function rowIds(rows: { id: string }[]) {
  return rows.map((row) => row.id);
}

async function expectRows(
  read: () => { id: string }[],
  errors: Error[],
  ids: string[],
) {
  await waitFor(() => {
    expect(errors.map((error) => error.message)).toEqual([]);
    expect(rowIds(read())).toEqual(ids);
  });
}

let consoleError: { mockRestore: () => void };

beforeEach(() => {
  getQueryClient().clear();
  // React logs every error a boundary catches; the assertions read `errors`.
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  consoleError.mockRestore();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

const ALL_IDS = ["rec-1", "rec-2", "rec-3", "rec-4"];
const ACTIVE = [{ id: "lifecycleStatus", value: ["active"] }];
const LAPSED = [{ id: "lifecycleStatus", value: ["lapsed"] }];

describe("useGridStaging", () => {
  it("reuses the current collection and starts empty with a fresh ID on every fingerprint change", () => {
    const { result, rerender } = renderHook(
      (fingerprint: string) => useGridStaging<{ id: string }>(fingerprint),
      { initialProps: "A" },
    );

    const first = result.current;

    first.insert({ id: "a" });
    rerender("A");
    expect(result.current).toBe(first);
    expect(result.current.has("a")).toBe(true);

    rerender("B");

    const second = result.current;

    expect(second).not.toBe(first);
    expect(second.size).toBe(0);
    second.insert({ id: "b" });
    rerender("A");
    expect(result.current).not.toBe(first);
    expect(result.current).not.toBe(second);
    expect(result.current.size).toBe(0);
    expect(new Set([first.id, second.id, result.current.id]).size).toBe(3);
  });
});

describe("useAdminCrmRecordsInfiniteGrid", () => {
  it("retries a suspended sort without replacing a registered collection ID", async () => {
    vi.stubGlobal("fetch", recordsFetch());

    const errors: Error[] = [];
    let resume: () => void;

    const pause = new Promise<void>((resolve) => {
      resume = resolve;
    });

    const attempted = vi.fn<(id: string) => void>();

    const { result } = renderHook(
      () => {
        const grid = useAdminCrmRecordsInfiniteGrid();

        if (grid.sorting[0]?.id === "displayName") {
          attempted(grid.sorting[0].id);
          React.use(pause);
        }

        return grid;
      },
      { wrapper: wrapperCapturing(errors) },
    );

    await expectRows(() => result.current.rows, errors, ALL_IDS);
    await act(async () => {
      React.startTransition(() => {
        result.current.onSortingChange([{ id: "displayName", desc: false }]);
      });
    });
    expect(attempted).toHaveBeenCalledWith("displayName");
    expect(result.current.sorting[0]?.id).not.toBe("displayName");
    await act(async () => {
      resume();
      await pause;
    });

    await expectRows(() => result.current.rows, errors, ALL_IDS);
    expect(result.current.sorting[0]?.id).toBe("displayName");
  });

  it("preserves the raw ordered filters in the query key across equivalent updates", async () => {
    vi.stubGlobal("fetch", recordsFetch());

    const errors: Error[] = [];

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: wrapperCapturing(errors),
      reactStrictMode: true,
    });

    await expectRows(() => result.current.rows, errors, ALL_IDS);

    const filters = [{ value: { z: 1, a: 2 }, id: "extra", label: "raw" }];

    act(() => result.current.onFiltersChange(filters));

    const entries = () =>
      getQueryClient()
        .getQueryCache()
        .findAll({ queryKey: ["admin", "crm", "records", "infinite"] });

    await waitFor(() => expect(entries()).toHaveLength(2));

    const raw = entries().at(-1)?.queryKey;

    expect(JSON.stringify(raw)).toBe(
      '["admin","crm","records","infinite",{"filters":[{"value":{"z":1,"a":2},"id":"extra","label":"raw"}],"sorting":[{"id":"lastTouchAt","desc":true}]}]',
    );

    const permuted = [{ id: "extra", label: "raw", value: { a: 2, z: 1 } }];

    vi.useFakeTimers();

    try {
      act(() => result.current.onFiltersChange(permuted));
      act(() => {
        vi.advanceTimersByTime(250);
      });
    } finally {
      vi.useRealTimers();
    }

    expect(entries()).toHaveLength(2);
    expect(entries().at(-1)?.queryKey).toBe(raw);
    await expectRows(() => result.current.rows, errors, ALL_IDS);
    expect(errors).toEqual([]);
  });

  it("returns to every record when a column filter is cleared", async () => {
    vi.stubGlobal("fetch", recordsFetch());
    const errors: Error[] = [];

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: wrapperCapturing(errors),
      // StrictMode must be the root: React replays effects only beneath it.
      reactStrictMode: true,
    });

    const rows = () => result.current.rows;

    await expectRows(rows, errors, ALL_IDS);
    act(() => result.current.onFiltersChange(ACTIVE));
    await expectRows(rows, errors, ["rec-1"]);
    act(() => result.current.onFiltersChange([]));
    await expectRows(rows, errors, ALL_IDS);
    expect(errors).toEqual([]);
  });

  it("goes back to a filter it already showed", async () => {
    vi.stubGlobal("fetch", recordsFetch());
    const errors: Error[] = [];

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: wrapperCapturing(errors),
      reactStrictMode: true,
    });

    const rows = () => result.current.rows;

    await expectRows(rows, errors, ALL_IDS);
    act(() => result.current.onFiltersChange(LAPSED));
    await expectRows(rows, errors, ["rec-2", "rec-4"]);
    act(() => result.current.onFiltersChange(ACTIVE));
    await expectRows(rows, errors, ["rec-1"]);
    act(() => result.current.onFiltersChange(LAPSED));
    await expectRows(rows, errors, ["rec-2", "rec-4"]);
    expect(errors).toEqual([]);
  });

  it("mounts again over cached records without inserting a row twice", async () => {
    vi.stubGlobal("fetch", recordsFetch());
    const errors: Error[] = [];

    const first = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: wrapperCapturing(errors),
      reactStrictMode: true,
    });

    await expectRows(() => first.result.current.rows, errors, ALL_IDS);
    first.unmount();
    await act(async () => {
      await getQueryClient().invalidateQueries();
    });

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: wrapperCapturing(errors),
      reactStrictMode: true,
    });

    await expectRows(() => result.current.rows, errors, ALL_IDS);
    expect(errors).toEqual([]);
  });

  it("keeps the first record past page nine and still reaches page ten", async () => {
    const pages = Array.from({ length: 10 }, (_, page) =>
      numberedIds(page * 50 + 1, page * 50 + 50).map((id) => ({ id })),
    );

    vi.stubGlobal("fetch", pagedRecordsFetch(pages));

    const errors: Error[] = [];

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: wrapperCapturing(errors),
    });

    const rows = () => result.current.rows;

    await expectRows(rows, errors, numberedIds(1, 50));

    for (const last of [100, 150, 200, 250, 300, 350, 400, 450, 500]) {
      expect(result.current.hasMore).toBe(true);
      act(() => result.current.loadMore());
      await expectRows(rows, errors, numberedIds(1, last));
    }

    expect(result.current.hasMore).toBe(false);
  });

  it("never shows a finished, empty list while a new sort loads or arrives", async () => {
    vi.stubGlobal("fetch", recordsFetch());

    const errors: Error[] = [];
    const renders: { isLoading: boolean; rows: number; sort?: string }[] = [];

    const { result } = renderHook(
      () => {
        const grid = useAdminCrmRecordsInfiniteGrid();

        renders.push({
          isLoading: grid.isLoading,
          rows: grid.rows.length,
          sort: grid.sorting[0]?.id,
        });

        return grid;
      },
      { wrapper: wrapperCapturing(errors) },
    );

    await expectRows(() => result.current.rows, errors, ALL_IDS);
    act(() =>
      result.current.onSortingChange([{ id: "displayName", desc: false }]),
    );
    await waitFor(() =>
      expect(
        getQueryClient().isFetching({ queryKey: ["admin", "crm", "records"] }),
      ).toBe(0),
    );
    await expectRows(() => result.current.rows, errors, ALL_IDS);

    expect(renders.some((render) => render.sort === "displayName")).toBe(true);
    expect(
      renders.filter((render) => !render.isLoading && render.rows === 0),
    ).toEqual([]);
  });

  it("shows a record once, as its first page has it, when it is on two pages", async () => {
    vi.stubGlobal(
      "fetch",
      pagedRecordsFetch([
        [{ id: "rec-1" }, { id: "rec-2", displayName: "First page" }],
        [{ id: "rec-2", displayName: "Second page" }, { id: "rec-3" }],
      ]),
    );

    const errors: Error[] = [];

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: wrapperCapturing(errors),
    });

    const rows = () => result.current.rows;

    await expectRows(rows, errors, ["rec-1", "rec-2"]);
    act(() => result.current.loadMore());
    await expectRows(rows, errors, ["rec-1", "rec-2", "rec-3"]);
    expect(rows()[1]?.displayName).toBe("First page");
    expect(errors).toEqual([]);
  });

  it("keeps the shown list's key until the new sort's rows arrive", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) =>
        Response.json({
          rows: input.includes("sort=name") ? [{ id: "by-name" }] : RECORDS,
          hasMore: false,
          nextCursor: null,
        }),
      ),
    );

    const errors: Error[] = [];
    const listsByKey = new Map<string, Set<string>>();

    const { result } = renderHook(
      () => {
        const grid = useAdminCrmRecordsInfiniteGrid();

        if (grid.rows.length > 0) {
          const lists = listsByKey.get(grid.listKey) ?? new Set();
          lists.add(rowIds(grid.rows).join(","));
          listsByKey.set(grid.listKey, lists);
        }

        return grid;
      },
      { wrapper: wrapperCapturing(errors) },
    );

    const rows = () => result.current.rows;

    await expectRows(rows, errors, ALL_IDS);

    const updatedAt = result.current.dataUpdatedAt;

    expect(updatedAt).toBeGreaterThan(0);
    act(() =>
      result.current.onSortingChange([{ id: "displayName", desc: false }]),
    );
    expect(rowIds(rows())).toEqual(ALL_IDS);
    await expectRows(rows, errors, ["by-name"]);
    expect([...listsByKey.values()].map((lists) => [...lists])).toEqual([
      [ALL_IDS.join(",")],
      ["by-name"],
    ]);
  });

  it("moves the answer time on a refresh with the same rows, not on a failed next page", async () => {
    const client = getQueryClient();
    const defaults = client.getDefaultOptions();

    client.setDefaultOptions({
      ...defaults,
      queries: { ...defaults.queries, retry: false },
    });
    onTestFinished(() => client.setDefaultOptions(defaults));

    let nextPage = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("after=")) {
          nextPage += 1;

          return Response.json({ error: "Busy" }, { status: 503 });
        }

        return Response.json({
          rows: RECORDS,
          hasMore: true,
          nextCursor: "next",
        });
      }),
    );

    const errors: Error[] = [];

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: wrapperCapturing(errors),
    });

    await expectRows(() => result.current.rows, errors, ALL_IDS);

    const first = result.current.dataUpdatedAt;

    act(() => result.current.loadMore());
    await waitFor(() =>
      expect(result.current.refreshError?.message).toBe("Busy"),
    );
    expect(nextPage).toBe(1);
    expect(result.current.dataUpdatedAt).toBe(first);

    await waitFor(() => expect(Date.now()).toBeGreaterThan(first));
    await act(() => result.current.onRefresh());
    await expectRows(() => result.current.rows, errors, ALL_IDS);
    expect(result.current.dataUpdatedAt).toBeGreaterThan(first);
  });

  it("exposes isUpdating while a new filter settles over the previous records (ISM-05)", async () => {
    const held = Promise.withResolvers<Response>();
    onTestFinished(() =>
      held.resolve(
        Response.json({ rows: [], hasMore: false, nextCursor: null }),
      ),
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = readFetchUrl(input);

        if (url.includes("status=lapsed")) {
          return (await held.promise).clone();
        }

        return Response.json({
          rows: RECORDS,
          hasMore: false,
          nextCursor: null,
        });
      }),
    );

    const errors: Error[] = [];

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: wrapperCapturing(errors),
    });

    await expectRows(() => result.current.rows, errors, ALL_IDS);
    expect(result.current.isUpdating).toBe(false);

    act(() => result.current.onFiltersChange(LAPSED));

    await waitFor(() => expect(result.current.isUpdating).toBe(true));
    expect(result.current.rows).toHaveLength(ALL_IDS.length);
  });

  it("ignores loadMore while placeholder rows are shown (ISM-05)", async () => {
    const held = Promise.withResolvers<Response>();
    onTestFinished(() =>
      held.resolve(
        Response.json({ rows: [], hasMore: false, nextCursor: null }),
      ),
    );

    const requests: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = readFetchUrl(input);

        requests.push(url);

        if (url.includes("status=lapsed")) {
          return (await held.promise).clone();
        }

        return Response.json({
          rows: RECORDS,
          hasMore: true,
          nextCursor: "next",
        });
      }),
    );

    const errors: Error[] = [];

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: wrapperCapturing(errors),
    });

    await expectRows(() => result.current.rows, errors, ALL_IDS);

    const beforeCount = requests.filter((url) => url.includes("after=")).length;

    act(() => result.current.onFiltersChange(LAPSED));
    await waitFor(() => expect(result.current.isUpdating).toBe(true));

    act(() => result.current.loadMore());
    expect(requests.filter((url) => url.includes("after="))).toHaveLength(
      beforeCount,
    );
  });

  it("lets a refresh finish when the end of the list is reached meanwhile", async () => {
    const refreshed = Promise.withResolvers<Response>();
    const requests: { path: string; signal?: AbortSignal | null }[] = [];
    let refreshing = false;

    const page = (displayName: string) =>
      Response.json({
        rows: [{ id: "rec-1", displayName }],
        hasMore: true,
        nextCursor: "next",
      });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init?: RequestInit) => {
        requests.push({ path, signal: init?.signal });

        if (path.includes("after=")) {
          return Response.json({
            rows: [{ id: "rec-2" }],
            hasMore: false,
            nextCursor: null,
          });
        }

        return refreshing ? await refreshed.promise : page("Before");
      }),
    );

    const errors: Error[] = [];

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: wrapperCapturing(errors),
    });

    const rows = () => result.current.rows;

    await expectRows(rows, errors, ["rec-1"]);
    refreshing = true;

    let refresh = Promise.resolve();

    act(() => {
      refresh = result.current.onRefresh();
    });
    await waitFor(() => expect(requests).toHaveLength(2));
    act(() => result.current.loadMore());
    expect(requests[1]?.signal?.aborted).toBe(false);
    await act(async () => {
      refreshed.resolve(page("After"));
      await refresh;
    });
    await waitFor(() => expect(rows()[0]?.displayName).toBe("After"));
    expect(requests).toHaveLength(2);

    act(() => result.current.loadMore());
    await expectRows(rows, errors, ["rec-1", "rec-2"]);
  });
});
