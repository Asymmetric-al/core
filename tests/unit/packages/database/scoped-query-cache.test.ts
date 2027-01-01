// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderDocumentScope } from "./scope-fixture";

afterEach(cleanup);

/**
 * The browser query cache is keyed by the document scope (plan 5.2, "The
 * browser data layer is scoped to the person, the tenant and the selected
 * assignment": the collections and their cache keys take the tenant and the
 * assignment from the document scope; WP2b, AL-2675).
 *
 * A document's scope is fixed once; a change of organization or assignment
 * loads a new document. Keying the cache by the scope as well means a row
 * cached under any other scope, or before the scope was fixed, is never
 * served to a scoped page.
 */

const A = {
  userId: "00000000-0000-4000-8000-0000000000a1",
  tenantId: "00000000-0000-0000-0000-000000000001",
  assignmentId: "00000000-0000-4000-8000-000000000101",
  addressPrefix: "/00000000-0000-0000-0000-000000000001",
};

const KEY = ["admin", "crm", "records", "infinite"] as const;

async function load() {
  vi.resetModules();

  const { getQueryClient } =
    await import("../../../../packages/database/providers/query-client");

  return { queryClient: getQueryClient() };
}

describe("the browser query cache", () => {
  it("keys every query by the document's person, tenant and assignment", async () => {
    const { queryClient } = await load();
    await renderDocumentScope(A);

    queryClient.setQueryData(KEY, [{ id: "donor-a" }]);

    const query = queryClient.getQueryCache().find({ queryKey: KEY });
    expect(query?.queryHash).toContain(A.userId);
    expect(query?.queryHash).toContain(A.tenantId);
    expect(query?.queryHash).toContain(A.assignmentId);
    expect(queryClient.getQueryData(KEY)).toEqual([{ id: "donor-a" }]);
  });

  it("separates the same Studio query across websites for one membership", async () => {
    const key = ["web-studio", "dashboard-documents", "pinned", 1];

    async function hash(webStudioSiteId?: string) {
      const { queryClient } = await load();
      const document = await renderDocumentScope({ ...A, webStudioSiteId });
      queryClient.setQueryData(key, ["welcome"]);
      const entry = queryClient.getQueryCache().find({ queryKey: key });
      expect(entry).toBeDefined();
      document.unmount();

      return entry?.queryHash;
    }

    const first = await hash("00000000-0000-4000-8000-000000000011");
    const second = await hash("00000000-0000-4000-8000-000000000012");

    expect(second).not.toBe(first);
    await expect(hash()).resolves.not.toBe(first);
  });

  it("never serves a scoped page a row cached before its scope was fixed", async () => {
    const { queryClient } = await load();
    queryClient.setQueryData(KEY, [{ id: "donor-cached-unscoped" }]);

    await renderDocumentScope(A);

    expect(queryClient.getQueryData(KEY)).toBeUndefined();
  });

  it("keeps prefix invalidation working across scoped keys", async () => {
    const { queryClient } = await load();
    await renderDocumentScope(A);
    queryClient.setQueryData(KEY, [{ id: "donor-a" }]);

    await queryClient.invalidateQueries({ queryKey: ["admin", "crm"] });

    expect(queryClient.getQueryState(KEY)?.isInvalidated).toBe(true);
  });
});

describe("the browser query cache after the document's scope retires (AL-2671, FR-108)", () => {
  it("holds nothing, and a query still in flight writes nothing back", async () => {
    const { queryClient } = await load();

    const { retireDocumentScope } =
      await import("../../../../packages/database/document-scope");

    await renderDocumentScope(A);
    queryClient.setQueryData(KEY, [{ id: "restricted-donor" }]);

    const flight = Promise.withResolvers<{ id: string }[]>();
    let signal: AbortSignal | undefined;

    const outcome = Promise.allSettled([
      queryClient.query({
        queryKey: ["admin", "member-care", "private-notes"],
        queryFn: (context) => {
          signal = context.signal;

          return flight.promise;
        },
      }),
    ]);

    await vi.waitFor(() => expect(signal).toBeDefined());

    act(() => retireDocumentScope());

    expect(queryClient.getQueryCache().getAll()).toEqual([]);
    expect(signal?.aborted).toBe(true);
    flight.resolve([{ id: "restricted-note" }]);
    await expect(outcome).resolves.toMatchObject([{ status: "rejected" }]);
    expect(queryClient.getQueryCache().getAll()).toEqual([]);
  });
});

