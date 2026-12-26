// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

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

describe("Mission Control reads", () => {
  it("retains optional activity omissions, null failure times and open automation data", async () => {
    const { useMissionControlAutomations } =
      await import("../../../../packages/database/hooks/mission-control-automations");

    const rule = {
      name: "Follow up",
      mode: "simple",
      trigger: { kind: "contribution_issue_created", source: "legacy" },
      conditions: [{ kind: "always" }],
      actions: [
        {
          kind: "create_task",
          issueType: "receipt_failed",
          details: { urgent: false },
        },
      ],
      runMode: "review_first",
      enabled: false,
    };

    const payload = {
      requestId: "r1",
      automationRules: [
        rule,
        {
          ...rule,
          id: "r",
          activationStatus: "paused",
          runs24h: 0,
          failedRuns24h: 0,
          lastFailureAt: null,
        },
      ],
      summary: {
        totalRules: 2,
        activeRules: 0,
        pausedRules: 1,
        readyRules: 0,
        draftRules: 1,
        invalidRules: 0,
        executions24h: 0,
        failedRuns24h: 0,
        activityLogBacked: true,
        integrationHealthBacked: false,
        source: "log",
      },
    };

    vi.stubGlobal("fetch", async () => Response.json(payload));

    const { result } = renderHook(() => useMissionControlAutomations(), {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(result.current.data).toStrictEqual(payload));
    expect(
      getQueryClient().getQueryData([
        "admin",
        "mission-control",
        "automations",
      ]),
    ).toStrictEqual(payload);
  });

  it("preserves nullable links in both the grouped and flat attention lists", async () => {
    const { useMissionControlNeedsAttention } =
      await import("../../../../packages/database/hooks/mission-control-tasks");

    const item = {
      id: "alert",
      taskId: null,
      issueType: "receipt_failed",
      issueLabel: "Receipt",
      urgency: "high",
      status: "open",
      summary: "Retry",
      contributionId: null,
      donorId: null,
      firstSeenAt: "today",
      lastSeenAt: "today",
      newField: [0],
    };

    const payload = {
      items: [item],
      groups: [
        {
          key: "retry",
          title: "Retry",
          urgency: "high",
          count: 1,
          items: [item],
          extra: true,
        },
      ],
      requestId: "r2",
    };

    vi.stubGlobal("fetch", async () => Response.json(payload));

    const { result } = renderHook(() => useMissionControlNeedsAttention(), {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(result.current.data).toStrictEqual(payload));
    expect(
      getQueryClient().getQueryData([
        "admin",
        "mission-control",
        "needs-attention",
      ]),
    ).toStrictEqual(payload);
  });

  it.each(["refunded", "reversed"])(
    "keeps the server's restricted view and %s state on a CRM record",
    async (paymentStatus) => {
      const { useAdminCrmRecordDetail } =
        await import("../../../../packages/database/hooks/admin-crm-detail");

      const shared = {
        donationId: "d1",
        amountCents: 0,
        currencyCode: "USD",
        giftDate: "2026-01-01",
        donorId: null,
        donorName: "Anonymous",
        designationSummary: {
          fundId: null,
          fundName: "General",
          missionaryId: null,
          missionaryName: null,
          lineCount: 1,
        },
        paymentStatus,
        receiptStatus: "not_sent",
        crmPostStatus: null,
        refundState: "refunded",
        refundedAmountCents: 200,
        correctionState: "applied",
        recurringLinkState: "none",
        receiptSuppressed: true,
        amountNetOfRefunds: true,
      };

      const payload = {
        requestId: "r3",
        donor: {
          id: "donor",
          name: null,
          title: null,
          email: null,
          phone: null,
          organization: null,
          location: null,
          status: null,
          type: null,
          profileId: null,
          notesPreview: null,
          tags: [],
          avatarUrl: null,
          createdAt: null,
          updatedAt: null,
        },
        giftHistory: [
          {
            shared,
            id: "g",
            donationId: "d1",
            stagedGiftId: null,
            amountCents: 0,
            currencyCode: "USD",
            giftDate: null,
            paymentStatus: null,
            receiptStatus: null,
            crmPostStatus: null,
            twentyRecordId: null,
            fundId: null,
            fundName: null,
            missionaryId: null,
            missionaryName: null,
            inlineActions: {
              nextBestActionType: null,
              entries: [
                {
                  actionType: "refund",
                  available: false,
                  blockedReason: "Refunded",
                  nextStep: null,
                  riskLevel: "high",
                },
              ],
            },
          },
        ],
        giftHistoryTruncated: true,
        timelineActivityTruncated: false,
        timelineCommunicationTruncated: false,
        timeline: [
          {
            id: "t",
            kind: "gift",
            occurredAt: "2026-01-01",
            title: "Refund",
            description: null,
            amountCents: 0,
            currencyCode: null,
            paymentStatus,
            source: "platform",
            visibility: "restricted",
          },
        ],
        duplicateWarnings: [
          {
            id: "w",
            candidateId: null,
            candidateLabel: null,
            confidence: null,
            score: null,
            reason: "duplicate",
          },
        ],
        support: {
          lifetimeGivingCents: -200,
          lastGiftAt: null,
          activeRecurringCommitments: 0,
          lapsedCommitments: 0,
          atRiskCommitments: 0,
          byFund: [],
          byMissionary: [],
        },
        privacy: {
          roleGate: "staff",
          restrictedNotesVisible: false,
          missionaryContactDataExposed: false,
          source: "staff",
        },
        reconciliation: {
          crmWriteMode: "disabled",
          platformPaymentTruth: true,
        },
      };

      vi.stubGlobal("fetch", async () => Response.json(payload));

      const { result } = renderHook(() => useAdminCrmRecordDetail("donor"), {
        wrapper: Wrapper,
      });

      await waitFor(() => expect(result.current.data).toStrictEqual(payload));
      expect(
        getQueryClient().getQueryData([
          "admin",
          "crm",
          "records",
          "detail",
          "donor",
        ]),
      ).toStrictEqual(payload);
    },
  );

  it("does not retry a forbidden record or turn it into a successful read", async () => {
    const { useAdminCrmRecordDetail } =
      await import("../../../../packages/database/hooks/admin-crm-detail");

    const send = vi.fn(async () =>
      Response.json({ error: "Wrong organization" }, { status: 403 }),
    );

    vi.stubGlobal("fetch", send);

    const { result } = renderHook(() => useAdminCrmRecordDetail("other"), {
      wrapper: Wrapper,
    });

    await waitFor(() =>
      expect(result.current.error).toMatchObject({
        status: 403,
        message: "Wrong organization",
      }),
    );
    expect(result.current.data).toBeUndefined();
    expect(send).toHaveBeenCalledOnce();
  });
});

test("does not cache a success with invalid Mission Control activity or urgency", async () => {
  const { useMissionControlAutomations } =
    await import("../../../../packages/database/hooks/mission-control-automations");

  const { useMissionControlNeedsAttention } =
    await import("../../../../packages/database/hooks/mission-control-tasks");

  const item = {
    id: "alert",
    taskId: null,
    issueType: "receipt_failed",
    issueLabel: "Receipt",
    urgency: "urgent",
    status: "open",
    summary: "Retry",
    contributionId: null,
    donorId: null,
    firstSeenAt: "today",
    lastSeenAt: "today",
  };

  vi.stubGlobal("fetch", async (path: string) =>
    Response.json(
      path.endsWith("automations")
        ? {
            automationRules: [],
            summary: {
              totalRules: 0,
              activeRules: 0,
              pausedRules: 0,
              readyRules: 0,
              draftRules: 0,
              invalidRules: 0,
              executions24h: 0,
              failedRuns24h: "0",
              activityLogBacked: true,
              integrationHealthBacked: false,
            },
          }
        : { items: [item], groups: [] },
    ),
  );

  const { result } = renderHook(
    () => ({
      tasks: useMissionControlNeedsAttention(),
      automations: useMissionControlAutomations(),
    }),
    { wrapper: Wrapper },
  );

  await waitFor(() =>
    expect([
      result.current.tasks.isError,
      result.current.automations.isError,
    ]).toEqual([true, true]),
  );
  expect(result.current.tasks.data).toBeUndefined();
  expect(result.current.automations.data).toBeUndefined();
});
