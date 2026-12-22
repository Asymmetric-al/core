import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

import type { Json } from "@asym/database/types";
import { assert, describe, expect, it } from "vitest";

import {
  countWorkflowNotifications,
  evaluateWorkflowNotification,
} from "../../../../../packages/api/src/workflows/notification-policy";
import { summarizeWorkflowRuns } from "../../../../../packages/api/src/workflows/summaries";
import { strictReadFetch } from "../admin/organization-funds-fixture";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT_ID = "22222222-2222-4222-8222-222222222222";

function ledgerRow(overrides: Record<string, Json> = {}) {
  return {
    id: "req-1",
    tenant_id: TENANT_ID,
    product_area: "donations",
    workflow_name: "donations/saga.recovery.requested",
    subject_type: "donation_saga_outbox",
    subject_id: "outbox-1",
    idempotency_key: "k-1",
    schema_version: 1,
    status: "dispatched",
    dispatch_attempts: 1,
    next_attempt_at: "2026-06-11T00:00:00.000Z",
    last_error_code: null,
    // Deliberately hostile content: must never surface in summaries.
    last_error_message: "secret sk_live_123 https://signed.example/url",
    event_ids: ["evt-1"],
    context: {},
    dispatched_at: "2026-06-11T00:00:01.000Z",
    dead_letter_at: null,
    created_at: "2026-06-11T00:00:00.000Z",
    updated_at: "2026-06-11T00:00:01.000Z",
    ...overrides,
  };
}

function createSummariesClientMock(options: {
  ledgerRows: unknown[];
  sagaRows?: unknown[];
  inboundRows?: unknown[];
  reviewRows?: unknown[];
  errorTable?: string;
}) {
  const tenantFilters: { table: string; tenantId: unknown }[] = [];

  const resolveTableData = (table: string): unknown[] => {
    if (table === "donation_saga_outbox") {
      return options.sagaRows ?? [];
    }

    if (table === "email_inbound_messages") {
      return options.inboundRows ?? [];
    }

    if (table === "support_inbound_routing_reviews") {
      return options.reviewRows ?? [];
    }

    return [];
  };

  const client = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.replace("/rest/v1/", "");

    for (const tenant of searchParams.getAll("tenant_id")) {
      tenantFilters.push({ table, tenantId: tenant.replace(/^eq\./, "") });
    }

    if (searchParams.has("limit")) {
      return Response.json(
        table === "workflow_dispatch_requests" ? options.ledgerRows : [],
      );
    }

    if (options.errorTable === table) {
      return Response.json(
        { message: "private database details" },
        { status: 400 },
      );
    }

    return Response.json(resolveTableData(table));
  });

  return { client, tenantFilters };
}

