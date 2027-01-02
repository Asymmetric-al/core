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

      if (pathname === "/rest/v1/rpc/admin_inbound_processing_issues") {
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
  routing?: {
    answer: Response;
    allowPartial: boolean;
    emails?: Response;
    messages?: Response;
    refreshed?: Response;
    issues?: Response;
    reviews?: Response;
    next?: Response;
    kept?: Response;
  },
) {
  const reads: string[] = [];

  const transport = vi.fn(
    callerFetch(caller, async (url, request) => {
      reads.push(`${request.method} ${url.pathname}${url.search}`);

      if (url.pathname === "/rest/v1/workflow_notification_policies") {
        return policy;
      }

      if (url.pathname === "/rest/v1/rpc/admin_inbound_processing_issues") {
        return routing?.issues ?? Response.json([]);
      }

      if (url.pathname === "/rest/v1/rpc/admin_unread_mail_reasons") {
        return Response.json([]);
      }

      if (url.pathname === "/rest/v1/rpc/admin_workflow_run_summaries") {
        return summaryResponse.bodyUsed && routing?.refreshed
          ? routing.refreshed
          : summaryResponse;
      }

      if (routing) {
        if (url.pathname === "/rest/v1/support_audit_log") {
          if (url.searchParams.has("id")) {
            return routing.next && !routing.next.bodyUsed
              ? routing.next
              : Response.json([]);
          }

          return routing.answer;
        }

        if (url.pathname === "/rest/v1/support_inbound_routing_reviews") {
          return routing.reviews ?? Response.json([]);
        }

        if (url.pathname === "/rest/v1/email_inbound_messages") {
          return routing.emails ?? Response.json([]);
        }

        if (url.pathname === "/rest/v1/support_messages" && routing.messages) {
          return routing.messages;
        }

        if (url.pathname === "/rest/v1/rpc/read_support_mail_status") {
          return routing.kept ?? Response.json([]);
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

  it("shows an uncertain inbound delivery as finished and leaves other runs alone", async () => {
    const marker = "inbound_routing_unconfirmed";

    const inbound = {
      ...rows[0],
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      state: "processing",
      last_error_code: marker,
    };

    const { response } = await mounted(
      Response.json([]),
      administrator,
      Response.json([
        inbound,
        { ...inbound, state: "failed" },
        { ...inbound, last_error_code: null },
        { ...rows[0], state: "processing", last_error_code: marker },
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
            "The record does not show which run delivered this email or opened its routing review.",
        },
      },
      { state: "failed", lastErrorCode: marker },
      { state: "processing", lastErrorCode: null },
      { state: "processing", lastErrorCode: marker },
    ]);
    expect(result.counts).toEqual({ urgent: 0, visible: 4 });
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
        run("import_reversal", at),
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
      "POST /rest/v1/rpc/admin_inbound_processing_issues",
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

  const historical = {
    ...rows[0],
    dispatch_request_id: dispatchId,
    product_area: "email",
    workflow_name: "email/inbound-email.process.requested",
    subject_type: "email_inbound_message",
    subject_id: emailId,
    state: "processing",
    last_error_code: "attachment_retry_unconfirmed_available",
    dispatched_at: "2026-12-01T00:00:01.000Z",
  };

  const pendingRun = { ...historical, last_error_code: null };

  const neighbor = {
    ...pendingRun,
    subject_id: "22222222-2222-4222-8222-222222222222",
    dispatch_request_id: "00000000-0000-4000-8000-000000000003",
    state: "completed",
  };

  const currentIssue = {
    inbound_email_id: neighbor.subject_id,
    failed_dispatch_id: neighbor.dispatch_request_id,
    retry_kind: "body",
  };

  function withoutConfirmedRuns(issues: Response, allowPartial = true) {
    return mounted(
      Response.json([]),
      administrator,
      Response.json([pendingRun]),
      { answer: new Response(null, { status: 404 }), allowPartial, issues },
    );
  }

  it("keeps verified recovery when routing leaves no confirmed runs", async () => {
    const { response } = await withoutConfirmedRuns(
      Response.json([currentIssue]),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      routingUnavailable: true,
      summaries: [],
      counts: { urgent: 0, visible: 0 },
      inboundRecovery: {
        tenantId: administrator.tenantId,
        issues: [
          {
            inboundEmailRowId: neighbor.subject_id,
            failedDispatchRequestId: neighbor.dispatch_request_id,
            kind: "body",
          },
        ],
      },
    });
  });

  it.each([
    ["strict caller", false, () => Response.json([currentIssue])],
    ["empty recovery", true, () => Response.json([])],
    ["failed recovery", true, () => new Response(null, { status: 500 })],
  ] as const)(
    "rejects a routing outage with no confirmed runs (%s)",
    async (_, allowPartial, issues) => {
      const { response } = await withoutConfirmedRuns(issues(), allowPartial);
      expect(response.status).toBe(500);
      await expect(response.text()).resolves.not.toContain(neighbor.subject_id);
    },
  );

  async function withAudit(
    answer: Response,
    options: {
      allowPartial?: boolean;
      reviews?: Response;
      next?: Response;
      kept?: Response;
      emails?: Response;
    } = {},
    state = pendingRun.state,
  ) {
    return await mounted(
      Response.json([]),
      administrator,
      Response.json([...rows, { ...pendingRun, state }]),
      {
        answer,
        allowPartial: true,
        emails: Response.json([{ id: emailId, support_message_id: null }]),
        ...options,
      },
    );
  }

  it.each([
    [
      "held",
      "in_setup",
      "on_hold",
      "Its address is still being set up. Support can take it in for up to 14 days from first receipt.",
    ],
    [
      "held",
      "setup_ended",
      "on_hold",
      "The setup of its address was canceled. Set it up again.",
    ],
    [
      "held",
      "address_unknown",
      "on_hold",
      "No inbox has the exact address it came to.",
    ],
    [
      "held",
      "several_inboxes",
      "on_hold",
      "Several inboxes claim the address it came to.",
    ],
    [
      "held",
      "no_original",
      "on_hold",
      "It isn’t certain which address it came to.",
    ],
    [
      "held",
      "not_delivered",
      "on_hold",
      "Delivery stopped after five failed attempts. The message expires 14 days after first receipt. Ask the sender to write again.",
    ],
    [
      "check",
      null,
      "not_needed",
      "Test mail from an address setup. Nobody needs to answer it.",
    ],
    [
      "confirmation",
      null,
      "not_needed",
      "Google asks to confirm a forwarding. The setup of the address shows its code.",
    ],
    ["repeat", "copy", "not_needed", "Support already has this email."],
    [
      "expired",
      "in_setup",
      "expired",
      "The message expired 14 days after first receipt. Support can no longer take it in.",
    ],
    [
      "expired",
      "organization_paused",
      "expired",
      "Your organization was paused when the message expired 14 days after first receipt. Its text was deleted.",
    ],
    ["waiting", "check", "processing", "Normal workflow progress."],
  ])(
    "shows an email that Support has as %s (%s) as %s, with its own reason",
    async (state, reason, shown, text) => {
      const { response } = await withAudit(Response.json([]), {
        kept: Response.json([{ id: emailId, state, reason }]),
      });

      const { summaries: runs } = workflowSummariesAnswerSchema.parse(
        await response.json(),
      );

      expect(runs[1]).toMatchObject({
        subjectId: emailId,
        state: shown,
        lastErrorCode: null,
        notification: { level: "visible", reason: text },
      });
    },
  );

  it.each([
    [
      "address_in_setup",
      "on_hold",
      "It names an address that an administrator sets up for Support. Once that address is live, an administrator can let this email in where the address is shown in the inbox settings.",
    ],
    [
      "no_route",
      "action_required",
      "An active Support agent can save a route for this email.",
    ],
  ])(
    "names the step for email in review because of %s",
    async (reason, state, text) => {
      const { response } = await withAudit(
        Response.json([]),
        {
          reviews: Response.json([
            { id: "review-1", inbound_email_id: emailId, reason },
          ]),
        },
        "action_required",
      );

      const { summaries: runs } = workflowSummariesAnswerSchema.parse(
        await response.json(),
      );

      expect(runs[1]).toMatchObject({
        subjectId: emailId,
        state,
        lastErrorCode: null,
        notification: { level: "visible", reason: text },
      });
    },
  );

  it("asks what Support keeps only for email that nothing else explains", async () => {
    const asked = "POST /rest/v1/rpc/read_support_mail_status";
    const { reads } = await withAudit(Response.json([]));

    const { reads: explained } = await withAudit(Response.json([]), {
      reviews: Response.json([{ id: "review-1", inbound_email_id: emailId }]),
    });

    expect(reads).toContain(asked);
    expect(explained).not.toContain(asked);
  });

  it("withholds the email while it cannot tell whether Support keeps it", async () => {
    const outage = await withAudit(Response.json([]), {
      kept: Response.json({ message: "private" }, { status: 400 }),
    });

    const body = workflowSummariesAnswerSchema.parse(
      await outage.response.json(),
    );

    expect(body.routingUnavailable).toBe(true);
    expect(body.summaries.map((run) => run.subjectId)).toEqual(["donation-1"]);

    const { response } = await withAudit(Response.json([]), {
      kept: Response.json([{ id: emailId, state: "unheard_of" }]),
    });

    await expect(response.json()).resolves.toMatchObject({
      routingUnavailable: true,
    });

    const refusal = await withAudit(Response.json([]), {
      kept: new Response(null, { status: 403 }),
    });

    expect(refusal.response.status).toBe(403);
  });

  it.each([
    ["audit", 403],
    ["reviews", 401],
  ] as const)(
    "returns the %s refusal without waiting for the other routing response body",
    async (source, status) => {
      const release = Promise.withResolvers<string>();

      const waiting = new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode(await release.promise));
            controller.close();
          },
        }),
      );

      const denial = new Response(null, { status });
      const received: number[] = [];

      const request = withAudit(source === "audit" ? denial : waiting, {
        reviews: source === "reviews" ? denial : waiting,
      }).then(({ response }) => received.push(response.status));

      try {
        await vi.waitFor(() => expect(waiting.bodyUsed).toBe(true));
        await vi.waitFor(() => expect(received).toEqual([status]));
      } finally {
        release.resolve("[]");
        await request;
      }
    },
  );

  it.each([
    ["invalid row", () => Response.json([{ ...rows[0], state: null }])],
    [
      "invalid attempt count",
      () => Response.json([{ ...rows[0], attempts: -1 }]),
    ],
    [
      "incomplete range",
      () =>
        Response.json(rows, {
          status: 206,
          headers: { "Content-Range": "0-0/2" },
        }),
    ],
  ] as const)(
    "reports an upstream run read failure for an %s",
    async (_, runs) => {
      const { response } = await mounted(
        Response.json([]),
        administrator,
        runs(),
      );

      expect(response.status).toBe(500);

      const body = z
        .strictObject({ error: z.string(), requestId: z.uuid() })
        .parse(await response.json());

      expect(body.error).toBe("Internal error");
    },
  );

  it("withholds the email when a pending review lookup covers only part of its result", async () => {
    const { response } = await withAudit(Response.json([]), {
      reviews: Response.json([{ id: "review-1", inbound_email_id: emailId }], {
        status: 206,
        headers: { "Content-Range": "0-0/2" },
      }),
    });

    const body = workflowSummariesAnswerSchema.parse(await response.json());
    expect(body.routingUnavailable).toBe(true);
    expect(body.summaries.map((run) => run.dispatchRequestId)).toEqual([
      "dispatch-1",
    ]);
    expect(body.counts).toEqual({ urgent: 1, visible: 0 });
  });

  it("withholds email runs if a partial audit never supplies its next row", async () => {
    const { response } = await withAudit(
      Response.json(
        [
          {
            ...failure,
            metadata: { ...failure.metadata, dispatchRequestId: "prior" },
          },
        ],
        { status: 206, headers: { "Content-Range": "0-0/2" } },
      ),
    );

    expect(response.status).toBe(200);
    const result = workflowSummariesAnswerSchema.parse(await response.json());
    expect(result.routingUnavailable).toBe(true);
    expect(result.summaries.map((run) => run.dispatchRequestId)).toEqual([
      "dispatch-1",
    ]);
  });

  it("shows an attachment outcome even when routing for a different message is unavailable", async () => {
    const { response } = await mounted(
      Response.json([]),
      administrator,
      Response.json([...rows, historical, neighbor]),
      { answer: new Response(null, { status: 404 }), allowPartial: true },
    );

    const result = workflowSummariesAnswerSchema.parse(await response.json());
    expect(result.routingUnavailable).toBe(true);
    expect(result.summaries).toMatchObject([
      { dispatchRequestId: "dispatch-1", state: "failed" },
      {
        dispatchRequestId: dispatchId,
        state: "unconfirmed",
        lastErrorCode: null,
        notification: {
          level: "visible",
          reason: "Retry outcome unknown. Attachments are available now.",
        },
      },
    ]);
    expect(result.counts).toEqual({ urgent: 1, visible: 1 });
  });

  it.each([
    "attachment_retry_unconfirmed_available",
    "attachment_retry_unconfirmed_none",
    "attachment_retry_unconfirmed",
  ])("retains a sole recorded %s on an audit outage", async (code) => {
    const { response } = await mounted(
      Response.json([]),
      administrator,
      Response.json([{ ...historical, last_error_code: code }]),
      { answer: new Response(null, { status: 404 }), allowPartial: true },
    );

    expect(response.status).toBe(200);
    const result = workflowSummariesAnswerSchema.parse(await response.json());
    expect(result.summaries).toMatchObject([
      {
        dispatchRequestId: dispatchId,
        state: "unconfirmed",
        lastErrorCode: null,
      },
    ]);
    expect(result.counts).toEqual({ urgent: 0, visible: 1 });
    expect(result.routingUnavailable).toBe(true);
  });

  it("rejects a partial audit even when a subsequent page has data", async () => {
    const { response } = await withAudit(
      Response.json(
        [
          {
            ...failure,
            id: dispatchId,
            metadata: { ...failure.metadata, dispatchRequestId: "prior" },
          },
        ],
        { status: 206, headers: { "Content-Range": "1-1/3" } },
      ),
      { next: Response.json([failure]) },
    );

    const result = workflowSummariesAnswerSchema.parse(await response.json());
    expect(result.routingUnavailable).toBe(true);
    expect(result.summaries.map((run) => run.dispatchRequestId)).toEqual([
      "dispatch-1",
    ]);
  });

  it("prefers a fully verified failure and handoff over an attachment marker", async () => {
    const { response } = await mounted(
      Response.json([]),
      administrator,
      Response.json([historical]),
      {
        answer: Response.json([
          failure,
          { ...failure, id: emailId, verb: "inbound_routing_retry_requested" },
        ]),
        emails: Response.json([{ id: emailId, support_message_id: null }]),
        allowPartial: true,
      },
    );

    const result = workflowSummariesAnswerSchema.parse(await response.json());
    expect(result.summaries).toMatchObject([
      {
        dispatchRequestId: dispatchId,
        state: "failed",
        lastErrorCode: "inbound_routing_failed",
      },
    ]);
  });

  it("honors an audit refusal even when the RPC supplied an attachment marker", async () => {
    const { response } = await mounted(
      Response.json([]),
      administrator,
      Response.json([historical]),
      { answer: new Response(null, { status: 403 }), allowPartial: true },
    );

    expect(response.status).toBe(403);
    await expect(response.text()).resolves.not.toContain(dispatchId);
  });

  it("rereads a withdrawal despite a different message's delivery outage", async () => {
    const { response, reads } = await mounted(
      Response.json([]),
      administrator,
      Response.json([pendingRun, neighbor]),
      {
        answer: Response.json([]),
        allowPartial: true,
        emails: Response.json([
          { id: emailId, support_message_id: "withdrawn" },
          { id: neighbor.subject_id, support_message_id: "routed" },
        ]),
        messages: new Response(null, { status: 404 }),
        refreshed: Response.json([
          {
            ...pendingRun,
            state: "failed",
            last_error_code: "inbound_routing_failed",
          },
        ]),
      },
    );

    const result = workflowSummariesAnswerSchema.parse(await response.json());
    expect(result.summaries).toMatchObject([
      {
        dispatchRequestId: dispatchId,
        state: "failed",
        lastErrorCode: "inbound_routing_failed",
      },
    ]);
    expect(result.routingUnavailable).toBeUndefined();
    expect(
      reads.filter((read) => read.includes("admin_workflow_run_summaries")),
    ).toHaveLength(2);
  });

  async function interruptedDelivery(status: number) {
    return await mounted(
      Response.json([]),
      administrator,
      Response.json([...rows, pendingRun, neighbor]),
      {
        answer: Response.json([
          failure,
          {
            ...failure,
            id: emailId,
            verb: "inbound_routing_retry_requested",
          },
        ]),
        allowPartial: true,
        emails: Response.json([
          {
            id: emailId,
            support_message_id: null,
            routing_failure_dispatch_id: dispatchId,
            body_retrieval_status: "available",
          },
          {
            id: neighbor.subject_id,
            support_message_id: "routed",
            routing_failure_dispatch_id: null,
            body_retrieval_status: "available",
          },
        ]),
        messages: new Response(null, { status }),
      },
    );
  }

  it("withdraws all results after a delivery refusal", async () => {
    const { response } = await interruptedDelivery(403);

    expect(response.status).toBe(403);
    await expect(response.text()).resolves.not.toContain("dispatch-1");
  });

  it("preserves a failed handoff when delivery for another email is unavailable", async () => {
    const { response } = await interruptedDelivery(404);

    const result = workflowSummariesAnswerSchema.parse(await response.json());
    expect(result.routingUnavailable).toBe(true);
    expect(result.summaries).toMatchObject([
      { dispatchRequestId: "dispatch-1", state: "failed" },
      {
        dispatchRequestId: dispatchId,
        state: "failed",
        lastErrorCode: "inbound_routing_failed",
      },
    ]);
    expect(result.counts).toEqual({ urgent: 1, visible: 1 });
  });

  it("continues a capped routing audit through the empty page", async () => {
    const { response, reads } = await withAudit(
      Response.json(
        [
          {
            ...failure,
            id: dispatchId,
            metadata: { ...failure.metadata, dispatchRequestId: "prior" },
          },
        ],
        {
          status: 200,
          headers: { "Content-Range": "0-0/*" },
        },
      ),
      { next: Response.json([failure]) },
    );

    expect(response.status).toBe(200);
    const body = workflowSummariesAnswerSchema.parse(await response.json());
    expect(body.routingUnavailable).toBeUndefined();
    expect(body.summaries.at(-1)?.lastErrorCode).toBe("inbound_routing_failed");
    expect(
      reads.filter((read) => read.includes("/support_audit_log?")),
    ).toHaveLength(3);
  });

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
    ["cursor only", () => Response.json([{ id: failure.id }])],
    ["unknown verb", () => Response.json([{ ...failure, verb: "other" }])],
    [
      "wrong subject",
      () =>
        Response.json([
          {
            ...failure,
            metadata: { ...failure.metadata, inboundEmailId: dispatchId },
          },
        ]),
    ],
    [
      "unfinished empty page",
      () =>
        Response.json([], { status: 206, headers: { "Content-Range": "*/2" } }),
    ],
    [
      "missing metadata",
      () => Response.json([{ id: failure.id, verb: failure.verb }]),
    ],
    [
      "missing failure dispatch",
      () =>
        Response.json([{ ...failure, metadata: { inboundEmailId: emailId } }]),
    ],
    [
      "missing handoff dispatch",
      () =>
        Response.json([
          {
            ...failure,
            verb: "inbound_routing_retry_requested",
            metadata: { inboundEmailId: emailId },
          },
        ]),
    ],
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

  it("withholds routing results when the second page has a different email", async () => {
    const { response, reads } = await withAudit(Response.json([failure]), {
      next: Response.json([
        {
          ...failure,
          id: emailId,
          metadata: { ...failure.metadata, inboundEmailId: dispatchId },
        },
      ]),
    });

    const body = workflowSummariesAnswerSchema.parse(await response.json());

    expect(body.routingUnavailable).toBe(true);
    expect(body.summaries.map((run) => run.dispatchRequestId)).toEqual([
      "dispatch-1",
    ]);
    expect(body.counts).toEqual({ urgent: 1, visible: 0 });
    expect(
      reads.filter((read) => read.includes("/support_audit_log?")),
    ).toHaveLength(2);
  });

  it("keeps the whole failure for clients that cannot indicate a partial result", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const { response } = await withAudit(
        Response.json(
          { message: "private audit constraint detail" },
          { status: 400 },
        ),
        { allowPartial: false },
      );

      expect(response.status).toBe(500);
      await expect(response.text()).resolves.not.toContain("dispatch-1");

      const routingReports = logged.mock.calls.filter(
        ([message]) =>
          message ===
          "[admin.workflow_summaries.inbound_routing] Request failed",
      );

      expect(routingReports).toHaveLength(0);
    } finally {
      logged.mockRestore();
    }
  });

  it("reports an opted-in partial routing outage once without private database text", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const { response } = await withAudit(
        Response.json(
          {
            message: "private support_audit_log failure",
            details: "secret-tenant-payload@example.test",
          },
          { status: 500 },
        ),
      );

      expect(response.status).toBe(200);
      const body = workflowSummariesAnswerSchema.parse(await response.json());
      expect(body.routingUnavailable).toBe(true);
      expect(body.summaries.map((row) => row.dispatchRequestId)).toEqual([
        "dispatch-1",
      ]);

      const routingReports = logged.mock.calls.filter(
        ([message]) =>
          message ===
          "[admin.workflow_summaries.inbound_routing] Request failed",
      );

      expect(routingReports).toHaveLength(1);

      const diagnostic = z
        .object({
          requestId: z.string().min(1),
          status: z.literal(200),
          name: z.literal("Error"),
        })
        .parse(routingReports[0]?.[1]);

      expect(diagnostic.status).toBe(200);

      const serialized = JSON.stringify(logged.mock.calls);
      expect(serialized).not.toContain("private support_audit_log failure");
      expect(serialized).not.toContain("secret-tenant-payload@example.test");
    } finally {
      logged.mockRestore();
    }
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

  it.each([206, 500])(
    "keeps an urgent receipt visible but omits recovery actions after a %s issue response",
    async (status) => {
      const { response } = await mounted(
        Response.json([]),
        administrator,
        Response.json(rows),
        {
          answer: Response.json([]),
          allowPartial: true,
          issues: Response.json([], { status }),
        },
      );

      expect(response.status).toBe(200);
      const body = workflowSummariesAnswerSchema.parse(await response.json());

      expect(body).toMatchObject({
        recoveryUnavailable: true,
        counts: { urgent: 1, visible: 0 },
        summaries: [{ dispatchRequestId: "dispatch-1", state: "failed" }],
      });
      expect(body.inboundRecovery).toBeUndefined();
      expect(body.routingUnavailable).toBeUndefined();
    },
  );

  it.each([
    [401, "PGRST301"],
    [403, "42501"],
  ] as const)(
    "keeps a %s refusal on the recovery read even on an opted-in page",
    async (status, code) => {
      const { response } = await mounted(
        Response.json([]),
        administrator,
        Response.json(rows),
        {
          answer: Response.json([]),
          allowPartial: true,
          issues: Response.json(
            { code, message: "private recovery refusal" },
            { status },
          ),
        },
      );

      expect(response.status).toBe(status);
      await expect(response.text()).resolves.not.toContain(
        "private recovery refusal",
      );
    },
  );

  it("allows empty policy and run lists", async () => {
    const { response } = await mounted(
      Response.json([]),
      administrator,
      Response.json([]),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      inboundRecovery: { tenantId: administrator.tenantId, issues: [] },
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
