// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import {
  crmReportExportHref,
  useAdminCrmReport,
} from "../../../../packages/database/hooks/admin-crm-report";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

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

function echoFetch<T>(body: (url: URL) => T) {
  return vi.fn(async (input: string | URL) => {
    const url = new URL(String(input), "http://localhost");

    return { ok: true, status: 200, json: async () => body(url) };
  });
}

describe("AL-2681 WP8d PR 2: the Reports organization-funds filter in the hooks", () => {
  it("exports the organization-funds filter the server applied", () => {
    const href = crmReportExportHref({
      slice: "funds",
      filters: {
        dateFrom: null,
        dateTo: null,
        search: null,
        fundKind: "organization",
      },
    });

    expect(new URL(href, "http://localhost").searchParams.get("fundKind")).toBe(
      "organization",
    );
  });

  it("asks the report API for organization funds only when the filter is on", async () => {
    const fetchMock = echoFetch((url) => ({
      slice: url.searchParams.get("slice"),
      filters: {
        dateFrom: null,
        dateTo: null,
        search: null,
        fundKind: url.searchParams.get("fundKind"),
      },
      rows: [],
    }));

    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () =>
        useAdminCrmReport("funds", {
          dateFrom: null,
          dateTo: null,
          fundKind: "organization",
        }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.report).not.toBeNull());
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), "http://x");
    expect(url.pathname).toBe("/api/admin/crm/reports");
    expect(url.searchParams.get("fundKind")).toBe("organization");
  });
});

describe("AL-2681 WP8d PR 2: useOrganizationFundsSummary", () => {
  let useOrganizationFundsSummary: typeof import("../../../../packages/database/hooks/organization-funds").useOrganizationFundsSummary;

  beforeEach(async () => {
    ({ useOrganizationFundsSummary } =
      await import("../../../../packages/database/hooks/organization-funds"));
  });

  it("reads the summary for the period from the caller-token route", async () => {
    const fetchMock = echoFetch((url) => ({
      filters: { dateFrom: url.searchParams.get("dateFrom"), dateTo: null },
      completeness: {
        complete: true,
        donationLimit: 50_000,
        includedGiftCount: 0,
      },
      funds: [],
    }));

    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () =>
        useOrganizationFundsSummary({ dateFrom: "2026-01-01", dateTo: null }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.summary).not.toBeNull());
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), "http://x");
    expect(url.pathname).toBe("/api/admin/organization-funds/summary");
    expect(url.searchParams.get("dateFrom")).toBe("2026-01-01");
    expect(url.searchParams.has("dateTo")).toBe(false);
  });

  it("asks nothing while it is not enabled", async () => {
    const fetchMock = echoFetch(() => ({ funds: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () =>
        useOrganizationFundsSummary(
          { dateFrom: null, dateTo: null },
          { enabled: false },
        ),
      { wrapper: Wrapper },
    );

    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.summary).toBeNull();
  });

  it("reports a refusal as an error, never as an empty list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 403,
        json: async () => ({ error: "Forbidden: requires admin.reports.view" }),
      })),
    );

    const { result } = renderHook(
      () => useOrganizationFundsSummary({ dateFrom: null, dateTo: null }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.summary).toBeNull();
  });
});

describe("AL-2681 WP8d PR 2: useOrganizationFundGifts", () => {
  let useOrganizationFundGifts: typeof import("../../../../packages/database/hooks/organization-funds").useOrganizationFundGifts;

  beforeEach(async () => {
    ({ useOrganizationFundGifts } =
      await import("../../../../packages/database/hooks/organization-funds"));
  });

  const giftsBody = (fundId: string | null) => ({
    fund: fundId
      ? {
          id: fundId,
          name: "General Fund",
          restrictionClass: "unrestricted",
          isActive: true,
        }
      : null,
    donationIds: ["d-1"],
    giftCount: 1,
    netGivingCents: 100,
    currencies: ["usd"],
    completeness: {
      complete: true,
      donationLimit: 50_000,
      includedGiftCount: 1,
    },
  });

  it("asks for one fund's gifts by id", async () => {
    const fetchMock = echoFetch((url) =>
      giftsBody(url.searchParams.get("fundId")),
    );

    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () => useOrganizationFundGifts({ fundId: "fund-1" }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.gifts).not.toBeNull());
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), "http://x");
    expect(url.pathname).toBe("/api/admin/organization-funds/gifts");
    expect(url.searchParams.get("fundId")).toBe("fund-1");
    expect(result.current.gifts?.fund?.id).toBe("fund-1");
  });

  it("asks for every organization fund's gifts with no fund id", async () => {
    const fetchMock = echoFetch(() => giftsBody(null));
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () => useOrganizationFundGifts({ fundId: null }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.gifts).not.toBeNull());
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), "http://x");
    expect(url.search).toBe("");
  });

  it("asks nothing without a fund filter", async () => {
    const fetchMock = echoFetch(() => giftsBody(null));
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useOrganizationFundGifts(null), {
      wrapper: Wrapper,
    });

    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.gifts).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  it("keeps the refusal's status, so a 404 is never read as an empty fund", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 404,
        json: async () => ({ error: "Organization fund not found." }),
      })),
    );

    const { result } = renderHook(
      () => useOrganizationFundGifts({ fundId: "fund-x" }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.gifts).toBeNull();
    expect(result.current.errorStatus).toBe(404);
  });
});