describe("workflow run summaries (#298)", () => {
  it.each([
    ["donation_saga_outbox", "donation_saga_outbox"],
    ["stripe_raw_events", "stripe_raw_event"],
    ["email_inbound_messages", "email_inbound_message"],
    ["support_inbound_routing_reviews", "email_inbound_message"],
  ])(
    "rejects a failed %s outcome read instead of claiming processing",
    async (errorTable, subjectType) => {
      const mock = createSummariesClientMock({
        ledgerRows: [ledgerRow({ subject_type: subjectType })],
        errorTable,
      });

      await expect(
        summarizeWorkflowRuns(mock.client, TENANT_ID),
      ).rejects.toThrow(`workflow_summaries_failed: ${errorTable}`);
    },
  );

  it("normalizes PostgreSQL dates and preserves PostgREST timestamp precision", async () => {
    const mock = createSummariesClientMock({
      ledgerRows: [
        {
          ...ledgerRow(),
          created_at: new Date("2026-06-10T19:00:00.123-05:00"),
          dispatched_at: new Date("2026-06-11T00:00:01.456Z"),
        },
        ledgerRow({
          id: "req-2",
          status: "pending",
          created_at: "2026-06-11T00:00:02.123456+00:00",
          dispatched_at: null,
        }),
      ],
    });

    await expect(
      summarizeWorkflowRuns(mock.client, TENANT_ID),
    ).resolves.toMatchObject([
      {
        createdAt: "2026-06-11T00:00:00.123Z",
        dispatchedAt: "2026-06-11T00:00:01.456Z",
      },
      { createdAt: "2026-06-11T00:00:02.123456+00:00", dispatchedAt: null },
    ]);
  });

  it("projects ledger and product state into staff-facing summary states", async () => {
    const mock = createSummariesClientMock({
      ledgerRows: [
        ledgerRow(),
        ledgerRow({ id: "req-2", status: "failed", subject_id: "outbox-2" }),
        ledgerRow({ id: "req-3", status: "pending", subject_id: "outbox-3" }),
        ledgerRow({
          id: "req-4",
          status: "dead_letter",
          subject_id: "outbox-4",
        }),
      ],
      sagaRows: [{ id: "outbox-1", status: "completed" }],
    });

    const summaries = await summarizeWorkflowRuns(mock.client, TENANT_ID);

    expect(summaries.map((summary) => summary.state)).toEqual([
      "completed",
      "retrying",
      "dispatching",
      "dead_letter",
    ]);
    expect(summaries[0]).toMatchObject({
      dispatchRequestId: "req-1",
      subjectType: "donation_saga_outbox",
      subjectId: "outbox-1",
    });
  });

  it("excludes secrets, raw payloads, step logs, and provider internals", async () => {
    const mock = createSummariesClientMock({
      ledgerRows: [
        ledgerRow({
          status: "failed",
          last_error_code: "workflow_dispatch_failed",
        }),
      ],
    });

    const summaries = await summarizeWorkflowRuns(mock.client, TENANT_ID);
    const serialized = JSON.stringify(summaries);

    expect(serialized).not.toMatch(
      /sk_live|signed\.example|last_error_message/,
    );
    expect(serialized).not.toMatch(/raw_payload|parsed_text|step|stack/i);
    const summary1 = summaries[0];
    assert.isDefined(summary1);
    expect(Object.keys(summary1).sort()).toEqual(
      [
        "attempts",
        "createdAt",
        "dispatchRequestId",
        "dispatchedAt",
        "lastErrorCode",
        "productArea",
        "state",
        "subjectId",
        "subjectType",
        "workflowName",
      ].sort(),
    );
  });

  it.each(["dispatched", "pending", "failed"])(
    "projects routing failure for its matching %s handoff",
    async (status) => {
      const mock = createSummariesClientMock({
        ledgerRows: ["current", "previous"].map((id) =>
          ledgerRow({
            id,
            status: id === "current" ? status : "dispatched",
            product_area: "email",
            workflow_name: "email/inbound-email.process.requested",
            subject_type: "email_inbound_message",
            subject_id: "email-1",
          }),
        ),
        inboundRows: [
          {
            id: "email-1",
            body_retrieval_status: "available",
            support_message_id: null,
            routing_failure_dispatch_id: "current",
          },
        ],
      });

      await expect(
        summarizeWorkflowRuns(mock.client, TENANT_ID),
      ).resolves.toMatchObject([
        { state: "failed", lastErrorCode: "inbound_routing_failed" },
        { state: "processing", lastErrorCode: null },
      ]);
    },
  );

  it.each(["completed", "action_required"])(
    "prioritizes %s over an earlier failure during handoff",
    async (state) => {
      const mock = createSummariesClientMock({
        ledgerRows: [
          ledgerRow({
            id: "current",
            product_area: "email",
            workflow_name: "email/inbound-email.process.requested",
            subject_type: "email_inbound_message",
            subject_id: "email-1",
            status: "pending",
          }),
        ],
        inboundRows: [
          {
            id: "email-1",
            body_retrieval_status: "available",
            support_message_id: state === "completed" ? "message" : null,
            routing_failure_dispatch_id: "current",
          },
        ],
        reviewRows: [{ inbound_email_id: "email-1" }],
      });

      await expect(
        summarizeWorkflowRuns(mock.client, TENANT_ID),
      ).resolves.toMatchObject([{ state, lastErrorCode: null }]);
    },
  );

  it("marks review-held inbound email as action_required, not routine progress", async () => {
    const mock = createSummariesClientMock({
      ledgerRows: [
        ledgerRow({
          id: "req-9",
          product_area: "email",
          workflow_name: "email/inbound-email.process.requested",
          subject_type: "email_inbound_message",
          subject_id: "email-1",
          status: "dispatched",
        }),
      ],
      inboundRows: [
        {
          id: "email-1",
          body_retrieval_status: "available",
          support_message_id: null,
        },
      ],
      reviewRows: [{ inbound_email_id: "email-1" }],
    });

    const summaries = await summarizeWorkflowRuns(mock.client, TENANT_ID);

    expect(summaries[0]?.state).toBe("action_required");
  });

  it("scopes every query to the tenant", async () => {
    const mock = createSummariesClientMock({
      ledgerRows: [ledgerRow()],
      sagaRows: [{ id: "outbox-1", status: "completed" }],
    });

    await summarizeWorkflowRuns(mock.client, TENANT_ID);

    expect(mock.tenantFilters.length).toBeGreaterThanOrEqual(2);

    for (const filter of mock.tenantFilters) {
      expect(filter.tenantId).toBe(TENANT_ID);
    }
  });

  it("never reports another organization's Stripe event outcome", async () => {
    const client = createFakeSupabaseClient(
      strictReadFetch({
        workflow_dispatch_requests: ["event-own", "event-other"].map((id) =>
          ledgerRow({
            id: `req-${id}`,
            subject_type: "stripe_raw_event",
            subject_id: id,
          }),
        ),
        stripe_raw_events: [
          {
            tenant_id: TENANT_ID,
            id: "event-own",
            processing_status: "failed",
          },
          {
            tenant_id: OTHER_TENANT_ID,
            id: "event-other",
            processing_status: "dead_letter",
          },
        ],
      }),
    );

    await expect(
      summarizeWorkflowRuns(client, TENANT_ID),
    ).resolves.toMatchObject([
      { subjectId: "event-own", state: "retrying" },
      { subjectId: "event-other", state: "processing" },
    ]);
  });

  it("never holds an email for another organization's routing review", async () => {
    const client = createFakeSupabaseClient(
      strictReadFetch({
        workflow_dispatch_requests: ["email-own", "email-other"].map((id) =>
          ledgerRow({
            id: `req-${id}`,
            workflow_name: "email/inbound-email.process.requested",
            subject_type: "email_inbound_message",
            subject_id: id,
          }),
        ),
        email_inbound_messages: ["email-own", "email-other"].map((id) => ({
          tenant_id: TENANT_ID,
          id,
          body_retrieval_status: "available",
          support_message_id: null,
          routing_failure_dispatch_id: null,
        })),
        support_inbound_routing_reviews: [
          {
            tenant_id: TENANT_ID,
            inbound_email_id: "email-own",
            status: "pending",
          },
          {
            tenant_id: OTHER_TENANT_ID,
            inbound_email_id: "email-other",
            status: "pending",
          },
        ],
      }),
    );

    await expect(
      summarizeWorkflowRuns(client, TENANT_ID),
    ).resolves.toMatchObject([
      { subjectId: "email-own", state: "action_required" },
      { subjectId: "email-other", state: "processing" },
    ]);
  });
});

