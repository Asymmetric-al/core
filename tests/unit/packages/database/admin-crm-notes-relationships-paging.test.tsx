// @vitest-environment jsdom

/**
 * Notes and Relationships page past the server's first 50 rows: the hooks
 * follow the API's `nextCursor` (`after=`) and append the next page, so the
 * grids can offer "Load more" as /crm does.
 */

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAdminCrmRecordsInfiniteGrid } from "../../../../packages/database/hooks/admin-crm-infinite";
import { useAdminCrmReport } from "../../../../packages/database/hooks/admin-crm-report";
import { useOrganizationFundsSummary } from "../../../../packages/database/hooks/organization-funds";
import { useAdminCrmNotesGrid } from "../../../../packages/database/hooks/admin-crm-notes";
import { useAdminCrmRelationshipsGrid } from "../../../../packages/database/hooks/admin-crm-relationships";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";
import type {
  AdminCrmReportResponse,
  CrmGridRow,
  CrmNoteRow,
  CrmRelationshipReport,
  CrmRelationshipRow,
} from "@asym/database/types";

beforeEach(() => {
  getQueryClient().clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

function Wrapper({ children }: { children: React.ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

function pagedFetch(
  pages: {
    configured: boolean;
    missing: string[];
    mode: string;
    rows: { id: string; visibility?: string }[];
    hasMore: boolean;
    nextCursor: string | null;
    report?: { totalRows: number };
  }[],
) {
  return vi.fn(async (input: string | URL) => {
    const url = new URL(String(input), "http://localhost");
    const page = url.searchParams.get("after") === "cursor-2" ? 1 : 0;

    return { ok: true, json: async () => pages[page] };
  });
}

const BASE = { configured: true, missing: [], mode: "local" };

describe("CRM notes and relationships paging", () => {
  it("appends the next notes page from the cursor", async () => {
    const fetchMock = pagedFetch([
      {
        ...BASE,
        rows: [{ id: "note-1" }],
        hasMore: true,
        nextCursor: "cursor-2",
      },
      { ...BASE, rows: [{ id: "note-2" }], hasMore: false, nextCursor: null },
    ]);

    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useAdminCrmNotesGrid(), {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(result.current.notes).toHaveLength(1));
    expect(result.current.hasMore).toBe(true);

    act(() => result.current.loadMore());

    await waitFor(() =>
      expect(result.current.notes.map((note) => note.id)).toEqual([
        "note-1",
        "note-2",
      ]),
    );
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("after=cursor-2");
    expect(result.current.hasMore).toBe(false);
  });

  it("appends the next relationships page and keeps the first page's report", async () => {
    const report = { totalRows: 90 };

    const fetchMock = pagedFetch([
      {
        ...BASE,
        report,
        rows: [{ id: "rel-1" }],
        hasMore: true,
        nextCursor: "cursor-2",
      },
      {
        ...BASE,
        report,
        rows: [{ id: "rel-2" }],
        hasMore: false,
        nextCursor: null,
      },
    ]);

    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useAdminCrmRelationshipsGrid(), {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(result.current.relationships).toHaveLength(1));
    expect(result.current.hasMore).toBe(true);

    act(() => result.current.loadMore());

    await waitFor(() =>
      expect(result.current.relationships.map((row) => row.id)).toEqual([
        "rel-1",
        "rel-2",
      ]),
    );
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("after=cursor-2");
    expect(result.current.report).toEqual(report);
    expect(result.current.hasMore).toBe(false);
  });
});

const timestamp = "2026-10-01T12:00:00.000Z";

const record = {
  id: "donor-1",
  recordType: "individual",
  displayName: "Ada",
  title: null,
  primaryOrganization: null,
  primaryContactLine: null,
  location: null,
  lifecycleStatus: "active",
  lastGiftAt: null,
  lifetimeGiving: -125,
  fundsGivenToSummary: null,
  lastTouchAt: timestamp,
  nextTaskSummary: null,
  portalAccessLabel: "none",
  linkedAuthUserId: null,
  tags: ["volunteer"],
  assignedMissionaryName: null,
  avatarUrl: null,
  email: null,
  phone: null,
  notesPreview: null,
  createdAt: timestamp,
  updatedAt: timestamp,
} satisfies CrmGridRow;

const note = {
  id: "note-1",
  tenantId: "tenant-1",
  title: "Visit",
  body: "Call on Tuesday",
  bodyPreview: "Call on Tuesday",
  authorName: "Ada",
  linkedRecordId: null,
  linkedRecordLabel: null,
  linkedRecordType: null,
  visibility: "restricted",
  source: "local",
  createdAt: timestamp,
  updatedAt: timestamp,
} satisfies CrmNoteRow;

const pledge = {
  id: "pledge-1",
  recordKind: "commitment",
  recordId: "commitment-1",
  donorId: "donor-1",
  domain: "pledges",
  displayName: "Ada",
  secondaryLabel: null,
  relationshipKind: "pledge",
  status: "active",
  location: null,
  sourceSystem: "Asym finance summary",
  authorityScope: "finance_summary",
  authorityLabel: "Finance summary",
  memberCount: null,
  commitmentAmountCents: 0,
  commitmentCurrency: "CAD",
  commitmentFrequency: "monthly",
  lastActivityAt: null,
  primaryContactName: null,
  tenantId: "tenant-1",
  createdAt: timestamp,
  updatedAt: timestamp,
  dedupeKey: null,
} satisfies CrmRelationshipRow;

const summary = {
  totalRows: 1,
  sourceSystems: {
    auth: "Asym auth",
    crm: "Asym CRM",
    finance: "Finance",
    care: "Member Care records stay in Member Care.",
  },
  domainCounts: {
    people: 0,
    organizations: 0,
    churches: 0,
    households: 0,
    pledges: 1,
  },
  activeCommitments: {
    pledgeCount: 1,
    monthlyByCurrency: [{ currency: "CAD", monthlyCents: 0, pledgeCount: 1 }],
    unknownFrequencyCount: 0,
  },
  householdCount: 0,
  duplicateCompanyCandidates: 0,
  duplicatePersonCandidates: 0,
} satisfies CrmRelationshipReport;

const giving = {
  slice: "funds",
  filters: {
    dateFrom: "2026-01-01",
    dateTo: null,
    search: null,
    fundKind: "organization",
  },
  rows: [
    {
      id: "fund-1",
      label: "Fund",
      amountCents: -125,
      donorCount: 1,
      giftCount: 1,
      lastGiftAt: null,
      status: null,
      metadata: {
        currencies: ["CAD", "USD"],
        hasMixedCurrencies: true,
        extension: [null, { source: "posted" }],
      },
    },
  ],
  totals: {
    amountCents: -125,
    rowCount: 1,
    giftCount: 1,
    donorCount: 1,
    currency: null,
    currencies: ["CAD", "USD"],
    hasMixedCurrencies: true,
    hasUnknownCurrency: false,
  },
  completeness: {
    complete: false,
    donationLimit: 50_000,
    includedGiftCount: 50_000,
  },
  audit: {
    exportRequired: true,
    loggedEvents: ["actor", "tenant", "filters", "rowCount", "timestamp"],
  },
} satisfies AdminCrmReportResponse;

const lastPage = {
  ...BASE,
  hasMore: false,
  nextCursor: null,
  totalCount: 1,
  limit: 50,
  sort: { field: "updatedAt", direction: "desc" },
  filters: { search: null },
  rollback: { existingCrmPath: "/crm" },
};

function keys() {
  return getQueryClient()
    .getQueryCache()
    .getAll()
    .map((entry) => JSON.stringify(entry.queryKey));
}

describe.each([
  { name: "records", useRead: useAdminCrmRecordsInfiniteGrid },
  { name: "notes", useRead: useAdminCrmNotesGrid },
  { name: "relationships", useRead: useAdminCrmRelationshipsGrid },
  { name: "report", useRead: useAdminCrmReport },
])("CRM $name read retry policy", ({ useRead }) => {
  beforeEach(() => {
    const client = getQueryClient();
    const previous = client.getDefaultOptions();
    client.setDefaultOptions({
      ...previous,
      queries: { ...previous.queries, retryDelay: 0 },
    });

    return () => client.setDefaultOptions(previous);
  });

  it.each([
    { status: 401, attempts: 1 },
    { status: 403, attempts: 1 },
    { status: 503, attempts: 4 },
  ])(
    "HTTP $status results in $attempts total attempts",
    async ({ status, attempts }) => {
      const fetchMock = vi.fn(async () =>
        Response.json({ error: "Read failed" }, { status }),
      );

      vi.stubGlobal("fetch", fetchMock);

      const { result } = renderHook(() => useRead(), { wrapper: Wrapper });

      await waitFor(() => {
        const current = result.current;

        const error =
          "tableError" in current ? current.tableError : current.error;

        expect(error?.message).toBe("Read failed");
      });
      expect(fetchMock).toHaveBeenCalledTimes(attempts);
    },
  );
});

describe.each([
  { name: "report", useError: () => useAdminCrmReport().error },
  {
    name: "organization funds summary",
    useError: () =>
      useOrganizationFundsSummary({ dateFrom: null, dateTo: null }).error,
  },
])("$name of a period too large to add up", ({ useError }) => {
  it("is asked for once: asking again would only time out again", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ error: "Choose a shorter period." }, { status: 422 }),
    );

    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useError(), { wrapper: Wrapper });

    await waitFor(() =>
      expect(result.current?.message).toBe("Choose a shorter period."),
    );
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe("CRM HTTP contracts", () => {
  beforeEach(() => {
    const client = getQueryClient();
    const previous = client.getDefaultOptions();
    client.setDefaultOptions({
      ...previous,
      queries: { ...previous.queries, retry: false },
    });

    return () => client.setDefaultOptions(previous);
  });

  function staged(row: { id: string }) {
    const collectionId: unknown = expect.any(String);

    return {
      ...row,
      $key: row.id,
      $collectionId: collectionId,
      $hasPendingWrites: false,
      $origin: "local",
      $synced: true,
    };
  }

  it("preserves signed giving and pages records by the opaque cursor", async () => {
    const second = {
      id: "donor-2",
      displayName: null,
      lifecycleStatus: "lapsed",
    };

    const requests: string[] = [];
    vi.stubGlobal("fetch", async (path: string) => {
      const url = new URL(path, "http://localhost");
      requests.push(url.search);

      return Response.json({
        filters: {
          recordTypes: [],
          lifecycleStatuses: [],
          tags: [],
          hasPortal: null,
        },
        sort: { field: "updatedAt", direction: "desc" },
        limit: 50,
        ...(url.searchParams.get("after") === "next/+"
          ? { rows: [second], hasMore: false, nextCursor: null }
          : { rows: [record], hasMore: true, nextCursor: "next/+" }),
      });
    });

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: Wrapper,
    });

    await waitFor(() =>
      expect(result.current.rows).toStrictEqual([staged(record)]),
    );
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.loadMore());
    await waitFor(() =>
      expect(result.current.rows).toStrictEqual([
        staged(record),
        staged(second),
      ]),
    );
    expect(result.current.hasMore).toBe(false);
    expect(requests).toEqual([
      "?limit=50&sort=updatedAt&dir=desc",
      "?limit=50&sort=updatedAt&dir=desc&after=next%2F%2B",
    ]);
  });

  it("preserves restricted notes, their tenant, and the raw note sort key", async () => {
    const rows = [{ ...note, extra: ["kept"] }];
    vi.stubGlobal("fetch", async () => Response.json({ ...lastPage, rows }));

    const { result } = renderHook(() => useAdminCrmNotesGrid(), {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(result.current.notes).toStrictEqual(rows));
    const extra = [{ desc: false, id: "title", extra: { z: 0, a: 1 } }];
    act(() => result.current.onSortingChange(extra));
    await waitFor(() =>
      expect(keys().at(-1)).toBe(
        '["admin","crm","notes",{"search":"","sorting":[{"desc":false,"id":"title","extra":{"z":0,"a":1}}]}]',
      ),
    );
    const permuted = [{ extra: { a: 1, z: 0 }, id: "title", desc: false }];
    act(() => result.current.onSortingChange(permuted));
    expect(keys()).toHaveLength(2);
    expect(result.current.rollback).toStrictEqual({ existingCrmPath: "/crm" });
  });

  it("preserves zero commitment money, finance scope and the raw relationship sort key", async () => {
    const payload = {
      ...lastPage,
      filters: { search: null, domains: [] },
      rows: [pledge],
      report: summary,
    };

    vi.stubGlobal("fetch", async () => Response.json(payload));

    const { result } = renderHook(() => useAdminCrmRelationshipsGrid(), {
      wrapper: Wrapper,
    });

    await waitFor(() =>
      expect(result.current.relationships).toStrictEqual([pledge]),
    );
    expect(result.current.report).toStrictEqual(summary);
    const extra = [{ desc: true, id: "status", extra: { z: 0, a: 1 } }];
    act(() => result.current.onSortingChange(extra));
    await waitFor(() =>
      expect(keys().at(-1)).toBe(
        '["admin","crm","relationships",{"domains":[],"search":"","sorting":[{"desc":true,"id":"status","extra":{"z":0,"a":1}}]}]',
      ),
    );
    const permuted = [{ extra: { a: 1, z: 0 }, id: "status", desc: true }];
    act(() => result.current.onSortingChange(permuted));
    expect(keys()).toHaveLength(2);
  });

  it("preserves capped mixed-currency giving, audit and only the supported report key fields", async () => {
    const payload = { ...giving, requestId: "request-1" };
    vi.stubGlobal("fetch", async () => Response.json(payload));
    const selection = { ...giving.filters, extra: { z: 0, a: 1 } };

    const { result, rerender } = renderHook(
      (period) => useAdminCrmReport("funds", period),
      { wrapper: Wrapper, initialProps: selection },
    );

    await waitFor(() => expect(result.current.report).toStrictEqual(payload));
    rerender({ extra: { a: 1, z: 0 }, ...giving.filters });
    expect(keys()).toEqual([
      '["admin","crm","report",{"slice":"funds","dateFrom":"2026-01-01","dateTo":null,"fundKind":"organization"}]',
    ]);
  });

  it("preserves refusals before attempting to read successful data", async () => {
    vi.stubGlobal("fetch", async (path: string) =>
      path.includes("/notes?")
        ? Response.json({ error: "Forbidden" }, { status: 403 })
        : new Response(null, { status: 401 }),
    );

    const { result } = renderHook(
      () => ({
        records: useAdminCrmRecordsInfiniteGrid().tableError,
        notes: useAdminCrmNotesGrid().tableError,
        relationships: useAdminCrmRelationshipsGrid().tableError,
        report: useAdminCrmReport().error,
      }),
      { wrapper: Wrapper },
    );

    await waitFor(() =>
      expect(result.current).toEqual({
        records: Object.assign(new Error("Failed to load CRM records (401)"), {
          status: 401,
        }),
        notes: Object.assign(new Error("Forbidden"), { status: 403 }),
        relationships: Object.assign(
          new Error("Failed to load CRM relationships (401)"),
          { status: 401 },
        ),
        report: Object.assign(new Error("Failed to load CRM report (401)"), {
          status: 401,
        }),
      }),
    );
  });

  it("rejects text money on an otherwise valid record before staging", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        rows: [{ ...record, lifetimeGiving: "-125" }],
        hasMore: false,
        nextCursor: null,
      }),
    );

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.rows).toEqual([]);
    expect(result.current.tableError).toBeInstanceOf(Error);
  });

  it("replaces a refreshed record without retaining fields absent from the latest response", async () => {
    const partial = {
      id: record.id,
      displayName: null,
      lifecycleStatus: "lapsed",
    };

    let refreshed = false;
    vi.stubGlobal("fetch", async () =>
      Response.json({
        rows: refreshed
          ? [partial]
          : [
              {
                ...record,
                email: "ada@example.test",
                ownerAssignmentId: "owner-1",
              },
            ],
        hasMore: false,
        nextCursor: null,
      }),
    );

    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: Wrapper,
    });

    await waitFor(() =>
      expect(result.current.rows[0]?.email).toBe("ada@example.test"),
    );
    refreshed = true;
    await act(() => result.current.onRefresh());
    await waitFor(() =>
      expect(result.current.rows).toStrictEqual([staged(partial)]),
    );
    expect(result.current.hasIncompleteRows).toBe(true);
  });

  it("rejects invalid note visibility on a later page and keeps the first page intact", async () => {
    vi.stubGlobal(
      "fetch",
      pagedFetch([
        { ...lastPage, rows: [note], hasMore: true, nextCursor: "cursor-2" },
        { ...lastPage, rows: [{ id: "note-2", visibility: "public" }] },
      ]),
    );

    const { result } = renderHook(() => useAdminCrmNotesGrid(), {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(result.current.hasMore).toBe(true));
    act(() => result.current.loadMore());
    await waitFor(() =>
      expect(result.current.refreshError).toBeInstanceOf(Error),
    );
    expect(result.current.tableError).toBeNull();
    expect(result.current.notes).toStrictEqual([note]);
    expect(result.current.hasIncompleteRows).toBe(false);
  });

  it.each([
    { rows: [{ ...pledge, authorityScope: "public" }], report: summary },
    { rows: [{ ...pledge, commitmentAmountCents: "0" }], report: summary },
    {
      rows: [pledge],
      report: {
        ...summary,
        activeCommitments: {
          ...summary.activeCommitments,
          monthlyByCurrency: [
            { currency: "CAD", monthlyCents: null, pledgeCount: 1 },
          ],
        },
      },
    },
    { rows: [{ ...pledge, domain: "activity" }], report: summary },
    { rows: [{ ...pledge, recordKind: "activity" }], report: summary },
    { rows: [{ ...pledge, authorityScope: "member_care" }], report: summary },
  ])(
    "rejects an invalid relationship scope or amount, and any Member Care row %#",
    async (invalid) => {
      vi.stubGlobal("fetch", async () =>
        Response.json({
          ...BASE,
          ...invalid,
          hasMore: false,
          nextCursor: null,
        }),
      );

      const { result } = renderHook(() => useAdminCrmRelationshipsGrid(), {
        wrapper: Wrapper,
      });

      await waitFor(() =>
        expect(result.current.tableError).toBeInstanceOf(Error),
      );
      expect(result.current.relationships).toEqual([]);
      expect(result.current.report).toBeNull();
    },
  );

  it.each([
    { rows: [{ ...giving.rows[0], amountCents: "-125" }] },
    { totals: { ...giving.totals, amountCents: "300" } },
    { totals: { ...giving.totals, amounts: [{ currency: "CAD" }] } },
    {
      rows: [
        { ...giving.rows[0], amounts: [{ currency: "CAD", amountCents: 5 }] },
      ],
    },
    { completeness: { ...giving.completeness, complete: "false" } },
    { audit: { ...giving.audit, exportRequired: false } },
  ])(
    "rejects malformed report money, coverage or audit %#",
    async (invalid) => {
      vi.stubGlobal("fetch", async () =>
        Response.json({ ...giving, ...invalid }),
      );

      const { result } = renderHook(() => useAdminCrmReport(), {
        wrapper: Wrapper,
      });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(result.current.error).toBeInstanceOf(Error);
      expect(result.current.report).toBeNull();
    },
  );

  it("accepts giving that has no single amount, and says so with null", async () => {
    const amounts = [
      { currency: "CAD", amountCents: 500 },
      { currency: null, amountCents: 125 },
    ];

    const unadded = {
      ...giving,
      rows: giving.rows.map((row) => ({
        ...row,
        amountCents: null,
        amounts: amounts.map((amount) => ({
          ...amount,
          giftCount: 1,
          donorCount: 1,
          lastGiftAt: null,
        })),
      })),
      rowsTruncated: true,
      completeness: { ...giving.completeness, withinLimit: false },
      totals: { ...giving.totals, amountCents: null, amounts },
    } satisfies AdminCrmReportResponse;

    vi.stubGlobal("fetch", async () => Response.json(unadded));

    const { result } = renderHook(() => useAdminCrmReport(), {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(result.current.report).toEqual(unadded));
  });
});
