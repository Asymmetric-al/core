// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAdminCrmRecordsInfiniteGrid } from "../../../../packages/database/hooks/admin-crm-infinite";
import { useAdminCrmNotesGrid } from "../../../../packages/database/hooks/admin-crm-notes";
import { useAdminCrmRelationshipsGrid } from "../../../../packages/database/hooks/admin-crm-relationships";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

function Wrapper({ children }: { children: React.ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

const PAGE = {
  configured: true,
  missing: [],
  mode: "local",
  rows: [{ id: "row-1" }, { id: "row-2" }],
  hasMore: false,
  nextCursor: null,
  totalCount: 2,
  report: { totalRows: 2 },
};

let answer: () => Response;

beforeEach(() => {
  const client = getQueryClient();
  client.clear();
  const previous = client.getDefaultOptions();
  client.setDefaultOptions({
    ...previous,
    queries: { ...previous.queries, retry: false },
  });
  answer = () => Response.json(PAGE);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => answer()),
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

      return { ...grid, shown: grid.rows, totals: null };
    },
  },
  {
    name: "notes",
    useGrid: () => {
      const grid = useAdminCrmNotesGrid();

      return { ...grid, shown: grid.notes, totals: grid.totalCount };
    },
  },
  {
    name: "relationships",
    useGrid: () => {
      const grid = useAdminCrmRelationshipsGrid();

      return {
        ...grid,
        shown: grid.relationships,
        totals: grid.totalCount ?? grid.report,
      };
    },
  },
];

describe.each(grids)(
  "the CRM $name grid after a failed refresh",
  ({ useGrid }) => {
    async function loaded() {
      const view = renderHook(useGrid, { wrapper: Wrapper });

      await waitFor(() => expect(view.result.current.shown).toHaveLength(2));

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

    it("blocks a failed refresh of an empty list, so it never reads as empty", async () => {
      answer = () => Response.json({ ...PAGE, rows: [], totalCount: 0 });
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