describe("workflow notification policy (#298)", () => {
  it("treats dead-letter work as urgent everywhere (stuck infrastructure)", () => {
    const decision = evaluateWorkflowNotification({
      productArea: "email",
      state: "dead_letter",
    });

    expect(decision.level).toBe("urgent");
  });

  it("keeps review-held email visible, not urgent: staff can't route it", () => {
    // No staff screen routes a held email; only an administrator can, so
    // counting it as urgent staff work would ask staff for the impossible.
    const decision = evaluateWorkflowNotification({
      productArea: "email",
      state: "action_required",
    });

    expect(decision.level).toBe("visible");
    expect(decision.reason).toMatch(/administrator/i);
    expect(decision.reason).not.toMatch(/staff action/i);
  });

  it("leaves review-held email out of the urgent count", () => {
    const counts = countWorkflowNotifications(
      (
        [
          { productArea: "email", state: "action_required" },
          { productArea: "email", state: "dead_letter" },
        ] as const
      ).map((input) => evaluateWorkflowNotification(input)),
    );

    expect(counts).toEqual({ urgent: 1, visible: 1 });
  });

  it("treats failed money workflows as urgent (donor trust, money integrity)", () => {
    expect(
      evaluateWorkflowNotification({
        productArea: "donations",
        state: "failed",
      }).level,
    ).toBe("urgent");
    expect(
      evaluateWorkflowNotification({
        productArea: "giving",
        state: "failed",
      }).level,
    ).toBe("urgent");
  });

  it("keeps routine retryable failures visible, not urgent", () => {
    const decision = evaluateWorkflowNotification({
      productArea: "donations",
      state: "retrying",
    });

    expect(decision.level).toBe("visible");
  });

  it("lets tenant overrides adjust behavior without making defaults noisy", () => {
    const escalated = evaluateWorkflowNotification(
      { productArea: "email", state: "retrying" },
      { urgentOnRetry: ["email"] },
    );

    expect(escalated.level).toBe("urgent");

    const muted = evaluateWorkflowNotification(
      { productArea: "donations", state: "failed" },
      { muteFailed: ["donations"] },
    );

    expect(muted.level).toBe("visible");

    // Untouched areas keep the quiet defaults.
    const untouched = evaluateWorkflowNotification(
      { productArea: "email", state: "retrying" },
      { muteFailed: ["donations"] },
    );

    expect(untouched.level).toBe("visible");
  });

  it("counts urgent and visible items for the Mission Control header", () => {
    const counts = countWorkflowNotifications(
      (
        [
          { productArea: "donations", state: "failed" },
          { productArea: "email", state: "retrying" },
          { productArea: "email", state: "completed" },
        ] as const
      ).map((input) => evaluateWorkflowNotification(input)),
    );

    expect(counts).toEqual({ urgent: 1, visible: 2 });
  });
});
