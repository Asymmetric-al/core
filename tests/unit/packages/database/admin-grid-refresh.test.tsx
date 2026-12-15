// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAdminContributionsInfiniteGrid } from "../../../../packages/database/hooks/admin-contributions-infinite";
import { useAdminCrmRecordsInfiniteGrid } from "../../../../packages/database/hooks/admin-crm-infinite";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

import type { ReactNode } from "react";

const SUMMARY = {
  totalReceived: 0,
  successfulCount: 0,
  pendingAmount: 0,
  pendingCount: 0,
  averageGift: 0,
  recurringCount: 0,
};

const requested: URL[] = [];

function requestsTo(pathname: string): URL[] {
  return requested.filter((url) => url.pathname === pathname);
}

function Wrapper({ children }: { children: ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

beforeEach(() => {
  getQueryClient().clear();
  requested.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(input, "http://localhost");
      requested.push(url);

      if (url.pathname === "/api/admin/contributions/summary") {
        return Response.json(SUMMARY);
      }

      return Response.json({
        configured: true,
        missing: [],
        mode: "local",
        rows: [],
        hasMore: false,
        nextCursor: null,
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

describe("refreshing an admin grid", () => {
  it("reloads both the contribution rows and the summary", async () => {
    const { result } = renderHook(() => useAdminContributionsInfiniteGrid(), {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(result.current.summary).toEqual(SUMMARY);
    });

    const rowsBefore = requestsTo("/api/admin/contributions").length;
    const summaryBefore = requestsTo("/api/admin/contributions/summary").length;

    await act(async () => {
      await result.current.onRefresh();
    });

    expect(requestsTo("/api/admin/contributions")).toHaveLength(rowsBefore + 1);
    expect(requestsTo("/api/admin/contributions/summary")).toHaveLength(
      summaryBefore + 1,
    );
  });

  it("reloads the CRM records", async () => {
    const { result } = renderHook(() => useAdminCrmRecordsInfiniteGrid(), {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    const before = requestsTo("/api/admin/crm/records").length;

    await act(async () => {
      await result.current.onRefresh();
    });

    expect(requestsTo("/api/admin/crm/records")).toHaveLength(before + 1);
  });
});

describe("the column filters an admin grid sends", () => {
  it("sends the CRM name search, every listed value, and a single portal choice", async () => {
    renderHook(
      () =>
        useAdminCrmRecordsInfiniteGrid({
          initialColumnFilters: [
            { id: "displayName", value: "  Ada  " },
            { id: "recordType", value: ["person", 7] },
            { id: "lifecycleStatus", value: ["active", "lapsed"] },
            { id: "tags", value: ["board"] },
            { id: "portalAccessLabel", value: ["linked"] },
          ],
        }),
      { wrapper: Wrapper },
    );

    await waitFor(() => {
      expect(requestsTo("/api/admin/crm/records")).not.toHaveLength(0);
    });

    const [records] = requestsTo("/api/admin/crm/records");

    expect(records?.searchParams.get("q")).toBe("Ada");
    expect(records?.searchParams.getAll("recordType")).toEqual(["person", "7"]);
    expect(records?.searchParams.getAll("status")).toEqual([
      "active",
      "lapsed",
    ]);
    expect(records?.searchParams.getAll("tag")).toEqual(["board"]);
    expect(records?.searchParams.get("hasPortal")).toBe("true");
  });

  it("ignores a CRM filter of the wrong kind and a portal choice of both", async () => {
    renderHook(
      () =>
        useAdminCrmRecordsInfiniteGrid({
          initialColumnFilters: [
            { id: "displayName", value: ["Ada"] },
            { id: "recordType", value: "person" },
            { id: "portalAccessLabel", value: ["linked", "none"] },
          ],
        }),
      { wrapper: Wrapper },
    );

    await waitFor(() => {
      expect(requestsTo("/api/admin/crm/records")).not.toHaveLength(0);
    });

    const [records] = requestsTo("/api/admin/crm/records");

    expect(records?.searchParams.has("q")).toBe(false);
    expect(records?.searchParams.has("recordType")).toBe(false);
    expect(records?.searchParams.has("hasPortal")).toBe(false);
  });
});
