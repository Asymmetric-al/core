// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi, onTestFinished } from "vitest";

import {
  useCrmParties,
  useSetCrmPartyKind,
} from "../../../../packages/database/hooks/admin-crm-parties";
import type { PartyListQuery } from "../../../../packages/database/hooks/admin-crm-parties";
import { readPartyKindAnswer } from "../../../../packages/database/types/crm-party-kind";
import { useGridStaging } from "../../../../packages/database/hooks/use-grid-staging";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

import { partyQuery, partyRow } from "./party-list-fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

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

function page(id: string, nextCursor: string | null = null) {
  return Response.json({
    rows: [{ ...partyRow, id }],
    limit: 50,
    nextCursor,
    hasMore: nextCursor !== null,
  });
}

describe("CRM parties", () => {
  it("cancels superseded reads and ignores a late answer, even when fetch ignores cancellation", async () => {
    const early = Promise.withResolvers<Response>();

    const request = vi.fn((url: string, options: RequestInit) =>
      url.includes("q=first") && options.signal
        ? early.promise
        : Promise.resolve(page("second")),
    );

    vi.stubGlobal("fetch", request);

    const { result, rerender } = renderHook(
      (search: string) => useCrmParties({ ...partyQuery, search }),
      { wrapper: QueryProvider, initialProps: "first" },
    );

    await waitFor(() => expect(request).toHaveBeenCalledOnce());
    rerender("second");
    await waitFor(() => expect(result.current.rows[0]?.id).toBe("second"));
    expect(request.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    await act(async () => {
      early.resolve(page("first"));
      await early.promise;
    });
    expect(result.current.rows.map((row) => row.id)).toEqual(["second"]);
  });

  it("sends the fixed route, cursor and literal search outside the untrusted filter", async () => {
    const request = vi.fn(async (url: string) =>
      page(
        new URL(url, "http://localhost").searchParams.get("scope") ?? "missing",
      ),
    );

    vi.stubGlobal("fetch", request);
    const search = String.raw`Smith, Jr. (Bob) 100% \_'; --`;

    const { result } = renderHook(
      () =>
        useCrmParties({
          ...partyQuery,
          search,
          after: "abc",
          scope: "churches",
          filters: { or: [{ field: "kind", op: "in", value: ["person"] }] },
        }),
      { wrapper: QueryProvider },
    );

    await waitFor(() => expect(result.current.rows[0]?.id).toBe("churches"));

    const params = new URL(request.mock.calls[0]?.[0] ?? "", "http://localhost")
      .searchParams;

    expect(params.get("q")).toBe(search);
    expect(params.get("after")).toBe("abc");
    expect(params.get("filter")).toBe(
      '{"or":[{"field":"kind","op":"in","value":["person"]}]}',
    );
  });

  it("changes the list key for a new search, order, filter, scope or window", async () => {
    vi.stubGlobal("fetch", async () => page("done"));

    const initialProps: PartyListQuery = partyQuery;

    const { result, rerender } = renderHook(useCrmParties, {
      wrapper: QueryProvider,
      initialProps,
    });

    const first = result.current.listKey;

    const queries: PartyListQuery[] = [
      { ...partyQuery, search: "new" },
      { ...partyQuery, scope: "churches" },
      { ...partyQuery, after: "page" },
      { ...partyQuery, sort: { field: "isWorker", dir: "desc" } },
      {
        ...partyQuery,
        filters: { and: [{ field: "worker", op: "is", value: true }] },
      },
    ];

    for (const query of queries) {
      rerender(query);
      expect(result.current.listKey).not.toBe(first);
    }

    await waitFor(() => expect(result.current.rows).toHaveLength(1));
  });

  it("shows a party only once when the next page repeats it", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url.includes("after=")
        ? Response.json({
            rows: [partyRow, { ...partyRow, id: "other" }],
            hasMore: false,
            nextCursor: null,
            limit: 50,
          })
        : page(partyRow.id, "second"),
    );

    const { result } = renderHook(() => useCrmParties(partyQuery), {
      wrapper: QueryProvider,
    });

    await waitFor(() => expect(result.current.hasMore).toBe(true));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    expect(result.current.rows.map((row) => row.id)).toEqual([
      partyRow.id,
      "other",
    ]);
    expect(result.current.cursorFor(0)).toBeNull();
    expect(result.current.cursorFor(1)).toBe("second");
  });

  it.each(['{"rows":[', '{"rows":"wrong"}'])(
    "keeps parser details out of the retry message for %s",
    async (body) => {
      const client = getQueryClient();
      const original = client.getDefaultOptions();
      client.setDefaultOptions({
        ...original,
        queries: { ...original.queries, retry: false },
      });
      onTestFinished(() => client.setDefaultOptions(original));
      vi.stubGlobal("fetch", async () => new Response(body));

      const { result } = renderHook(() => useCrmParties(partyQuery), {
        wrapper: QueryProvider,
      });

      await waitFor(() => expect(result.current.tableError).toBeTruthy());
      expect(result.current.tableError?.message).toBe(
        "We couldn’t read the records. Try again.",
      );
      expect(result.current.tableError?.cause).toBeInstanceOf(Error);
    },
  );

  it("stops before page 21 without evicting the first page and exposes the next window", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      const n = Number(
        new URL(url, "http://localhost").searchParams.get("after"),
      );

      return page(String(n), String(n + 1));
    });

    const { result } = renderHook(() => useCrmParties(partyQuery), {
      wrapper: QueryProvider,
    });

    await waitFor(() => expect(result.current.rows[0]?.id).toBe("0"));

    for (let n = 1; n <= 19; n += 1) {
      act(() => result.current.loadMore());
      await waitFor(() =>
        expect(result.current.rows.at(-1)?.id).toBe(String(n)),
      );
    }

    expect(result.current.hasMore).toBe(false);
    expect(result.current.nextWindow).toBe("20");
    act(() => result.current.loadMore());
    expect(result.current.isFetchingMore).toBe(false);
    expect(result.current.rows).toHaveLength(20);
    expect(result.current.rows[0]?.id).toBe("0");
    expect(result.current.cursorFor(10)).toBe("10");
    expect(result.current.pageStarts).toEqual([
      null,
      ...Array.from({ length: 19 }, (_, i) => String(i + 1)),
    ]);
  });

  it.each([
    ["cut JSON", 200, "application/json", '{"rows":['],
    ["HTML", 200, "text/html", "<!doctype html><h1>Bad gateway</h1>"],
    ["409", 409, "application/json", '{"error":"Conflict"}'],
  ])(
    "reloads the window from its first page on Retry after %s on page 2",
    async (_label, status, contentType, body) => {
      const client = getQueryClient();
      const original = client.getDefaultOptions();
      client.setDefaultOptions({
        ...original,
        queries: { ...original.queries, retryDelay: 0 },
      });
      onTestFinished(() => client.setDefaultOptions(original));

      let failNext = true;
      const seen: (string | null)[] = [];

      vi.stubGlobal("fetch", async (url: string) => {
        const after = new URL(url, "http://localhost").searchParams.get(
          "after",
        );

        seen.push(after);

        if (after === "page-2" && failNext) {
          return new Response(body, {
            status,
            headers: { "content-type": contentType },
          });
        }

        return after === "page-2" ? page("two", null) : page("one", "page-2");
      });

      const { result } = renderHook(() => useCrmParties(partyQuery), {
        wrapper: QueryProvider,
      });

      await waitFor(() => expect(result.current.rows[0]?.id).toBe("one"));
      act(() => result.current.loadMore());
      await waitFor(() => expect(result.current.tableError).toBeTruthy());
      expect(result.current.rows).toEqual([]);
      expect(result.current.refreshError).toBeNull();

      failNext = false;
      const beforeRetry = seen.length;
      act(() => result.current.onRetry());
      await waitFor(() => expect(result.current.rows[0]?.id).toBe("one"));
      expect(result.current.tableError).toBeNull();
      expect(seen.slice(beforeRetry)).toEqual([null]);
    },
  );

  it.each([
    [
      "wrong shape",
      200,
      '{"rows":[{"id":1}],"limit":50,"hasMore":true,"nextCursor":null}',
    ],
    ["500", 500, '{"error":"Failed to load CRM records."}'],
  ])(
    "keeps loaded rows and retries only page 2 after %s on page 2",
    async (_label, status, body) => {
      const client = getQueryClient();
      const original = client.getDefaultOptions();
      client.setDefaultOptions({
        ...original,
        queries: { ...original.queries, retryDelay: 0 },
      });
      onTestFinished(() => client.setDefaultOptions(original));

      let failNext = true;
      const seen: (string | null)[] = [];

      vi.stubGlobal("fetch", async (url: string) => {
        const after = new URL(url, "http://localhost").searchParams.get(
          "after",
        );

        seen.push(after);

        if (after === "page-2" && failNext) {
          return new Response(body, {
            status,
            headers: { "content-type": "application/json" },
          });
        }

        return after === "page-2" ? page("two", null) : page("one", "page-2");
      });

      const { result } = renderHook(() => useCrmParties(partyQuery), {
        wrapper: QueryProvider,
      });

      await waitFor(() => expect(result.current.rows[0]?.id).toBe("one"));
      act(() => result.current.loadMore());
      await waitFor(() => expect(result.current.refreshError).toBeTruthy());
      expect(result.current.tableError).toBeNull();
      expect(result.current.rows.map((row) => row.id)).toEqual(["one"]);

      failNext = false;
      const beforeRetry = seen.length;
      act(() => result.current.onRetry());
      await waitFor(() =>
        expect(result.current.rows.map((row) => row.id)).toEqual([
          "one",
          "two",
        ]),
      );
      expect(result.current.refreshError).toBeNull();
      expect(seen.slice(beforeRetry)).toEqual(["page-2"]);
    },
  );

  it("retries only the failed earlier page without loading the next page", async () => {
    const client = getQueryClient();
    const original = client.getDefaultOptions();
    client.setDefaultOptions({
      ...original,
      queries: { ...original.queries, retryDelay: 0 },
    });
    onTestFinished(() => client.setDefaultOptions(original));

    let failEarlier = true;
    const seen: (string | null)[] = [];

    vi.stubGlobal("fetch", async (url: string) => {
      const after = new URL(url, "http://localhost").searchParams.get("after");
      seen.push(after);

      if (after === "page-1") {
        return failEarlier
          ? Response.json({ error: "Unavailable" }, { status: 500 })
          : page("one", "page-2");
      }

      if (after === "page-2") {
        return page("two", "page-3");
      }

      return page("three", null);
    });

    const { result } = renderHook(
      () => useCrmParties({ ...partyQuery, after: "page-2" }, ["page-1"]),
      { wrapper: QueryProvider },
    );

    await waitFor(() => expect(result.current.rows[0]?.id).toBe("two"));
    expect(result.current.hasMore).toBe(true);
    expect(result.current.hasEarlier).toBe(true);

    act(() => result.current.loadEarlier());
    await waitFor(() => expect(result.current.refreshError).toBeTruthy());
    expect(result.current.tableError).toBeNull();
    expect(result.current.rows.map((row) => row.id)).toEqual(["two"]);

    failEarlier = false;
    const beforeRetry = seen.length;
    act(() => result.current.onRetry());
    await waitFor(() =>
      expect(result.current.rows.map((row) => row.id)).toEqual(["one", "two"]),
    );
    expect(result.current.refreshError).toBeNull();
    expect(seen.slice(beforeRetry)).toEqual(["page-1"]);
  });

  it("reloads the window from the earlier page when a new row shifts its seam", async () => {
    const names = Array.from(
      { length: 100 },
      (_, index) => `Row ${String(index + 1).padStart(3, "0")}`,
    );

    vi.stubGlobal("fetch", async (url: string) => {
      const after = new URL(url, "http://localhost").searchParams.get("after");
      const start = after ? names.indexOf(after) + 1 : 0;
      const slice = names.slice(start, start + 50);
      const hasMore = start + 50 < names.length;

      return Response.json({
        rows: slice.map((name) => ({
          ...partyRow,
          id: name,
          displayName: name,
        })),
        limit: 50,
        hasMore,
        nextCursor: hasMore ? (slice.at(-1) ?? null) : null,
      });
    });

    const { result } = renderHook(
      () => useCrmParties({ ...partyQuery, after: "Row 050" }, [null]),
      { wrapper: QueryProvider },
    );

    await waitFor(() => expect(result.current.rows).toHaveLength(50));
    expect(result.current.rows[0]?.id).toBe("Row 051");

    names.splice(10, 0, "Row 010 new");

    act(() => result.current.loadEarlier());
    await waitFor(() =>
      expect(result.current.rows.map((row) => row.id)).toEqual(
        names.slice(0, 100),
      ),
    );
    expect(result.current.hasMore).toBe(true);

    act(() => result.current.loadMore());
    await waitFor(() =>
      expect(result.current.rows.map((row) => row.id)).toEqual(names),
    );
    expect(new Set(result.current.rows.map((row) => row.id)).size).toBe(101);
  });

  it("refills an emptied page of unknown records when more are available", async () => {
    const id = crypto.randomUUID();

    const query = {
      ...partyQuery,
      filters: { and: [{ field: "kind", op: "in", value: [null] }] },
    } satisfies PartyListQuery;

    const request = vi
      .fn()
      .mockResolvedValueOnce(page(id, "more"))
      .mockResolvedValueOnce(
        Response.json({
          outcome: "done",
          records: [{ partyId: id, outcome: "changed" }],
        }),
      )
      .mockResolvedValueOnce(page("next"));

    vi.stubGlobal("fetch", request);

    const { result } = renderHook(
      () => ({ list: useCrmParties(query), save: useSetCrmPartyKind() }),
      { wrapper: QueryProvider },
    );

    await waitFor(() => expect(result.current.list.rows[0]?.id).toBe(id));
    await act(async () => {
      await result.current.save.mutateAsync({
        query,
        input: { kind: "person", partyIds: [id] },
      });
    });
    await waitFor(() => expect(result.current.list.rows[0]?.id).toBe("next"));
  });

  it("removes marked rows from the shown window, marks other cached windows stale and refetches another open list", async () => {
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();

    const filtered: PartyListQuery = {
      ...partyQuery,
      filters: { and: [{ field: "kind", op: "in", value: [null] }] },
    };

    const nextWindowQuery: PartyListQuery = { ...filtered, after: "win-2" };
    const unfiltered: PartyListQuery = { ...partyQuery, filters: { and: [] } };
    let unfilteredReads = 0;

    const request = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return Response.json({
          outcome: "done",
          records: [
            { partyId: first, outcome: "changed" },
            { partyId: second, outcome: "refused", code: "kind_is_set" },
          ],
        });
      }

      const params = new URL(url, "http://localhost").searchParams;

      if (params.get("filter") === '{"and":[]}') {
        unfilteredReads += 1;

        return Response.json({
          rows: [
            {
              ...partyRow,
              id: first,
              kind: unfilteredReads > 1 ? "person" : null,
            },
          ],
          limit: 50,
          nextCursor: null,
          hasMore: false,
        });
      }

      return Response.json({
        rows: [
          { ...partyRow, id: first, kind: null },
          { ...partyRow, id: second, kind: null },
        ],
        limit: 50,
        nextCursor: null,
        hasMore: false,
      });
    });

    vi.stubGlobal("fetch", request);
    const client = getQueryClient();
    client.setQueryData(
      ["admin", "crm", "records", "listing", nextWindowQuery],
      {
        pages: [
          {
            rows: [{ ...partyRow, id: "later", kind: null }],
            limit: 50,
            nextCursor: null,
            hasMore: false,
          },
        ],
        pageParams: [{ after: "win-2", earlier: [] }],
      },
    );

    const { result } = renderHook(
      () => ({
        filtered: useCrmParties(filtered),
        openOther: useCrmParties(unfiltered),
        save: useSetCrmPartyKind(),
      }),
      { wrapper: QueryProvider },
    );

    await waitFor(() => expect(result.current.filtered.rows).toHaveLength(2));
    await waitFor(() =>
      expect(result.current.openOther.rows[0]?.kind).toBeNull(),
    );

    await act(async () => {
      await result.current.save.mutateAsync({
        query: filtered,
        input: { kind: "person", partyIds: [first, second] },
      });
    });

    await waitFor(() =>
      expect(result.current.filtered.rows.map((row) => row.id)).toEqual([
        second,
      ]),
    );
    expect(
      client.getQueryState([
        "admin",
        "crm",
        "records",
        "listing",
        nextWindowQuery,
      ])?.isInvalidated,
    ).toBe(true);
    await waitFor(() =>
      expect(result.current.openOther.rows[0]?.kind).toBe("person"),
    );
  });

  it("keeps the next window handle on a twenty-page window after marking rows", async () => {
    const first = crypto.randomUUID();

    const query: PartyListQuery = {
      ...partyQuery,
      filters: { and: [{ field: "kind", op: "in", value: [null] }] },
    };

    const pages = Array.from({ length: 20 }, (_, index) => ({
      rows: [
        {
          ...partyRow,
          id: index === 0 ? first : `party-${index}`,
          kind: null,
        },
      ],
      limit: 50,
      hasMore: true,
      nextCursor: String(index + 1),
    }));

    getQueryClient().setQueryData(
      ["admin", "crm", "records", "listing", query],
      {
        pages,
        pageParams: pages.map((_, index) => ({
          after: index === 0 ? null : String(index),
          earlier: [],
        })),
      },
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          return Response.json({
            outcome: "done",
            records: [{ partyId: first, outcome: "changed" }],
          });
        }

        throw new Error("Unexpected refetch");
      }),
    );

    const { result } = renderHook(
      () => ({ list: useCrmParties(query), save: useSetCrmPartyKind() }),
      { wrapper: QueryProvider },
    );

    await waitFor(() => expect(result.current.list.nextWindow).toBe("20"));

    await act(async () => {
      await result.current.save.mutateAsync({
        query,
        input: { kind: "person", partyIds: [first] },
      });
    });

    await waitFor(() => expect(result.current.list.rows).toHaveLength(19));
    expect(result.current.list.rows[0]?.id).toBe("party-1");
    expect(result.current.list.nextWindow).toBe("20");
    expect(result.current.list.hasMore).toBe(false);
  });

  it("cancels an in-flight refresh of the shown window so marked rows do not return", async () => {
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();

    const query: PartyListQuery = {
      ...partyQuery,
      filters: { and: [{ field: "kind", op: "in", value: [null] }] },
    };

    const held = Promise.withResolvers<Response>();
    let refreshSignal: AbortSignal | undefined;
    let reads = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          return Response.json({
            outcome: "done",
            records: [{ partyId: first, outcome: "changed" }],
          });
        }

        reads += 1;

        if (reads === 2) {
          refreshSignal = init?.signal ?? undefined;

          return await held.promise;
        }

        return Response.json({
          rows: [
            { ...partyRow, id: first, kind: null },
            { ...partyRow, id: second, kind: null },
          ],
          limit: 50,
          hasMore: false,
          nextCursor: null,
        });
      }),
    );

    const { result } = renderHook(
      () => ({ list: useCrmParties(query), save: useSetCrmPartyKind() }),
      { wrapper: QueryProvider },
    );

    await waitFor(() => expect(result.current.list.rows).toHaveLength(2));
    const refreshing = result.current.list.onRefresh();
    await waitFor(() => expect(reads).toBe(2));

    await act(async () => {
      await result.current.save.mutateAsync({
        query,
        input: { kind: "person", partyIds: [first] },
      });
    });

    expect(refreshSignal?.aborted).toBe(true);

    const shownIds = () => result.current.list.rows.map((row) => row.id);

    await waitFor(() => expect(shownIds()).toEqual([second]));

    await act(async () => {
      held.resolve(
        Response.json({
          rows: [
            { ...partyRow, id: first, kind: null },
            { ...partyRow, id: second, kind: null },
          ],
          limit: 50,
          hasMore: false,
          nextCursor: null,
        }),
      );
      await refreshing;
    });

    await waitFor(() => expect(result.current.list.isUpdating).toBe(false));
    expect(shownIds()).toEqual([second]);
  });

  it("fails immediately while offline instead of queueing the write until online again", async () => {
    const id = crypto.randomUUID();

    const query: PartyListQuery = {
      ...partyQuery,
      filters: { and: [{ field: "kind", op: "in", value: [null] }] },
    };

    const request = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });

    vi.stubGlobal("fetch", request);

    const { result } = renderHook(() => useSetCrmPartyKind(), {
      wrapper: QueryProvider,
    });

    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    window.dispatchEvent(new Event("offline"));

    let settled: "rejected" | "timed_out" = "timed_out";

    try {
      await act(async () => {
        const attempt = (async () => {
          try {
            await result.current.mutateAsync({
              query,
              input: { kind: "org", orgType: "church", partyIds: [id] },
            });

            return "resolved" as const;
          } catch {
            return "rejected" as const;
          }
        })();

        const outcome = await Promise.race([
          attempt,
          new Promise<"timed_out">((resolve) => {
            setTimeout(() => resolve("timed_out"), 200);
          }),
        ]);

        settled = outcome === "rejected" ? "rejected" : "timed_out";
      });

      expect(settled).toBe("rejected");
      expect(result.current.isPaused).toBe(false);
      expect(request).toHaveBeenCalledOnce();

      vi.restoreAllMocks();
      window.dispatchEvent(new Event("online"));
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 50);
      });
      expect(request).toHaveBeenCalledOnce();
    } finally {
      vi.restoreAllMocks();
      window.dispatchEvent(new Event("online"));
    }
  });

  it("reads the active list again after a non-refusal write error, but not after a refusal", async () => {
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();

    const query: PartyListQuery = {
      ...partyQuery,
      filters: { and: [{ field: "kind", op: "in", value: [null] }] },
    };

    let reads = 0;
    let status = 503;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          return new Response(null, { status });
        }

        reads += 1;

        return Response.json({
          rows:
            reads === 1
              ? [
                  { ...partyRow, id: first, kind: null },
                  { ...partyRow, id: second, kind: null },
                ]
              : [{ ...partyRow, id: second, kind: null }],
          limit: 50,
          hasMore: false,
          nextCursor: null,
        });
      }),
    );

    const { result } = renderHook(
      () => ({ list: useCrmParties(query), save: useSetCrmPartyKind() }),
      { wrapper: QueryProvider },
    );

    await waitFor(() => expect(result.current.list.rows).toHaveLength(2));

    await act(async () => {
      await result.current.save
        .mutateAsync({
          query,
          input: { kind: "person", partyIds: [first, second] },
        })
        .catch(() => undefined);
    });

    await waitFor(() =>
      expect(result.current.list.rows.map((row) => row.id)).toEqual([second]),
    );
    expect(reads).toBe(2);

    status = 403;

    await act(async () => {
      await result.current.save
        .mutateAsync({
          query,
          input: { kind: "person", partyIds: [second] },
        })
        .catch(() => undefined);
    });

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(reads).toBe(2);
  });

  it("settles as soon as the kind answer arrives without waiting for neighbor refreshes, window refills or error reloads", async () => {
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    const third = crypto.randomUUID();

    const filtered: PartyListQuery = {
      ...partyQuery,
      filters: { and: [{ field: "kind", op: "in", value: [null] }] },
    };

    const unfiltered: PartyListQuery = { ...partyQuery, filters: { and: [] } };
    let neighborHold: PromiseWithResolvers<Response> | null = null;
    let refillHold: PromiseWithResolvers<Response> | null = null;
    let errorReloadHold: PromiseWithResolvers<Response> | null = null;
    let postMode: "neighbor" | "refill" | "error" = "neighbor";
    let filteredReads = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          if (postMode === "error") {
            return new Response(null, { status: 503 });
          }

          return Response.json({
            outcome: "done",
            records: [
              {
                partyId: postMode === "neighbor" ? first : second,
                outcome: "changed",
              },
            ],
          });
        }

        const params = new URL(url, "http://localhost").searchParams;

        if (params.get("filter") === '{"and":[]}') {
          if (neighborHold) {
            return await neighborHold.promise;
          }

          return Response.json({
            rows: [{ ...partyRow, id: first, kind: null }],
            limit: 50,
            hasMore: false,
            nextCursor: null,
          });
        }

        filteredReads += 1;

        if (filteredReads === 1) {
          return Response.json({
            rows: [
              { ...partyRow, id: first, kind: null },
              { ...partyRow, id: second, kind: null },
            ],
            limit: 50,
            hasMore: true,
            nextCursor: "next-page",
          });
        }

        if (errorReloadHold) {
          return await errorReloadHold.promise;
        }

        if (refillHold) {
          return await refillHold.promise;
        }

        return Response.json({
          rows: [{ ...partyRow, id: third, kind: null }],
          limit: 50,
          hasMore: false,
          nextCursor: null,
        });
      }),
    );

    const { result } = renderHook(
      () => ({
        filtered: useCrmParties(filtered),
        openOther: useCrmParties(unfiltered),
        save: useSetCrmPartyKind(),
      }),
      { wrapper: QueryProvider },
    );

    await waitFor(() => expect(result.current.filtered.rows).toHaveLength(2));
    await waitFor(() => expect(result.current.openOther.rows).toHaveLength(1));

    const settleFast = async (task: Promise<unknown>) =>
      await Promise.race([
        (async () => {
          try {
            await task;

            return "resolved" as const;
          } catch {
            return "rejected" as const;
          }
        })(),
        new Promise<"timed_out">((resolve) => {
          setTimeout(() => resolve("timed_out"), 120);
        }),
      ]);

    neighborHold = Promise.withResolvers<Response>();
    let neighborOutcome: "resolved" | "rejected" | "timed_out" = "timed_out";

    await act(async () => {
      neighborOutcome = await settleFast(
        result.current.save.mutateAsync({
          query: filtered,
          input: { kind: "person", partyIds: [first] },
        }),
      );
    });

    expect(neighborOutcome).toBe("resolved");
    expect(
      getQueryClient()
        .getQueryData<{ pages: { rows: { id: string }[] }[] }>([
          "admin",
          "crm",
          "records",
          "listing",
          filtered,
        ])
        ?.pages.flatMap((entry) => entry.rows.map((row) => row.id)),
    ).toEqual([second]);
    await waitFor(() =>
      expect(result.current.filtered.rows.map((row) => row.id)).toEqual([
        second,
      ]),
    );
    neighborHold.resolve(
      Response.json({
        rows: [{ ...partyRow, id: first, kind: "person" }],
        limit: 50,
        hasMore: false,
        nextCursor: null,
      }),
    );
    neighborHold = null;

    postMode = "refill";
    refillHold = Promise.withResolvers<Response>();
    let refillOutcome: "resolved" | "rejected" | "timed_out" = "timed_out";

    await act(async () => {
      refillOutcome = await settleFast(
        result.current.save.mutateAsync({
          query: filtered,
          input: { kind: "person", partyIds: [second] },
        }),
      );
    });

    expect(refillOutcome).toBe("resolved");
    await waitFor(() => expect(result.current.filtered.rows).toEqual([]));
    refillHold.resolve(
      Response.json({
        rows: [{ ...partyRow, id: third, kind: null }],
        limit: 50,
        hasMore: false,
        nextCursor: null,
      }),
    );
    refillHold = null;
    await waitFor(() =>
      expect(result.current.filtered.rows.map((row) => row.id)).toEqual([
        third,
      ]),
    );

    postMode = "error";
    errorReloadHold = Promise.withResolvers<Response>();
    let errorOutcome: "resolved" | "rejected" | "timed_out" = "timed_out";

    await act(async () => {
      errorOutcome = await settleFast(
        result.current.save.mutateAsync({
          query: filtered,
          input: { kind: "person", partyIds: [third] },
        }),
      );
    });

    expect(errorOutcome).toBe("rejected");
    errorReloadHold.resolve(
      Response.json({
        rows: [],
        limit: 50,
        hasMore: false,
        nextCursor: null,
      }),
    );
  });

  it("restarts a later window that had no data when the kind answer cancelled its load", async () => {
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();

    const laterQuery: PartyListQuery = {
      ...partyQuery,
      after: "win-2",
      filters: { and: [{ field: "kind", op: "in", value: [null] }] },
    };

    const firstLoad = Promise.withResolvers<Response>();
    let firstSignal: AbortSignal | undefined;
    let reads = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          return Response.json({
            outcome: "done",
            records: [{ partyId: first, outcome: "changed" }],
          });
        }

        reads += 1;

        if (reads === 1) {
          firstSignal = init?.signal ?? undefined;

          return await firstLoad.promise;
        }

        return Response.json({
          rows: [{ ...partyRow, id: second, kind: null }],
          limit: 50,
          hasMore: false,
          nextCursor: null,
        });
      }),
    );

    const { result } = renderHook(
      () => ({ list: useCrmParties(laterQuery), save: useSetCrmPartyKind() }),
      { wrapper: QueryProvider },
    );

    await waitFor(() => expect(reads).toBe(1));
    expect(result.current.list.isLoading).toBe(true);
    expect(result.current.list.rows).toEqual([]);

    await act(async () => {
      await result.current.save.mutateAsync({
        query: laterQuery,
        input: { kind: "person", partyIds: [first] },
      });
    });

    expect(firstSignal?.aborted).toBe(true);
    await waitFor(() => expect(reads).toBe(2));
    await waitFor(() =>
      expect(result.current.list.rows.map((row) => row.id)).toEqual([second]),
    );
    expect(result.current.list.isLoading).toBe(false);
  });

  it("removes marked rows from the shown later window rather than the first window", async () => {
    const shared = crypto.randomUUID();
    const kept = crypto.randomUUID();

    const firstWindow: PartyListQuery = {
      ...partyQuery,
      after: null,
      filters: { and: [{ field: "kind", op: "in", value: [null] }] },
    };

    const shownWindow: PartyListQuery = { ...firstWindow, after: "win-2" };
    let shownReads = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          return Response.json({
            outcome: "done",
            records: [{ partyId: shared, outcome: "changed" }],
          });
        }

        const after = new URL(url, "http://localhost").searchParams.get(
          "after",
        );

        if (after === "win-2") {
          shownReads += 1;

          return Response.json({
            rows: [
              { ...partyRow, id: shared, kind: null },
              { ...partyRow, id: kept, kind: null },
            ],
            limit: 50,
            hasMore: false,
            nextCursor: null,
          });
        }

        throw new Error(`Unexpected list read for after=${String(after)}`);
      }),
    );

    const client = getQueryClient();
    client.setQueryData(["admin", "crm", "records", "listing", firstWindow], {
      pages: [
        {
          rows: [{ ...partyRow, id: shared, kind: null }],
          limit: 50,
          hasMore: false,
          nextCursor: null,
        },
      ],
      pageParams: [{ after: null, earlier: [] }],
    });

    const { result } = renderHook(
      () => ({ list: useCrmParties(shownWindow), save: useSetCrmPartyKind() }),
      { wrapper: QueryProvider },
    );

    await waitFor(() => expect(result.current.list.rows).toHaveLength(2));

    await act(async () => {
      await result.current.save.mutateAsync({
        query: shownWindow,
        input: { kind: "person", partyIds: [shared] },
      });
    });

    await waitFor(() =>
      expect(result.current.list.rows.map((row) => row.id)).toEqual([kept]),
    );
    expect(shownReads).toBe(1);

    const cachedFirst = client.getQueryData<{
      pages: { rows: { id: string }[] }[];
    }>(["admin", "crm", "records", "listing", firstWindow]);

    expect(cachedFirst?.pages[0]?.rows.map((row) => row.id)).toEqual([shared]);
    expect(
      client.getQueryState(["admin", "crm", "records", "listing", firstWindow])
        ?.isInvalidated,
    ).toBe(true);
  });
});

