// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi, onTestFinished } from "vitest";

import {
  useCrmParties,
  useSetCrmPartyKind,
} from "../../../../packages/database/hooks/admin-crm-parties";
import type { PartyListQuery } from "../../../../packages/database/hooks/admin-crm-parties";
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
});