describe("the missionary partner cache", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("keeps redacted rows and pages within the document's assignment, including rows from a server without edit flags", async () => {
    const { queryClient } = await load();

    const { QueryProvider } =
      await import("../../../../packages/database/providers/query-provider");

    const { useMissionaryDonorRows } =
      await import("../../../../packages/database/hooks/missionary-donors");

    const key = ["donors", "missionary", "m1", "redacted"];
    queryClient.setQueryData(key, {
      pages: [{ donors: [{ id: "other-tenant" }] }],
      pageParams: [0],
    });
    await renderDocumentScope(A);

    const anonymous = {
      id: "partner",
      name: "Anonymous",
      initials: "A",
      type: "Person",
      status: "Active",
      total_given: null,
      last_gift_date: null,
      last_gift_amount: null,
      frequency: "Monthly",
      email: "",
      phone: "",
      preferred_contact: null,
      location: "",
      address: {},
      joined_date: "2026-02-21",
      tags: [],
      score: 0,
      activities: [],
      recurring_donations: [],
      has_active_pledge: false,
      is_anonymous: true,
      extension: { source: "posted" },
    };

    const partner = {
      ...anonymous,
      id: "visible-partner",
      is_anonymous: false,
      name: "Visible Partner",
      initials: "VP",
      activities: [
        {
          id: "legacy-activity",
          date: null,
          title: "Legacy note",
          type: "note",
          currency: null,
        },
      ],
      recurring_donations: [
        {
          id: "legacy-pledge",
          start_date: null,
          amount: 2000,
          currency: "USD",
          frequency: "Monthly",
          status: "active",
          total_paid: 0,
          total_expected: 12_000,
          payments_completed: 0,
          payments_remaining: 6,
        },
      ],
    };

    const unknown = {
      own_partner: null,
      can_edit: false,
      has_gift_history: null,
      updates_removed: null,
      contact_wish: null,
    };

    const { extension: _hidden, ...hidden } = anonymous;
    const { extension: _shown, ...shown } = partner;

    const rows = [
      {
        ...hidden,
        ...unknown,
        name: "Anonymous partner",
        initials: "AP",
        type: null,
        preferred_contact: "email",
      },
      { ...shown, ...unknown },
    ];

    const send = vi.fn(async (path: string, init: RequestInit) => {
      const headers = new Headers(init.headers);

      if (
        headers.get("x-asym-tenant") !== A.tenantId ||
        headers.get("x-asym-assignment") !== A.assignmentId
      ) {
        return Response.json({ error: "Forbidden" }, { status: 403 });
      }

      return path.endsWith("offset=0")
        ? Response.json({
            donors: [anonymous, partner],
            hasMore: true,
            nextOffset: 50,
          })
        : Response.json({ donors: [], hasMore: false, nextOffset: null });
    });

    vi.stubGlobal("fetch", send);

    const { result } = renderHook(() => useMissionaryDonorRows("m1"), {
      wrapper: QueryProvider,
    });

    await waitFor(() => expect(result.current.data).toEqual(rows));
    expect(result.current.hasMore).toBe(true);
    await act(async () => {
      await result.current.loadMore();
    });
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    expect(send.mock.calls.map(([path]) => path)).toStrictEqual([
      "/api/missionary/donors?limit=50&offset=0",
      "/api/missionary/donors?limit=50&offset=50",
    ]);
    expect(queryClient.getQueryData(key)).toEqual({
      pages: [
        { donors: rows, hasMore: true, nextOffset: 50 },
        { donors: [], hasMore: false, nextOffset: null },
      ],
      pageParams: [0, 50],
    });
  });

  it("keeps an empty list distinct from a denied request", async () => {
    const { queryClient } = await load();

    const { QueryProvider } =
      await import("../../../../packages/database/providers/query-provider");

    const { useMissionaryDonorRows } =
      await import("../../../../packages/database/hooks/missionary-donors");

    await renderDocumentScope(A);

    const send = vi.fn(async () =>
      Response.json(
        { error: "Assignment denied", code: "forbidden" },
        { status: 403 },
      ),
    );

    send.mockResolvedValueOnce(
      Response.json({ donors: [], hasMore: false, nextOffset: null }),
    );
    vi.stubGlobal("fetch", send);

    const { result, rerender } = renderHook(
      (id: string) => useMissionaryDonorRows(id),
      { initialProps: "m1", wrapper: QueryProvider },
    );

    await waitFor(() =>
      expect(
        queryClient.getQueryData(["donors", "missionary", "m1", "redacted"]),
      ).toEqual({
        pages: [{ donors: [], hasMore: false, nextOffset: null }],
        pageParams: [0],
      }),
    );
    rerender("m2");
    await waitFor(() =>
      expect(result.current.error).toMatchObject({
        message: "Assignment denied",
        status: 403,
        code: "forbidden",
      }),
    );
    expect(
      queryClient.getQueryData(["donors", "missionary", "m2", "redacted"]),
    ).toBeUndefined();
  });
});
