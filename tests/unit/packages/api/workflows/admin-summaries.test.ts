import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import type { OperationContext } from "../../../../../packages/api/src/shared/with-operation";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";
import { workflowSummariesAnswerSchema } from "../../../../../packages/api/src/admin/workflows/summaries-answers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { GET } from "../../../../../apps/admin/app/api/admin/workflows/summaries/route";
import { readWorkflowSummaries } from "../../../../../packages/api/src/admin/workflows/summaries";
import {
  administrator,
  callerFetch,
  callerHeaders,
  strictReadFetch,
} from "../admin/organization-funds-fixture";
import type { Caller } from "../admin/organization-funds-fixture";

const rows = [
  {
    dispatch_request_id: "dispatch-1",
    product_area: "giving",
    workflow_name: "receipt",
    subject_type: "donation",
    subject_id: "donation-1",
    state: "failed",
    attempts: 3,
    last_error_code: "provider_down",
    created_at: "2026-12-01T00:00:00.000Z",
    dispatched_at: null,
  },
];

function summaries(sessionClient: OperationContext["sessionClient"]) {
  const request = new NextRequest(
    "https://admin.example.test/api/workflows/summaries",
  );

  const auth: OperationContext["auth"] = {
    tenantId: "tenant-1",
    userId: "user-1",
    profileId: "profile-1",
    email: null,
    isAuthenticated: true,
    role: "admin",
    memberships: membershipsForRole("admin", "tenant-1"),
  };

  return readWorkflowSummaries({
    sessionClient,
    auth,
    request,
    requestId: "req-1",
    audit: createAuditLogger(auth, request),
    isPlatformOperator: async () => false,
  });
}

function summaryReadFetch(
  ...args: Parameters<typeof strictReadFetch>
): typeof fetch {
  const [tables, select, rpc] = args;

  const email = z.object({ inboundEmailId: z.string() });

  const audits = tables.support_audit_log?.map((row, index) => ({
    ...row,
    id: `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, "0")}`,
    inbound_email_id:
      email.safeParse(row.metadata).data?.inboundEmailId ?? null,
  }));

  const read = strictReadFetch(
    { ...tables, support_audit_log: audits ?? [] },
    select,
    rpc,
  );

  return (input, init) => {
    const url = postgrestRequestUrl(input);

    if (url.pathname === "/rest/v1/support_audit_log") {
      const path = "metadata->>inboundEmailId";
      const filter = url.searchParams.get(path);

      if (!filter?.startsWith("in.(") || !url.searchParams.has("created_at")) {
        throw new Error(
          "Expected an email and time bound on the routing audit",
        );
      }

      url.searchParams.delete(path);
      url.searchParams.set("inbound_email_id", filter);
    }

    if (
      url.pathname === "/rest/v1/support_audit_log" ||
      url.pathname === "/rest/v1/support_messages"
    ) {
      url.searchParams.set(
        "limit",
        String(Math.min(1000, Number(url.searchParams.get("limit") ?? 1000))),
      );
    }

    return read(url, init);
  };
}

