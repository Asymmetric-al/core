import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NextRequest } from "next/server";
import { workflowSummariesAnswerSchema } from "../../../../../packages/api/src/admin/workflows/summaries-answers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { GET } from "../../../../../apps/admin/app/api/admin/workflows/summaries/route";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "../admin/organization-funds-fixture";
import type { Caller } from "../admin/organization-funds-fixture";
import { rows, summaries } from "./workflow-summary-fixture";

describe("workflow summary notification overrides", () => {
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
  routing?: { answer: Response; allowPartial: boolean },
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

      if (routing) {
        if (url.pathname === "/rest/v1/support_audit_log") {
          if (url.searchParams.has("id")) {
            return Response.json([]);
          }

          return routing.answer;
        }

        if (
          url.pathname === "/rest/v1/support_inbound_routing_reviews" ||
          url.pathname === "/rest/v1/email_inbound_messages"
        ) {
          return Response.json([]);
        }
      }

      throw new Error("Unexpected workflow request");
    }),
  );

  vi.stubGlobal("fetch", transport);

  const response = await GET(
    new NextRequest(
      routing?.allowPartial
        ? "https://admin.example.test/api/admin/workflows/summaries?allowPartial=1"
        : "https://admin.example.test/api/admin/workflows/summaries",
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

  it.each([
    ["policy", "42501", 403],
    ["runs", "42501", 403],
    ["policy", "PGRST301", 401],
    ["runs", "PGRST303", 401],
  ] as const)(
    "preserves a %s read refusal (%s) even if the caller passed the initial check",
    async (source, code, status) => {
      const denial = Response.json(
        { code, message: "private database details" },
        { status },
      );

      const { response } = await mounted(
        source === "policy" ? denial : Response.json([]),
        administrator,
        source === "runs" ? denial : Response.json(rows),
      );

      expect(response.status).toBe(status);
      await expect(response.text()).resolves.not.toContain(
        "private database details",
      );
    },
  );

  it.each(["policy", "runs"])(
    "rejects a bodyless 404 on %s instead of returning a successful page",
    async (source) => {
      const outage = new Response(null, { status: 404 });

      const { response } = await mounted(
        source === "policy" ? outage : Response.json([]),
        administrator,
        source === "runs" ? outage : Response.json(rows),
      );

      expect(response.status).toBe(500);
    },
  );

  it.each(["policy", "runs"])(
    "does not treat a 404 array from %s as a healthy empty list",
    async (source) => {
      const missing = Response.json([], { status: 404 });

      const { response } = await mounted(
        source === "policy" ? missing : Response.json([]),
        administrator,
        source === "runs" ? missing : Response.json(rows),
      );

      expect(response.status).toBe(500);
    },
  );

  const emailId = "11111111-1111-4111-8111-111111111111";
  const dispatchId = "00000000-0000-4000-8000-000000000001";

  const failure = {
    id: "00000000-0000-4000-8000-000000000002",
    verb: "inbound_routing_failed",
    metadata: { inboundEmailId: emailId, dispatchRequestId: dispatchId },
  };

  async function withAudit(answer: Response, allowPartial = true) {
    return await mounted(
      Response.json([]),
      administrator,
      Response.json([
        ...rows,
        {
          ...rows[0],
          dispatch_request_id: dispatchId,
          product_area: "email",
          workflow_name: "email/inbound-email.process.requested",
          subject_type: "email_inbound_message",
          subject_id: emailId,
          state: "processing",
          last_error_code: null,
        },
      ]),
      { answer, allowPartial },
    );
  }

  it.each([401, 403])(
    "preserves an audit refusal with a truncated %i response",
    async (status) => {
      const broken = new ReadableStream({
        start(controller) {
          controller.error(new Error("private transport details"));
        },
      });

      const { response } = await withAudit(new Response(broken, { status }));
      expect(response.status).toBe(status);
      await expect(response.text()).resolves.not.toContain("dispatch-1");
    },
  );

  it.each([
    ["array on a 404", () => Response.json([], { status: 404 })],
    ["null last row", () => Response.json([failure, null])],
    ["missing cursor", () => Response.json([failure, { verb: failure.verb }])],
    [
      "out of order",
      () => Response.json([failure, { ...failure, id: dispatchId }]),
    ],
  ] as const)(
    "withdraws email runs on an invalid audit page (%s)",
    async (_, answer) => {
      const { response, reads } = await withAudit(answer());
      expect(response.status).toBe(200);
      const result = workflowSummariesAnswerSchema.parse(await response.json());
      expect(result.routingUnavailable).toBe(true);
      expect(result.summaries.map((row) => row.dispatchRequestId)).toEqual([
        "dispatch-1",
      ]);
      expect(result.counts).toEqual({ urgent: 1, visible: 0 });
      expect(
        reads.filter((read) => read.includes("/support_audit_log?")),
      ).toHaveLength(1);
    },
  );

  it("keeps the whole failure for clients that cannot indicate a partial result", async () => {
    const { response } = await withAudit(
      Response.json({}, { status: 400 }),
      false,
    );

    expect(response.status).toBe(500);
    await expect(response.text()).resolves.not.toContain("dispatch-1");
  });

  it("projects the recorded routing failure from an intact audit page", async () => {
    const { response } = await withAudit(Response.json([failure]));
    const result = workflowSummariesAnswerSchema.parse(await response.json());
    expect(result.routingUnavailable).toBeUndefined();
    expect(result.summaries).toMatchObject([
      { dispatchRequestId: "dispatch-1", state: "failed" },
      {
        dispatchRequestId: dispatchId,
        state: "failed",
        lastErrorCode: "inbound_routing_failed",
      },
    ]);
  });

  it("allows empty policy and run lists", async () => {
    const { response } = await mounted(
      Response.json([]),
      administrator,
      Response.json([]),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      summaries: [],
      counts: { urgent: 0, visible: 0 },
    });
  });

  it("rejects an ambiguous notification policy", async () => {
    const { response, reads } = await mounted(
      Response.json([{ overrides: {} }, { overrides: {} }]),
    );

    expect(response.status).toBe(500);
    expect(reads).toEqual([policyRead]);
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
