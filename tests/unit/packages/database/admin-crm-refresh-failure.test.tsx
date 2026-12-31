// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { buildPopulatedBodies } from "../../../../docs/qa/admin-workspaces-hillclimb/fixtures/crm-contrib-fixtures";
import { useAdminCrmRecordDetail } from "../../../../packages/database/hooks/admin-crm-detail";
import { partyQuery, partyRow } from "./party-list-fixtures";
import { useCrmParties } from "../../../../packages/database/hooks/admin-crm-parties";
import { useAdminCrmNotesGrid } from "../../../../packages/database/hooks/admin-crm-notes";
import { useAdminCrmRelationshipsGrid } from "../../../../packages/database/hooks/admin-crm-relationships";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

function Wrapper({ children }: { children: React.ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

const { endpoints, details } = buildPopulatedBodies();

function page(name: "records" | "notes" | "relationships") {
  if (name === "records") {
    return {
      rows: [partyRow, { ...partyRow, id: "party-2" }],
      hasMore: false,
      nextCursor: null,
      limit: 50,
    };
  }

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

describe("CRM drawer data after a refusal", () => {
  const records = page("records");
  const donors = details["GET /api/admin/crm/records/:recordId"];

  function donorId(index: number): string {
    const id = Object.keys(donors)[index];
    assert.isDefined(id);

    return id;
  }

  const first = donorId(0);
  const second = donorId(1);

  function useRecords() {
    const grid = useCrmParties(partyQuery);
    const donor = useAdminCrmRecordDetail(first);
    const other = useAdminCrmRecordDetail(second);

    return {
      grid,
      donor: {
        data: donor.data,
        error: donor.error,
        isFetching: donor.isFetching,
        refetch: donor.refetch,
      },
      other: { data: other.data },
    };
  }

  async function loadedRecords() {
    answer = (path) =>
      Response.json(
        path.includes("?")
          ? records
          : donors[path.endsWith(first) ? first : second],
      );
    const view = renderHook(useRecords, { wrapper: Wrapper });
    await waitFor(() => {
      expect(view.result.current.grid.rows).toHaveLength(2);
      expect(view.result.current.donor.data?.donor.id).toBe(first);
      expect(view.result.current.other.data?.donor.id).toBe(second);
    });
    expect(view.result.current.donor).toMatchObject({
      isFetching: false,
      error: null,
    });

    return view.result;
  }

  it("withdraws cached and in-flight details along with a refused list", async () => {
    const result = await loadedRecords();
    const pending = Promise.withResolvers<Response>();
    answer = () => pending.promise;
    const refresh = result.current.donor.refetch();
    await waitFor(() => expect(result.current.donor.isFetching).toBe(true));
    answer = () => Response.json({ error: "Denied" }, { status: 403 });
    await act(() => result.current.grid.onRefresh());
    pending.resolve(Response.json(donors[first]));
    await refresh;
    await waitFor(() => {
      expect(result.current.grid.rows).toEqual([]);
      expect(result.current.donor.data).toBeUndefined();
      expect(result.current.other.data).toBeUndefined();
    });
  });

  it("withdraws only the refused detail and cannot restore it on a later outage", async () => {
    const result = await loadedRecords();
    answer = () => Response.json({ error: "Gone" }, { status: 410 });
    await act(async () => {
      await result.current.donor.refetch();
    });
    expect(fetch).toHaveBeenCalledTimes(4);
    await waitFor(() => expect(result.current.donor.data).toBeUndefined());
    answer = () => Response.json({ error: "Busy" }, { status: 503 });
    await act(async () => {
      await result.current.donor.refetch();
    });
    await waitFor(() =>
      expect(result.current.donor.error?.message).toBe("Busy"),
    );
    expect(result.current.donor.data).toBeUndefined();
    expect(result.current.other.data?.donor.id).toBe(second);
    expect(result.current.grid.rows).toHaveLength(2);
    answer = () => Response.json(donors[first]);
    await act(async () => {
      await result.current.donor.refetch();
    });
    await waitFor(() =>
      expect(result.current.donor.data?.donor.id).toBe(first),
    );
  });
});

const grids = [
  {
    name: "records",
    useGrid: () => {
      const [search, filter] = React.useState("");
      const grid = useCrmParties({ ...partyQuery, search });

      return {
        ...grid,
        shown: grid.rows,
        totals: null,
        report: null,
        filter,
        hasIncompleteRows: false,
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

    function renderGrid() {
      return renderHook(() => useGrid(), { wrapper: Wrapper });
    }

    async function loaded() {
      const view = renderGrid();

      await waitFor(() => expect(view.result.current.shown).toHaveLength(2));

      expect(view.result.current.hasIncompleteRows).toBe(false);

      return view;
    }

    async function failWhileAnotherFilterRefreshes(reply: () => Response) {
      const original = await loaded();
      const filtered = await loaded();
      answer = () =>
        Response.json({
          ...first,
          rows: [{ ...first.rows[0], id: "filtered" }],
        });
      act(() => filtered.result.current.filter("other"));
      await waitFor(() =>
        expect(filtered.result.current.shown.map((row) => row.id)).toEqual([
          "filtered",
        ]),
      );

      const pending = Promise.withResolvers<Response>();
      answer = () => pending.promise;
      let refresh: Promise<unknown> | undefined;
      act(() => {
        refresh = original.result.current.onRefresh();
      });
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
      const signal = vi.mocked(fetch).mock.calls.at(-1)?.[1]?.signal;
      expect(signal?.aborted).toBe(false);

      answer = reply;
      await act(async () => {
        await filtered.result.current.onRefresh();
      });
      await waitFor(() =>
        expect(filtered.result.current.tableError).not.toBeNull(),
      );
      expect(filtered.result.current.shown).toEqual([]);

      async function finishRefresh() {
        await act(async () => {
          pending.resolve(
            Response.json({
              ...first,
              rows: [{ ...first.rows[0], id: "late" }],
            }),
          );
          await refresh;
        });
      }

      return { original, filtered, signal, finishRefresh };
    }

    it.each([
      {
        failure: "malformed JSON",
        reply: () => new Response("{", { status: 200 }),
      },
      {
        failure: "invalid parameters",
        reply: () =>
          Response.json({ error: "Invalid filter" }, { status: 400 }),
      },
    ])(
      "isolates $failure to the failed filter and lets the other refresh finish",
      async ({ reply }) => {
        const { original, filtered, signal, finishRefresh } =
          await failWhileAnotherFilterRefreshes(reply);

        expect(signal?.aborted).toBe(false);
        expect(original.result.current.tableError).toBeNull();
        expect(original.result.current.shown).toHaveLength(2);
        await finishRefresh();
        await waitFor(() =>
          expect(original.result.current.shown.map((row) => row.id)).toEqual([
            "late",
          ]),
        );

        answer = () => Response.json({ error: "Unavailable" }, { status: 503 });
        await act(async () => {
          await filtered.result.current.onRefresh();
        });
        await waitFor(() =>
          expect(filtered.result.current.tableError?.message).toBe(
            "Unavailable",
          ),
        );
        expect(filtered.result.current.shown).toEqual([]);
      },
    );

    it.each([401, 403, 404, 410])(
      "withdraws every filter on %i despite a late success or a remount during an outage",
      async (status) => {
        const { original, filtered, signal, finishRefresh } =
          await failWhileAnotherFilterRefreshes(() =>
            Response.json({ error: "Refused" }, { status }),
          );

        expect(signal?.aborted).toBe(true);
        await waitFor(() =>
          expect(original.result.current.tableError?.message).toBe("Refused"),
        );
        await finishRefresh();
        expect(original.result.current.shown).toEqual([]);
        expect(original.result.current.totals).toBeNull();
        expect(original.result.current.report).toBeNull();
        filtered.unmount();
        original.unmount();

        answer = () => Response.json({ error: "Unavailable" }, { status: 503 });
        const { result } = renderGrid();
        expect(result.current.shown).toEqual([]);
        await waitFor(() =>
          expect(result.current.tableError?.message).toBe("Unavailable"),
        );
        expect(result.current.shown).toEqual([]);
      },
    );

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
      const { result } = renderGrid();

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
      const { result } = renderGrid();

      await waitFor(() =>
        expect(result.current.tableError?.message).toBe("Upstream timeout"),
      );
      expect(result.current.refreshError).toBeNull();
      expect(result.current.shown).toHaveLength(0);
    });
  },
);
