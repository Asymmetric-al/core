import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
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
  const read = strictReadFetch(...args);

  return (input, init) => {
    const url = postgrestRequestUrl(input);

    if (url.pathname === "/rest/v1/support_audit_log") {
      const path = "metadata->>dispatchRequestId";
      const filter = url.searchParams.get(path);

      if (filter) {
        url.searchParams.delete(path);
        url.searchParams.set("dispatch_request_id", filter);
      }

      url.searchParams.set("limit", "1000");
    }

    return read(url, init);
  };
}

describe("workflow summary notification overrides", () => {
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
      { state: "completed", lastErrorCode: null },
      { state: "failed", lastErrorCode: "inbound_routing_failed" },
      { state: "failed", lastErrorCode: "inbound_routing_failed" },
      { state: "action_required", lastErrorCode: null },
    ]);
  });

  it("keeps the stored result of an email over an earlier routing failure of the same dispatch", async () => {
    const delivered = "11111111-1111-4111-8111-111111111111";
    const held = "22222222-2222-4222-8222-222222222222";
    const released = "33333333-3333-4333-8333-333333333333";

    const review = (
      tenant_id: string,
      inbound_email_id: string,
      status: string,
    ) => ({
      tenant_id,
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
          support_audit_log: [],
          support_messages: [],
          email_inbound_messages: [delivered, held, released].map((id) => ({
            tenant_id: "tenant-1",
            id,
            routing_failure_dispatch_id: `dispatch-${id}`,
            support_message_id: id === delivered ? "message-1" : null,
          })),
        },
        undefined,
        async () =>
          Response.json(
            [delivered, held, released].map((id) => ({
              ...rows[0],
              dispatch_request_id: `dispatch-${id}`,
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

        return Response.json(
          pathname === "/rest/v1/rpc/admin_workflow_run_summaries"
            ? [
                {
                  ...rows[0],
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
      dispatch_request_id: dispatchRequestId,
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
              dispatch_request_id: "latest",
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
      ["latest", "completed", null],
      ["foreign", "processing", null],
      ["threaded", "processing", null],
      ["retried", "processing", null],
      ["stale", "processing", null],
      ["moved", "processing", null],
      ["stopped", "dead_letter", null],
      ["reviewed", "failed", "inbound_routing_failed"],
    ]);
  });

  const at = (hour: number) => `2026-12-02T0${hour}:00:00.000Z`;

  describe.each([
    { evidence: "the email still names it", marker: "first" },
    { evidence: "only the audit log still names it", marker: null },
  ])("when $evidence", ({ marker }) => {
    it.each([
      {
        result: "a later run delivered the email",
        runs: [["later", 2, "completed"]],
        state: "completed",
        settled: 3,
        shown: ["failed", "completed"],
      },
      {
        result: "a later run delivered the email before this run left progress",
        runs: [["later", 2, "completed"]],
        state: "processing",
        settled: 3,
        shown: ["failed", "completed"],
      },
      {
        result:
          "a later run delivered the email and an attachment retry followed",
        runs: [
          ["retry", 4, "processing"],
          ["later", 2, "completed"],
        ],
        state: "completed",
        settled: 3,
        shown: ["failed", "processing", "completed"],
      },
      {
        result:
          "a later run delivered the email and then failed on attachments",
        runs: [["later", 2, "failed"]],
        state: "completed",
        settled: 3,
        shown: ["failed", "failed"],
      },
      {
        result: "a later run was held for review",
        runs: [["later", 2, "action_required"]],
        state: "action_required",
        settled: 3,
        shown: ["failed", "action_required"],
      },
      {
        result: "its own replay delivered the email before an attachment retry",
        runs: [["retry", 3, "completed"]],
        state: "completed",
        settled: 2,
        shown: ["completed", "completed"],
      },
      {
        result: "its own replay was held for review before an attachment retry",
        runs: [["retry", 3, "action_required"]],
        state: "action_required",
        settled: 2,
        shown: ["action_required", "action_required"],
      },
      {
        result: "its own replay delivered the email and no run followed",
        runs: [],
        state: "completed",
        settled: 2,
        shown: ["completed"],
      },
      {
        result: "nothing has settled the email and a later run is unfinished",
        runs: [["later", 2, "processing"]],
        state: "processing",
        settled: null,
        shown: ["failed", "processing"],
      },
    ] as const)(
      "judges a run whose routing failed by who settled the email: $result",
      async ({ runs, state, settled, shown }) => {
        const inboundId = "11111111-1111-4111-8111-111111111111";
        const otherId = "22222222-2222-4222-8222-222222222222";
        const held = state === "action_required";

        const run = (id: string, hour: number, runState: string) => ({
          ...rows[0],
          product_area: "email",
          workflow_name: "email/inbound-email.process.requested",
          subject_type: "email_inbound_message",
          subject_id: inboundId,
          dispatch_request_id: id,
          state: runState,
          last_error_code: null,
          created_at: at(hour),
        });

        const client = createFakeSupabaseClient(
          summaryReadFetch(
            {
              workflow_notification_policies: [],
              support_audit_log: marker
                ? []
                : [
                    {
                      tenant_id: "tenant-1",
                      conversation_id: null,
                      verb: "inbound_routing_failed",
                      created_at: at(1),
                      dispatch_request_id: "first",
                      metadata: {
                        inboundEmailId: inboundId,
                        dispatchRequestId: "first",
                      },
                    },
                  ],
              email_inbound_messages: [
                {
                  tenant_id: "tenant-1",
                  id: inboundId,
                  routing_failure_dispatch_id: marker,
                  support_message_id:
                    held || settled === null ? null : "message-1",
                },
              ],
              support_inbound_routing_reviews:
                held && settled !== null
                  ? [
                      {
                        tenant_id: "tenant-1",
                        inbound_email_id: inboundId,
                        status: "pending",
                        created_at: at(settled),
                      },
                    ]
                  : [],
              support_messages: [
                {
                  tenant_id: "tenant-1",
                  id: "message-1",
                  inbound_email_id: inboundId,
                  created_at: at(settled ?? 0),
                  posted_at: at(0),
                },
                {
                  tenant_id: "tenant-2",
                  id: "message-1",
                  inbound_email_id: inboundId,
                  created_at: at(9),
                  posted_at: at(9),
                },
              ],
            },
            undefined,
            async () =>
              Response.json([
                ...runs.map(([id, hour, runState]) => run(id, hour, runState)),
                { ...run("other", 2, "processing"), subject_id: otherId },
                run("first", 1, state),
              ]),
          ),
        );

        const response = await summaries(client);
        const body = workflowSummariesAnswerSchema.parse(await response.json());

        const states = new Map(
          body.summaries.map((row) => [row.dispatchRequestId, row]),
        );

        expect(
          ["first", ...runs.map(([id]) => id)].map(
            (id) => states.get(id)?.state,
          ),
        ).toEqual(shown);
        expect(states.get("first")?.lastErrorCode).toBe(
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