describe("readPartyKindAnswer", () => {
  const first = "57000000-0000-4000-8000-000000000001";
  const second = "57000000-0000-4000-8000-000000000002";
  const third = "57000000-0000-4000-8000-000000000003";

  it("accepts a matching ordered response", () => {
    const payload = {
      outcome: "done",
      records: [
        { partyId: first, outcome: "changed" },
        { partyId: second, outcome: "refused", code: "kind_is_set" },
      ],
    };

    expect(readPartyKindAnswer(payload, [first, second])).toEqual(payload);
  });

  it.each([
    [
      "too short",
      { outcome: "done", records: [{ partyId: first, outcome: "changed" }] },
    ],
    [
      "too long",
      {
        outcome: "done",
        records: [
          { partyId: first, outcome: "changed" },
          { partyId: second, outcome: "changed" },
          { partyId: third, outcome: "changed" },
        ],
      },
    ],
    [
      "reordered",
      {
        outcome: "done",
        records: [
          { partyId: second, outcome: "changed" },
          { partyId: first, outcome: "changed" },
        ],
      },
    ],
    [
      "wrong party id",
      {
        outcome: "done",
        records: [
          { partyId: first, outcome: "changed" },
          { partyId: third, outcome: "changed" },
        ],
      },
    ],
    [
      "wrong outcome shape",
      {
        outcome: "done",
        records: [
          { partyId: first, outcome: "refused" },
          { partyId: second, outcome: "changed" },
        ],
      },
    ],
    ["non-done envelope", { outcome: "error", records: [] }],
  ])("refuses an answer that is %s", (_label, payload) => {
    expect(() => readPartyKindAnswer(payload, [first, second])).toThrow(
      "Could not confirm the result for each record.",
    );
  });
});
