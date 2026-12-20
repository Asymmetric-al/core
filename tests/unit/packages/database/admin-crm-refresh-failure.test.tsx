// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildPopulatedBodies } from "../../../../docs/qa/admin-workspaces-hillclimb/fixtures/crm-contrib-fixtures";
import { useAdminCrmRecordsInfiniteGrid } from "../../../../packages/database/hooks/admin-crm-infinite";
import { useAdminCrmNotesGrid } from "../../../../packages/database/hooks/admin-crm-notes";
import { useAdminCrmRelationshipsGrid } from "../../../../packages/database/hooks/admin-crm-relationships";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

function Wrapper({ children }: { children: React.ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

const { endpoints } = buildPopulatedBodies();

function page(name: "records" | "notes" | "relationships") {
  const first = endpoints[`GET /api/admin/crm/${name}`];

  return {
    ...first,
    rows: first.rows.slice(0, 2),
    hasMore: false,
    nextCursor: null,
    totalCount: 2,
  };
}

let answer: (path: string) => Response | Promise<Response>;

beforeEach(() => {
  const client = getQueryClient();
  client.clear();
  const previous = client.getDefaultOptions();
  client.setDefaultOptions({
    ...previous,
    queries: { ...previous.queries, retryDelay: 0 },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => await answer(path)),
  );

  return () => client.setDefaultOptions(previous);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

const grids = [
  {
    name: "records",
    useGrid: () => {
      const grid = useAdminCrmRecordsInfiniteGrid();

      return {
        ...grid,
        shown: grid.rows,
        totals: null,
        report: null,
        filter: (search: string) =>
          grid.onFiltersChange(
            search ? [{ id: "displayName", value: search }] : [],
          ),
      };
    },
  },
  {
    name: "notes",
    useGrid: () => {
      const grid = useAdminCrmNotesGrid();

      return {
        ...grid,
        shown: grid.notes,
        totals: grid.totalCount,
        report: null,
        filter: grid.onSearchChange,
      };
    },
  },
  {
    name: "relationships",
    useGrid: () => {
      const grid = useAdminCrmRelationshipsGrid();

      return {
        ...grid,
        shown: grid.relationships,
        totals: grid.totalCount,
        filter: grid.onSearchChange,
      };
    },
  },
] as const;

describe.each(grids)(
  "the CRM $name grid after a failed refresh",
  ({ useGrid, name }) => {
    const first = page(name);

    beforeEach(() => {
      answer = () => Response.json(first);
    });

    async function loaded() {
      const view = renderHook(useGrid, { wrapper: Wrapper });

      await waitFor(() => expect(view.result.current.shown).toHaveLength(2));

      expect(view.result.current.hasIncompleteRows).toBe(false);

      return view;
    }

    it("keeps the rows and reports a server failure beside them", async () => {
      const { result } = await loaded();
      answer = () =>
        Response.json({ error: "Upstream timeout" }, { status: 503 });

      await act(async () => {
        await result.current.onRefresh();
      });

      await waitFor(() =>
        expect(result.current.refreshError?.message).toBe("Upstream timeout"),
      );
      expect(result.current.tableError).toBeNull();
      expect(result.current.shown).toHaveLength(2);
    });

    it("withdraws the rows when access has ended", async () => {
      const { result } = await loaded();
      answer = () => Response.json({ error: "Forbidden" }, { status: 403 });

      await act(async () => {
        await result.current.onRefresh();
      });

      await waitFor(() =>
        expect(result.current.tableError?.message).toBe("Forbidden"),
      );
      expect(result.current.refreshError).toBeNull();
      expect(result.current.shown).toHaveLength(0);
      expect(result.current.totals).toBeNull();
    });

    it("requires a successful read after a refusal, even if the next refresh fails temporarily", async () => {
      const { result } = await loaded();
      answer = () => Response.json({ error: "Forbidden" }, { status: 403 });
      await act(async () => {
        await result.current.onRefresh();
      });
      await waitFor(() =>
        expect(result.current.tableError?.message).toBe("Forbidden"),
      );
      expect(fetch).toHaveBeenCalledTimes(2);
      answer = () => Response.json({ error: "Unavailable" }, { status: 503 });
      await act(async () => {
        await result.current.onRefresh();
      });
      await waitFor(() =>
        expect(
          result.current.tableError?.message ??
            result.current.refreshError?.message,
        ).toBe("Unavailable"),
      );
      expect(result.current.shown).toEqual([]);
      expect(result.current.totals).toBeNull();
      expect(result.current.report).toBeNull();
      expect(result.current.refreshError).toBeNull();

      answer = () =>
        Response.json({
          ...first,
          rows: [{ ...first.rows[0], id: "current" }],
        });
      await act(async () => {
        await result.current.onRefresh();
      });
      await waitFor(() =>
        expect(result.current.shown.map((row) => row.id)).toEqual(["current"]),
      );
      expect(result.current.tableError).toBeNull();
    });

    it("does not let an automatic retry hide a 410 withdrawal", async () => {
      const { result } = await loaded();
      answer = () => {
        answer = () => Response.json({ error: "Unavailable" }, { status: 503 });

        return Response.json({ error: "Gone" }, { status: 410 });
      };

      await act(async () => {
        await result.current.onRefresh();
      });
      expect(fetch).toHaveBeenCalledTimes(2);
      await waitFor(() =>
        expect(result.current.tableError?.message).toBe("Gone"),
      );
      expect(result.current.shown).toEqual([]);
    });

    it("retries only the failed next page and appends its rows", async () => {
      answer = () =>
        Response.json({ ...first, hasMore: true, nextCursor: "page/2+" });
      const { result } = await loaded();
      answer = () => Response.json({ error: "Unavailable" }, { status: 503 });
      act(() => result.current.loadMore());
      await waitFor(() =>
        expect(result.current.refreshError?.message).toBe("Unavailable"),
      );
      expect(result.current.shown).toHaveLength(2);
      const cursors: (string | null)[] = [];
      answer = (path) => {
        cursors.push(
          new URL(path, "http://localhost").searchParams.get("after"),
        );

        return Response.json({
          ...first,
          rows: [{ ...first.rows[0], id: "next" }],
        });
      };

      act(() => result.current.onRetry());
      await waitFor(() =>
        expect(result.current.shown.map((row) => row.id)).toEqual([
          ...first.rows.map((row) => row.id),
          "next",
        ]),
      );
      expect(cursors).toEqual(["page/2+"]);
      expect(result.current.hasMore).toBe(false);
      expect(result.current.refreshError).toBeNull();
    });

    it("never stages refused rows as placeholders while loading a new filter", async () => {
      const { result } = await loaded();
      answer = () => Response.json({ error: "Forbidden" }, { status: 403 });
      await act(async () => {
        await result.current.onRefresh();
      });
      await waitFor(() =>
        expect(result.current.tableError?.message).toBe("Forbidden"),
      );

      const pending = Promise.withResolvers<Response>();
      answer = () => pending.promise;
      act(() => result.current.filter("new"));
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
      expect(result.current.shown).toEqual([]);
      expect(result.current.totals).toBeNull();
      expect(result.current.report).toBeNull();
      expect(result.current.isLoading).toBe(true);
      pending.resolve(
        Response.json({ ...first, rows: [{ ...first.rows[0], id: "new" }] }),
      );
      await waitFor(() =>
        expect(result.current.shown.map((row) => row.id)).toEqual(["new"]),
      );
    });

    it("withdraws the previous filter too when the new one is refused", async () => {
      const { result } = await loaded();
      answer = () => Response.json({ error: "Forbidden" }, { status: 403 });
      act(() => result.current.filter("blocked"));
      await waitFor(() =>
        expect(result.current.tableError?.message).toBe("Forbidden"),
      );
      expect(result.current.shown).toEqual([]);

      answer = () => Response.json({ error: "Unavailable" }, { status: 503 });
      act(() => result.current.filter(""));
      await waitFor(() =>
        expect(result.current.tableError?.message).not.toBe("Forbidden"),
      );
      expect(result.current.shown).toEqual([]);
      await waitFor(() =>
        expect(result.current.tableError?.message).toBe("Unavailable"),
      );
      expect(result.current.shown).toEqual([]);
    });

    it("blocks a failed refresh of an empty list, so it never reads as empty", async () => {
      answer = () => Response.json({ ...first, rows: [], totalCount: 0 });
      const { result } = renderHook(useGrid, { wrapper: Wrapper });

      await waitFor(() => expect(result.current.isLoading).toBe(false));
      answer = () =>
        Response.json({ error: "Upstream timeout" }, { status: 503 });

      await act(async () => {
        await result.current.onRefresh();
      });

      await waitFor(() =>
        expect(result.current.tableError?.message).toBe("Upstream timeout"),
      );
      expect(result.current.refreshError).toBeNull();
    });

    it("blocks a failed first load, with nothing to keep", async () => {
      answer = () =>
        Response.json({ error: "Upstream timeout" }, { status: 503 });
      const { result } = renderHook(useGrid, { wrapper: Wrapper });

      await waitFor(() =>
        expect(result.current.tableError?.message).toBe("Upstream timeout"),
      );
      expect(result.current.refreshError).toBeNull();
      expect(result.current.shown).toHaveLength(0);
    });
  },
);