describe("the organization funds read models", () => {
  const completeness = {
    complete: false,
    donationLimit: 12,
    includedGiftCount: 12,
    cursor: "older",
  };

  const period = { dateFrom: null, dateTo: "2026-02-28" };

  it("preserves unknown amounts, signed totals, extra fields and the exact period key", async () => {
    const { useOrganizationFundsSummary } =
      await import("../../../../packages/database/hooks/organization-funds");

    const fund = {
      id: "f1",
      name: "Housing",
      restrictionClass: "purpose_restricted",
      publicVisibility: "direct_link_only",
      shortcutRank: null,
      netGivingCents: -125,
      currencies: ["usd"],
      giftCount: 1,
      donorCount: 0,
      awaitingReview: {
        giftCount: 2,
        amountCents: null,
        currencies: ["usd", "cad"],
        reviewed: false,
      },
    };

    const payload = {
      requestId: "req-1",
      filters: period,
      completeness,
      funds: [
        fund,
        { ...fund, id: "f2", netGivingCents: 0 },
        { ...fund, id: "f3", netGivingCents: null },
      ],
      future: true,
    };

    const send = vi.fn(async (_path: string, _init: RequestInit) =>
      Response.json(payload),
    );

    vi.stubGlobal("fetch", send);
    const input = { dateTo: period.dateTo, ignored: "other", dateFrom: null };

    const { result } = renderHook(() => useOrganizationFundsSummary(input), {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(result.current.summary).toStrictEqual(payload));
    expect(send.mock.calls[0]?.[0]).toBe(
      "/api/admin/organization-funds/summary?dateTo=2026-02-28",
    );
    expect(send.mock.calls[0]?.[1].signal).toBeInstanceOf(AbortSignal);
    expect(
      getQueryClient()
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    ).toEqual([["admin", "organization-funds", "summary", period]]);
  });

  it("keeps an incomplete multi-currency gift list and the caller's fund selection", async () => {
    const { useOrganizationFundGifts } =
      await import("../../../../packages/database/hooks/organization-funds");

    const payload = {
      fund: null,
      donationIds: ["d2", "d1"],
      giftCount: 2,
      netGivingCents: null,
      currencies: ["cad", "usd"],
      completeness,
      requestId: "req-2",
      source: "posted",
    };

    vi.stubGlobal("fetch", async () => Response.json(payload));

    const { result } = renderHook(
      () => useOrganizationFundGifts({ fundId: null }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.gifts).toStrictEqual(payload));
    expect(
      getQueryClient().getQueryData([
        "admin",
        "organization-funds",
        "gifts",
        "all",
      ]),
    ).toStrictEqual(payload);
  });
});

test("does not cache text as a fund's amount in cents", async () => {
  const { useOrganizationFundsSummary } =
    await import("../../../../packages/database/hooks/organization-funds");

  const key = ["admin", "organization-funds", "summary"];
  const client = getQueryClient();
  const previous = client.getQueryDefaults(key);
  client.setQueryDefaults(key, { retry: false });
  const period = { dateFrom: null, dateTo: null };

  const fund = {
    id: "f",
    name: "Fund",
    restrictionClass: "unrestricted",
    publicVisibility: "listed",
    shortcutRank: 0,
    netGivingCents: "100",
    currencies: ["usd"],
    giftCount: 1,
    donorCount: 1,
    awaitingReview: { giftCount: 0, amountCents: 0, currencies: [] },
  };

  vi.stubGlobal("fetch", async () =>
    Response.json({
      filters: period,
      funds: [fund],
      completeness: {
        complete: true,
        donationLimit: null,
        includedGiftCount: 1,
      },
    }),
  );

  const { result } = renderHook(() => useOrganizationFundsSummary(period), {
    wrapper: Wrapper,
  });

  try {
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.summary).toBeNull();
  } finally {
    client.setQueryDefaults(key, previous);
  }
});
