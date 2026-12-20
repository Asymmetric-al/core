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

  it("shows current attachment facts separately from the unconfirmed result of a historical retry", async () => {
    const inbound = {
      ...rows[0],
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      state: "processing",
    };

    const client = createFakeSupabaseClient(async (input) => {
      if (
        postgrestRequestUrl(input).pathname ===
        "/rest/v1/workflow_notification_policies"
      ) {
        return Response.json([]);
      }

      return Response.json([
        {
          ...inbound,
          last_error_code: "attachment_retry_unconfirmed_available",
        },
        { ...inbound, last_error_code: "attachment_retry_unconfirmed_none" },
        { ...inbound, last_error_code: "attachment_retry_unconfirmed" },
        { ...inbound, last_error_code: "workflow_execution_failed" },
        { ...inbound, last_error_code: null },
        { ...rows[0], last_error_code: "attachment_retry_unconfirmed" },
      ]);
    });

    const result = workflowSummariesAnswerSchema.parse(
      await (await summaries(client)).json(),
    );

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

async function mounted(policy: Response, caller: Caller = administrator) {
  const reads: string[] = [];

  const transport = vi.fn(
    callerFetch(caller, async (url, request) => {
      reads.push(`${request.method} ${url.pathname}${url.search}`);

      if (url.pathname === "/rest/v1/workflow_notification_policies") {
        return policy;
      }

      if (url.pathname === "/rest/v1/rpc/admin_workflow_run_summaries") {
        return Response.json(rows);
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