describe("workflow summary notification overrides", () => {
  const at = (hour: number) => `2026-12-02T0${hour}:00:00.000Z`;
  const messageEmail = "11111111-1111-4111-8111-111111111111";
  const otherEmail = "22222222-2222-4222-8222-222222222222";
  const firstId = "00000000-0000-4000-8000-000000000001";
  const retryId = "00000000-0000-4000-8000-000000000002";
  const laterId = "00000000-0000-4000-8000-000000000003";
  const otherRunId = "00000000-0000-4000-8000-000000000004";

  function auditRow(
    verb: string,
    dispatchRequestId: string,
    fields: JsonObject = {},
  ) {
    return {
      tenant_id: "tenant-1",
      conversation_id: null,
      verb,
      created_at: at(3),
      metadata: { inboundEmailId: messageEmail, dispatchRequestId, ...fields },
    };
  }

  function witness(
    dispatchId: string,
    outcome: "completed" | "action_required",
  ) {
    return auditRow(
      "inbound_routing_settled",
      dispatchId,
      outcome === "completed"
        ? { outcome, supportMessageId: "message-1" }
        : { outcome, routingReviewId: "review-1" },
    );
  }

  it("shows routing failure only on the matching unfinished dispatch in the caller's tenant", async () => {
    const inboundId = "11111111-1111-4111-8111-111111111111";
    const foreignId = "22222222-2222-4222-8222-222222222222";

    const email = {
      ...rows[0],
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      subject_id: inboundId,
      state: "processing",
      last_error_code: null,
    };

    const client = createFakeSupabaseClient(
      summaryReadFetch(
        {
          workflow_notification_policies: [],
          support_inbound_routing_reviews: [],
          support_audit_log: [],
          support_messages: [],
          email_inbound_messages: [
            {
              tenant_id: "tenant-1",
              id: inboundId,
              routing_failure_dispatch_id: "current",
              support_message_id: null,
            },
            {
              tenant_id: "tenant-2",
              id: foreignId,
              routing_failure_dispatch_id: "other",
              support_message_id: null,
            },
          ],
        },
        undefined,
        async () =>
          Response.json([
            { ...email, dispatch_request_id: "current" },
            { ...email, dispatch_request_id: "earlier" },
            { ...email, dispatch_request_id: "other", subject_id: foreignId },
            { ...email, dispatch_request_id: "current", state: "completed" },
            { ...email, dispatch_request_id: "current", state: "dispatching" },
            { ...email, dispatch_request_id: "current", state: "retrying" },
            {
              ...email,
              dispatch_request_id: "current",
              state: "action_required",
            },
          ]),
      ),
    );

    const response = await summaries(client);
    const body = workflowSummariesAnswerSchema.parse(await response.json());
    expect(body.summaries).toMatchObject([
      {
        state: "failed",
        lastErrorCode: "inbound_routing_failed",
        notification: { level: "visible" },
      },
      { state: "processing", lastErrorCode: null },
      { state: "processing", lastErrorCode: null },
      { state: "unconfirmed", lastErrorCode: null },
      { state: "failed", lastErrorCode: "inbound_routing_failed" },
      { state: "failed", lastErrorCode: "inbound_routing_failed" },
      { state: "unconfirmed", lastErrorCode: null },
    ]);
  });

  it("keeps the stored result of an email over an earlier routing failure of the same dispatch", async () => {
    const delivered = "11111111-1111-4111-8111-111111111111";
    const held = "22222222-2222-4222-8222-222222222222";
    const released = "33333333-3333-4333-8333-333333333333";

    const dispatchId = (id: string) =>
      `00000000-0000-4000-8000-${id.slice(-12)}`;

    const review = (
      tenant_id: string,
      inbound_email_id: string,
      status: string,
    ) => ({
      tenant_id,
      id: `review-${inbound_email_id}`,
      inbound_email_id,
      status,
      created_at: "2026-12-01T00:00:00.000Z",
    });

    const client = createFakeSupabaseClient(
      summaryReadFetch(
        {
          workflow_notification_policies: [],
          support_inbound_routing_reviews: [
            review("tenant-1", delivered, "pending"),
            review("tenant-1", held, "pending"),
            review("tenant-1", released, "resolved"),
            review("tenant-2", released, "pending"),
          ],
          support_audit_log: [
            auditRow("inbound_routing_settled", dispatchId(delivered), {
              inboundEmailId: delivered,
              outcome: "completed",
              supportMessageId: "message-1",
            }),
            auditRow("inbound_routing_settled", dispatchId(held), {
              inboundEmailId: held,
              outcome: "action_required",
              routingReviewId: `review-${held}`,
            }),
          ],
          support_messages: [
            {
              tenant_id: "tenant-1",
              id: "message-1",
              inbound_email_id: delivered,
            },
          ],
          email_inbound_messages: [delivered, held, released].map((id) => ({
            tenant_id: "tenant-1",
            id,
            routing_failure_dispatch_id: dispatchId(id),
            support_message_id: id === delivered ? "message-1" : null,
          })),
        },
        undefined,
        async () =>
          Response.json(
            [delivered, held, released].map((id) => ({
              ...rows[0],
              dispatch_request_id: dispatchId(id),
              product_area: "email",
              workflow_name: "email/inbound-email.process.requested",
              subject_type: "email_inbound_message",
              subject_id: id,
              state: "processing",
              last_error_code: null,
            })),
          ),
      ),
    );

    const response = await summaries(client);
    const body = workflowSummariesAnswerSchema.parse(await response.json());

    expect(body.summaries).toMatchObject([
      { subjectId: delivered, state: "completed", lastErrorCode: null },
      { subjectId: held, state: "action_required", lastErrorCode: null },
      {
        subjectId: released,
        state: "failed",
        lastErrorCode: "inbound_routing_failed",
      },
    ]);
  });

  it.each([
    "email_inbound_messages",
    "support_inbound_routing_reviews",
    "support_audit_log",
    "support_messages",
  ])(
    "rejects a failed %s read instead of showing the email as processing",
    async (table) => {
      const client = createFakeSupabaseClient(async (input) => {
        const { pathname } = postgrestRequestUrl(input);

        if (pathname === `/rest/v1/${table}`) {
          return Response.json(
            { message: "private database details" },
            { status: 400 },
          );
        }

        if (pathname === "/rest/v1/email_inbound_messages") {
          return Response.json([
            { id: messageEmail, support_message_id: "message-1" },
          ]);
        }

        return Response.json(
          pathname === "/rest/v1/rpc/admin_workflow_run_summaries"
            ? [
                {
                  ...rows[0],
                  product_area: "email",
                  workflow_name: "email/inbound-email.process.requested",
                  subject_type: "email_inbound_message",
                  subject_id: "11111111-1111-4111-8111-111111111111",
                  state: "processing",
                },
              ]
            : [],
        );
      });

      await expect(summaries(client)).rejects.toThrow(
        new Error(`workflow_summaries_failed: ${table}`),
      );
    },
  );

  it("keeps each routing failure after a retry even when late callbacks fill an audit page", async () => {
    const inboundId = "11111111-1111-4111-8111-111111111111";
    const otherId = "33333333-3333-4333-8333-333333333333";

    const email = {
      ...rows[0],
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      subject_id: inboundId,
      state: "processing",
      last_error_code: null,
      created_at: "2026-12-02T00:00:00.000Z",
    };

    const audit = (
      dispatchRequestId: string,
      overrides: {
        tenant_id?: string;
        conversation_id?: string;
        verb?: string;
        created_at?: string;
        metadata?: { inboundEmailId: string; dispatchRequestId: string };
      } = {},
    ) => ({
      tenant_id: "tenant-1",
      conversation_id: null,
      verb: "inbound_routing_failed",
      created_at: "2026-12-03T00:00:00.000Z",
      metadata: { inboundEmailId: inboundId, dispatchRequestId },
      ...overrides,
    });

    const client = createFakeSupabaseClient(
      summaryReadFetch(
        {
          workflow_notification_policies: [],
          support_inbound_routing_reviews: [
            {
              tenant_id: "tenant-1",
              inbound_email_id: inboundId,
              status: "pending",
              created_at: "2026-12-02T00:00:00.002Z",
            },
          ],
          email_inbound_messages: [
            {
              tenant_id: "tenant-1",
              id: inboundId,
              routing_failure_dispatch_id: null,
              support_message_id: "message-1",
            },
            {
              tenant_id: "tenant-1",
              id: otherId,
              routing_failure_dispatch_id: null,
              support_message_id: null,
            },
          ],
          support_messages: [
            {
              tenant_id: "tenant-1",
              id: "message-1",
              inbound_email_id: inboundId,
              created_at: "2026-12-02T00:00:00.002Z",
            },
          ],
          support_audit_log: [
            ...Array.from({ length: 1000 }, (_, i) =>
              audit(`old-${i}`, {
                metadata: {
                  inboundEmailId: `older-mail-${i}`,
                  dispatchRequestId: `old-${i}`,
                },
              }),
            ),
            ...Array.from({ length: 1001 }, (_, i) => audit(`same-email-${i}`)),
            audit("first"),
            audit("second", { created_at: email.created_at }),
            audit("foreign", { tenant_id: "tenant-2" }),
            audit("threaded", { conversation_id: "conversation-1" }),
            audit("retried", { verb: "inbound_routing_retry_requested" }),
            audit("stale", { created_at: "2026-11-30T00:00:00.000Z" }),
            audit("moved", {
              metadata: { inboundEmailId: otherId, dispatchRequestId: "moved" },
            }),
            audit("stopped"),
            audit("reviewed"),
            witness(laterId, "completed"),
          ],
        },
        undefined,
        async () =>
          Response.json([
            {
              ...email,
              dispatch_request_id: "first",
              state: "completed",
              created_at: "2026-12-02T00:00:00.001Z",
            },
            { ...email, dispatch_request_id: "second" },
            {
              ...email,
              dispatch_request_id: laterId,
              state: "completed",
              created_at: "2026-12-02T00:00:00.002Z",
            },
            { ...email, dispatch_request_id: "foreign" },
            { ...email, dispatch_request_id: "threaded" },
            { ...email, dispatch_request_id: "retried" },
            { ...email, dispatch_request_id: "stale" },
            { ...email, dispatch_request_id: "moved" },
            { ...email, dispatch_request_id: "stopped", state: "dead_letter" },
            {
              ...email,
              dispatch_request_id: "reviewed",
              state: "action_required",
            },
          ]),
      ),
    );

    const response = await summaries(client);
    const body = workflowSummariesAnswerSchema.parse(await response.json());
    expect(
      body.summaries.map((row) => [
        row.dispatchRequestId,
        row.state,
        row.lastErrorCode,
      ]),
    ).toEqual([
      ["first", "failed", "inbound_routing_failed"],
      ["second", "failed", "inbound_routing_failed"],
      [laterId, "completed", null],
      ["foreign", "processing", null],
      ["threaded", "processing", null],
      ["retried", "processing", null],
      ["stale", "processing", null],
      ["moved", "processing", null],
      ["stopped", "dead_letter", null],
      ["reviewed", "failed", "inbound_routing_failed"],
    ]);
  });

  async function routingHistory({
    state,
    marker,
    history,
    runs = [],
    settled = 3,
    messageSubject = messageEmail,
    oldMessages = [],
  }: {
    state: string;
    marker: string | null;
    history: JsonObject[];
    runs?: readonly (readonly [string, number, string])[];
    settled?: number | null;
    messageSubject?: string;
    oldMessages?: JsonObject[];
  }) {
    const held = state === "action_required";

    const run = (id: string, hour: number, runState: string) => ({
      ...rows[0],
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      subject_id: messageEmail,
      dispatch_request_id: id,
      state: runState,
      attempts: runState === "dispatching" ? 0 : 1,
      last_error_code: null,
      created_at: at(hour),
    });

    const client = createFakeSupabaseClient(
      summaryReadFetch(
        {
          workflow_notification_policies: [],
          support_audit_log: history,
          email_inbound_messages: [
            {
              tenant_id: "tenant-1",
              id: messageEmail,
              routing_failure_dispatch_id: marker,
              support_message_id: held || settled === null ? null : "message-1",
            },
          ],
          support_inbound_routing_reviews:
            held && settled !== null
              ? [
                  {
                    tenant_id: "tenant-1",
                    id: "review-1",
                    inbound_email_id: messageEmail,
                    status: "pending",
                    created_at: at(settled),
                  },
                ]
              : [],
          support_messages: [
            ...oldMessages,
            {
              tenant_id: "tenant-1",
              id: "message-1",
              inbound_email_id: messageSubject,
              created_at: at(settled ?? 0),
              posted_at: at(0),
            },
            {
              tenant_id: "tenant-2",
              id: "message-1",
              inbound_email_id: messageEmail,
              created_at: at(9),
              posted_at: at(9),
            },
          ],
        },
        undefined,
        async () =>
          Response.json([
            ...runs.map(([id, hour, runState]) => run(id, hour, runState)),
            { ...run(otherRunId, 2, "processing"), subject_id: otherEmail },
            run(firstId, 1, state),
          ]),
      ),
    );

    const response = await summaries(client);
    const body = workflowSummariesAnswerSchema.parse(await response.json());

    return new Map(body.summaries.map((row) => [row.dispatchRequestId, row]));
  }

  describe.each(["completed", "action_required"] as const)(
    "when the current email outcome is %s",
    (outcome) => {
      it.each([
        {
          winner: firstId,
          expected: outcome,
          trace: "the original dispatch replayed before the retry was sent",
        },
        {
          winner: retryId,
          expected: "failed",
          trace: "the retry ran without a send receipt",
        },
        {
          winner: null,
          expected: "unconfirmed",
          trace: "the legacy history cannot distinguish those executions",
        },
      ])(
        "shows $expected with a pending attachment retry when $trace",
        async ({ winner, expected }) => {
          const states = await routingHistory({
            marker: firstId,
            runs: [[retryId, 2, "dispatching"]],
            state: outcome,
            history: [
              auditRow("inbound_routing_failed", firstId),
              auditRow("inbound_retry_requested", retryId, {
                kind: "attachments",
              }),
              ...(winner ? [witness(winner, outcome)] : []),
            ],
          });

          expect(states.get(retryId)).toMatchObject({
            state: "dispatching",
            attempts: 0,
            dispatchedAt: null,
            lastErrorCode: null,
          });
          expect(states.get(firstId)).toMatchObject({
            state: expected,
            lastErrorCode:
              expected === "failed" ? "inbound_routing_failed" : null,
            notification: { level: "visible" },
          });
        },
      );

      it("keeps a failed dispatch after an explicit routing handoff before settlement capture", async () => {
        const states = await routingHistory({
          marker: null,
          runs: [[laterId, 2, outcome]],
          state: outcome,
          history: [
            auditRow("inbound_routing_failed", firstId),
            auditRow("inbound_routing_retry_requested", firstId),
          ],
        });

        expect(states.get(firstId)).toMatchObject({
          state: "failed",
          lastErrorCode: "inbound_routing_failed",
        });
        expect(states.get(laterId)?.state).toBe(outcome);
      });

      it("finds the winner even when its dispatch is outside the summary window", async () => {
        const states = await routingHistory({
          marker: firstId,
          state: outcome,
          history: [witness(laterId, outcome)],
        });

        expect(states.get(firstId)?.state).toBe("failed");
      });

      it("does not choose between conflicting records for the same settlement", async () => {
        const states = await routingHistory({
          marker: firstId,
          state: outcome,
          history: [
            witness(firstId, outcome),
            witness(laterId, outcome),
            witness(firstId, outcome),
          ],
        });

        expect(states.get(firstId)).toMatchObject({
          state: "unconfirmed",
          lastErrorCode: null,
          notification: { level: "visible" },
        });
        expect(states.get(firstId)?.notification.reason).toMatch(/which run/i);
      });
    },
  );

  it.each([
    [
      "a foreign tenant",
      { ...witness(firstId, "completed"), tenant_id: "tenant-2" },
    ],
    [
      "a conversation",
      { ...witness(firstId, "completed"), conversation_id: "thread-1" },
    ],
    ["another dispatch subject", witness(otherRunId, "completed")],
    [
      "another email",
      auditRow("inbound_routing_settled", firstId, {
        inboundEmailId: otherEmail,
        outcome: "completed",
        supportMessageId: "message-1",
      }),
    ],
    [
      "another message",
      auditRow("inbound_routing_settled", firstId, {
        outcome: "completed",
        supportMessageId: "message-2",
      }),
    ],
    ["a malformed dispatch", witness("not-a-dispatch", "completed")],
    [
      "a missing message",
      auditRow("inbound_routing_settled", firstId, { outcome: "completed" }),
    ],
    ["the wrong outcome", witness(firstId, "action_required")],
    [
      "a body retry",
      auditRow("inbound_retry_requested", firstId, { kind: "body" }),
    ],
    ["another handoff", auditRow("inbound_routing_retry_requested", laterId)],
  ] as const)("ignores evidence for %s", async (_, evidence) => {
    const states = await routingHistory({
      marker: firstId,
      state: "completed",
      history: [evidence],
    });

    expect(states.get(firstId)?.state).toBe("unconfirmed");
  });

  it("finds the current link even when older duplicate messages fill the response limit", async () => {
    const states = await routingHistory({
      marker: firstId,
      state: "completed",
      history: [witness(firstId, "completed")],
      oldMessages: Array.from({ length: 1000 }, (_, i) => ({
        tenant_id: "tenant-1",
        id: `old-${i}`,
        inbound_email_id: messageEmail,
      })),
    });

    expect(states.get(firstId)?.state).toBe("completed");
  });

  it("requires the linked message to belong to this email in this tenant", async () => {
    const states = await routingHistory({
      marker: firstId,
      state: "completed",
      messageSubject: otherEmail,
      history: [witness(firstId, "completed")],
    });

    expect(states.get(firstId)?.state).toBe("unconfirmed");
  });

  it("does not reuse the witness for an earlier review", async () => {
    const states = await routingHistory({
      marker: firstId,
      state: "action_required",
      history: [
        auditRow("inbound_routing_settled", firstId, {
          outcome: "action_required",
          routingReviewId: "old-review",
        }),
      ],
    });

    expect(states.get(firstId)?.state).toBe("unconfirmed");
  });

  describe.each([
    { evidence: "the email still names it", marker: firstId },
    { evidence: "only the audit log still names it", marker: null },
  ])("when $evidence", ({ marker }) => {
    it.each([
      {
        result: "a later run delivered the email",
        runs: [[laterId, 2, "completed"]],
        state: "completed",
        settled: 3,
        winner: laterId,
        shown: ["failed", "completed"],
      },
      {
        result: "a later run delivered the email before this run left progress",
        runs: [[laterId, 2, "completed"]],
        state: "processing",
        settled: 3,
        winner: laterId,
        shown: ["failed", "completed"],
      },
      {
        result:
          "a later run delivered the email and an attachment retry followed",
        runs: [
          [retryId, 4, "processing"],
          [laterId, 2, "completed"],
        ],
        state: "completed",
        settled: 3,
        winner: laterId,
        shown: ["failed", "processing", "completed"],
      },
      {
        result:
          "a later run delivered the email and then failed on attachments",
        runs: [[laterId, 2, "failed"]],
        state: "completed",
        settled: 3,
        winner: laterId,
        shown: ["failed", "failed"],
      },
      {
        result: "a later run was held for review",
        runs: [[laterId, 2, "action_required"]],
        state: "action_required",
        settled: 3,
        winner: laterId,
        shown: ["failed", "action_required"],
      },
      {
        result: "its own replay delivered the email before an attachment retry",
        runs: [[retryId, 3, "completed"]],
        state: "completed",
        settled: 2,
        winner: firstId,
        shown: ["completed", "completed"],
      },
      {
        result: "its own replay was held for review before an attachment retry",
        runs: [[retryId, 3, "action_required"]],
        state: "action_required",
        settled: 2,
        winner: firstId,
        shown: ["action_required", "action_required"],
      },
      {
        result: "its own replay delivered the email and no run followed",
        runs: [],
        state: "completed",
        settled: 2,
        winner: firstId,
        shown: ["completed"],
      },
      {
        result: "nothing has settled the email and a later run is unfinished",
        runs: [[laterId, 2, "processing"]],
        state: "processing",
        settled: null,
        winner: null,
        shown: ["failed", "processing"],
      },
    ] as const)(
      "judges a run whose routing failed by who settled the email: $result",
      async ({ runs, state, settled, shown, winner }) => {
        const outcome = state === "action_required" ? state : "completed";

        const states = await routingHistory({
          state,
          settled,
          marker,
          runs,
          history: [
            ...(marker ? [] : [auditRow("inbound_routing_failed", firstId)]),
            ...(winner ? [witness(winner, outcome)] : []),
          ],
        });

        expect(
          [firstId, ...runs.map(([id]) => id)].map(
            (id) => states.get(id)?.state,
          ),
        ).toEqual(shown);
        expect(states.get(firstId)?.lastErrorCode).toBe(
          shown[0] === "failed" ? "inbound_routing_failed" : null,
        );
      },
    );
  });

  it("rejects failed policy reads without disclosing database details (D-18: AL-2677 WP4b Wave 3: summaries are read on the caller's session)", async () => {
    const reads: URL[] = [];

    const client = createFakeSupabaseClient(async (input) => {
      reads.push(postgrestRequestUrl(input));

      return Response.json(
        { message: "private database details" },
        { status: 400 },
      );
    });

    const rpc = vi.spyOn(client, "rpc");
    await expect(summaries(client)).rejects.toThrow(
      new Error("workflow_summaries_failed: workflow_notification_policies"),
    );
    expect(reads).toHaveLength(1);
    expect(reads[0]?.pathname).toBe("/rest/v1/workflow_notification_policies");
    expect(reads[0]?.searchParams.get("tenant_id")).toBe("eq.tenant-1");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("maps admin_workflow_run_summaries rows to run summaries with notification levels", async () => {
    const client = createFakeSupabaseClient(async (input) => {
      const { pathname } = postgrestRequestUrl(input);

      if (pathname === "/rest/v1/workflow_notification_policies") {
        return Response.json([]);
      }

      if (pathname !== "/rest/v1/rpc/admin_workflow_run_summaries") {
        throw new Error("unexpected summary request");
      }

      return Response.json(rows);
    });

    const rpc = vi.spyOn(client, "rpc");
    const response = await summaries(client);
    expect(rpc).toHaveBeenCalledWith("admin_workflow_run_summaries");

    const body = workflowSummariesAnswerSchema.parse(await response.json());

    expect(body.summaries[0]).toMatchObject({
      dispatchRequestId: "dispatch-1",
      workflowName: "receipt",
      state: "failed",
      lastErrorCode: "provider_down",
    });
  });

  describe.each(["completed", "action_required"] as const)(
    "when two dispatches failed routing before one replay reached %s",
    (outcome) => {
      it.each([
        [firstId, outcome, "failed"],
        [laterId, "failed", outcome],
        [null, "unconfirmed", "unconfirmed"],
      ] as const)(
        "credits only the recorded winner %s",
        async (winner, first, later) => {
          const states = await routingHistory({
            marker: laterId,
            state: outcome,
            runs: [[laterId, 2, outcome]],
            history: [
              auditRow("inbound_routing_failed", firstId),
              auditRow("inbound_routing_failed", laterId),
              ...(winner ? [witness(winner, outcome)] : []),
            ],
          });

          expect(states.get(firstId)?.state).toBe(first);
          expect(states.get(laterId)?.state).toBe(later);
        },
      );
    },
  );
});

const policyRead = `GET /rest/v1/workflow_notification_policies?select=overrides&tenant_id=eq.${administrator.tenantId}`;

async function mounted(
  policy: Response,
  caller: Caller = administrator,
  summaryResponse = Response.json(rows),
) {
  const reads: string[] = [];

  const transport = vi.fn(
    callerFetch(caller, async (url, request) => {
      reads.push(`${request.method} ${url.pathname}${url.search}`);

      if (url.pathname === "/rest/v1/workflow_notification_policies") {
        return policy;
      }

      if (url.pathname === "/rest/v1/rpc/admin_workflow_run_summaries") {
        return summaryResponse;
      }

      throw new Error("Unexpected workflow request");
    }),
  );

  vi.stubGlobal("fetch", transport);

  const response = await GET(
    new NextRequest(
      "https://admin.example.test/api/admin/workflows/summaries",
      { headers: callerHeaders(caller) },
    ),
  );

  for (const result of transport.mock.settledResults) {
    expect(result.type).toBe("fulfilled");
  }

  return { response, reads };
}

describe("mounted workflow summaries", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows current attachment facts separately from the unconfirmed result of a historical retry", async () => {
    const inbound = {
      ...rows[0],
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      state: "processing",
    };

    const { response } = await mounted(
      Response.json([]),
      administrator,
      Response.json([
        {
          ...inbound,
          last_error_code: "attachment_retry_unconfirmed_available",
        },
        { ...inbound, last_error_code: "attachment_retry_unconfirmed_none" },
        { ...inbound, last_error_code: "attachment_retry_unconfirmed" },
        { ...inbound, last_error_code: "workflow_execution_failed" },
        { ...inbound, last_error_code: null },
        { ...rows[0], last_error_code: "attachment_retry_unconfirmed" },
      ]),
    );

    expect(response.status).toBe(200);
    const result = workflowSummariesAnswerSchema.parse(await response.json());

    expect(result.summaries).toMatchObject([
      {
        state: "unconfirmed",
        lastErrorCode: null,
        notification: {
          level: "visible",
          reason: "Retry outcome unknown. Attachments are available now.",
        },
      },
      {
        state: "unconfirmed",
        lastErrorCode: null,
        notification: {
          reason:
            "Retry outcome unknown. The latest check found no attachments.",
        },
      },
      {
        state: "unconfirmed",
        lastErrorCode: null,
        notification: {
          reason: "No result was recorded for this attachment retry.",
        },
      },
      { state: "processing", lastErrorCode: "workflow_execution_failed" },
      { state: "processing", lastErrorCode: null },
      { state: "failed", lastErrorCode: "attachment_retry_unconfirmed" },
    ]);
    expect(result.counts).toEqual({ urgent: 1, visible: 5 });
  });

  it("FR-146: shows a receipt resend without a result and an invitation closed before its email as finished, each with its own reason, and leaves any other run alone", async () => {
    const receipt = {
      ...rows[0],
      product_area: "contributions",
      workflow_name: "contributions/receipt-resend.requested",
      subject_type: "staged_gift",
      state: "processing",
      last_error_code: "receipt_resend_unconfirmed",
    };

    const invitation = {
      ...rows[0],
      product_area: "identity",
      workflow_name: "membership/invitation.requested",
      subject_type: "membership_invitation",
      state: "processing",
      last_error_code: "invitation_closed_before_email",
    };

    const { response } = await mounted(
      Response.json([]),
      administrator,
      Response.json([
        receipt,
        invitation,
        { ...receipt, last_error_code: invitation.last_error_code },
        { ...invitation, last_error_code: receipt.last_error_code },
        { ...invitation, last_error_code: null },
        { ...receipt, state: "failed" },
      ]),
    );

    expect(response.status).toBe(200);
    const result = workflowSummariesAnswerSchema.parse(await response.json());

    expect(result.summaries).toMatchObject([
      {
        state: "unconfirmed",
        lastErrorCode: null,
        notification: {
          level: "visible",
          reason:
            "No result was recorded for this receipt resend. Check the gift’s receipt before sending another copy.",
        },
      },
      {
        state: "not_needed",
        lastErrorCode: null,
        notification: {
          level: "visible",
          reason:
            "The invitation was revoked or had expired before its email was sent, so no email went out.",
        },
      },
      { state: "processing", lastErrorCode: "invitation_closed_before_email" },
      { state: "processing", lastErrorCode: "receipt_resend_unconfirmed" },
      { state: "processing", lastErrorCode: null },
      { state: "failed", lastErrorCode: "receipt_resend_unconfirmed" },
    ]);
  });

  it("says a dispatched run was handed off only when no record keeps its outcome", async () => {
    const running = { ...rows[0], state: "processing", last_error_code: null };

    const run = (subject_type: string, dispatched_at: string | null) => ({
      ...running,
      subject_type,
      dispatched_at,
    });

    const at = "2026-06-11T00:00:01.000Z";

    const { response } = await mounted(
      Response.json([]),
      administrator,
      Response.json([
        run("workflow_smoke", at),
        run("support_bulk_move_retry", at),
        run("workflow_smoke", null),
        { ...run("workflow_smoke", at), state: "dead_letter" },
        run("donation_saga_outbox", at),
        run("stripe_raw_event", at),
        run("email_inbound_message", at),
        run("membership_invitation", at),
        run("staged_gift", at),
      ]),
    );

    expect(response.status).toBe(200);
    const result = workflowSummariesAnswerSchema.parse(await response.json());

    expect(result.summaries.map((summary) => summary.state)).toEqual([
      "handed_off",
      "handed_off",
      "processing",
      "dead_letter",
      "processing",
      "processing",
      "processing",
      "processing",
      "processing",
    ]);
    expect(result.summaries[0]?.notification).toEqual({
      level: "visible",
      reason: "Handed off; Core records no later outcome for this run.",
    });
  });

  it("applies the caller's tenant policy before counting notifications", async () => {
    const { response, reads } = await mounted(
      Response.json([{ overrides: { muteFailed: ["giving"] } }]),
    );

    expect(response.status).toBe(200);
    expect(reads).toEqual([
      policyRead,
      "POST /rest/v1/rpc/admin_workflow_run_summaries",
    ]);
    const body = workflowSummariesAnswerSchema.parse(await response.json());
    expect(body.summaries).toMatchObject([
      { dispatchRequestId: "dispatch-1", notification: { level: "visible" } },
    ]);
    expect(body.counts).toEqual({ urgent: 0, visible: 1 });
  });

  it("returns only a sanitized error and request ID when the policy read fails", async () => {
    const { response, reads } = await mounted(
      Response.json({ message: "private database details" }, { status: 400 }),
    );

    expect(response.status).toBe(500);
    expect(reads).toEqual([policyRead]);

    const body = z
      .strictObject({ error: z.string(), requestId: z.uuid() })
      .parse(await response.json());

    expect(body.error).toBe("Internal error");
  });

  it("refuses a donor before reading a policy or summaries", async () => {
    const { response, reads } = await mounted(Response.json([]), {
      ...administrator,
      role: "donor",
      staffRole: null,
      isTenantAdmin: false,
    });

    expect(response.status).toBe(403);
    expect(reads).toEqual([]);
  });
});
