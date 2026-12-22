import { expectUnusedAdminClient } from "../../../../fixtures/expect-unused-admin-client";
import "next/dist/server/node-environment-baseline";
import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "@asym/auth/e2e-auth";
import {
  administrator,
  callerHeaders,
  contributionListRows,
} from "./organization-funds-fixture";
import {
  getAdminClient,
  inContributionRequest,
  observeClients,
  stubCaller,
} from "./contribution-route-fixture";
import { NextRequest } from "next/server";
import {
  afterAll,
  onTestFinished,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { buildContributionActionAvailability } from "../../../../../packages/api/src/admin/contribution-operations/action-availability";
import {
  contributionActionName,
  OPERATION_DEFINITIONS,
} from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { createContributionActionDependencies } from "../../../../../packages/api/src/admin/contribution-operations/dependencies";
import { POST as submit } from "../../../../../packages/api/src/admin/contribution-operations/route";
import type { JsonObject } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

afterAll(expectUnusedAdminClient);

const errorAnswer = z.looseObject({ error: z.string().optional() });

const codeAnswer = z.looseObject({ code: z.string().optional() });

const approveAnswer = z.looseObject({
  result: z
    .looseObject({
      auditEventId: z.string().optional(),
      idempotentReplay: z.boolean().optional(),
    })
    .optional(),
});

const relinkAnswer = z.looseObject({
  result: z.looseObject({ correctionId: z.string().nullish() }).optional(),
});

const reviewedRelinkAnswer = z.looseObject({
  result: z
    .looseObject({
      approvalStatus: z.string().optional(),
      correctionId: z.string().nullish(),
      correctionRequestId: z.string().nullish(),
    })
    .optional(),
});

function POST(request: NextRequest) {
  return inContributionRequest(request, () => submit(request));
}

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const DONATION_ID = "22222222-2222-4222-8222-222222222222";
const STAGED_GIFT_ID = "33333333-3333-4333-8333-333333333333";
const OLD_DONOR_ID = "44444444-4444-4444-8444-444444444444";
const NEW_DONOR_ID = "55555555-5555-4555-8555-555555555555";
const PROFILE_ID = "66666666-6666-4666-8666-666666666666";
const USER_ID = "77777777-7777-4777-8777-777777777777";
const IDEMPOTENCY_KEY = "99999999-9999-4999-8999-999999999999";
const STAGED_UPDATED_AT = "2026-12-01T07:15:30.123456+00:00";

function makeAdminStub(options: {
  stagedStatus?: string;
  approvalMode?: "no_approval_required" | "separation_of_duties";
  pendingRequest?: JsonObject | null;
}) {
  const auditInserts: JsonObject[] = [];
  const correctionInserts: JsonObject[] = [];
  const requestInserts: JsonObject[] = [];

  const stagedRow = {
    id: STAGED_GIFT_ID,
    donation_id: DONATION_ID,
    donor_id: OLD_DONOR_ID,
    status: options.stagedStatus ?? "needs_review",
    review_reason: "manual review",
    receipt_status: "pending",
    crm_post_status: null,
    twenty_record_id: null,
    updated_at: STAGED_UPDATED_AT,
  };

  const donationRow = {
    id: DONATION_ID,
    tenant_id: TENANT_ID,
    donor_id: OLD_DONOR_ID,
    missionary_id: null,
    fund_id: null,
    amount: 5000,
    currency: "usd",
    status: "completed",
    donation_type: "one_time",
    payment_method: "card",
    is_recurring: false,
    recurring_interval: null,
    notes: null,
    stripe_payment_intent_id: "pi_test_1",
    stripe_charge_id: "ch_test_1",
    stripe_refund_ids: [],
    livemode: false,
    gift_date: "2026-12-01",
    campaign_id: null,
    pledge_id: null,
    processed_at: null,
    completed_at: "2026-12-01T07:00:00.000Z",
    failed_at: null,
    error_code: null,
    error_message: null,
    refunded_at: null,
    refund_amount: 0,
    source: "online",
    created_at: "2026-12-01T07:00:00.000Z",
    updated_at: "2026-12-01T07:00:00.000Z",
    intake_format: "line_based",
  };

  const tables = new Map<string, JsonObject[]>([
    [
      "contribution_approval_policies",
      options.approvalMode === "no_approval_required"
        ? [
            {
              ownership_mode: "no_approval_required",
              suppressed_gates: [],
              stronger_approval_categories: [],
            },
          ]
        : [],
    ],
    ["staged_gifts", [stagedRow]],
    ["donations", [donationRow]],
    [
      "donors",
      [
        {
          id: OLD_DONOR_ID,
          profile_id: null,
          name: "Alice Donor",
          email: "alice@example.test",
          phone: null,
          mobile: null,
          location: null,
          organization: null,
        },
      ],
    ],
    [
      "contribution_notification_policies",
      [{ donor_relink_mode: "suppressed" }],
    ],
    [
      "contribution_correction_requests",
      options.pendingRequest ? [options.pendingRequest] : [],
    ],
    ["tenant_stripe_keys", []],
    ["contribution_adjustments", []],
    ["contribution_corrections", []],
    ["contribution_operation_audit_events", []],
    ["audit_logs", []],
    ["staged_gift_allocations", []],
    ["posted_gifts", []],
    ["donation_crm_links", []],
  ]);

  const inserts = new Map([
    [
      "contribution_operation_audit_events",
      { rows: auditInserts, id: "audit-1" },
    ],
    ["contribution_corrections", { rows: correctionInserts, id: "corr-1" }],
    [
      "contribution_correction_requests",
      { rows: requestInserts, id: "request-1" },
    ],
  ]);

  const read = vi.fn<typeof fetch>(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);
    const name = z.string().parse(pathname.split("/").at(-1));

    if (pathname.includes("/rpc/")) {
      if (name === "mail_read_tenant_sender") {
        return Response.json(null);
      }

      if (name === "staff_contribution_list") {
        const params = await parsePostgrestJsonBody(
          init,
          z.record(z.string(), z.json()),
        );

        const rows = contributionListRows(
          tables.get("donations") ?? [],
          params,
        );

        return Response.json(
          new Headers(init?.headers).get("accept") ===
            "application/vnd.pgrst.object+json"
            ? (rows[0] ?? null)
            : rows,
        );
      }

      throw new Error(`Unexpected RPC ${name}`);
    }

    const insert = inserts.get(name);

    if (init?.method === "POST" && insert) {
      insert.rows.push(
        await parsePostgrestJsonBody(init, z.record(z.string(), z.json())),
      );

      return Response.json({ id: insert.id });
    }

    const rows = tables.get(name);

    if (!rows) {
      throw new Error(`Unexpected contribution table ${name}`);
    }

    if (
      new Headers(init?.headers).get("accept") ===
      "application/vnd.pgrst.object+json"
    ) {
      return Response.json(rows[0] ?? null);
    }

    return Response.json(rows);
  });

  onTestFinished(() => {
    for (const result of read.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected offline request", { cause: result.value });
      }
    }
  });

  const client = Object.assign(createFakeSupabaseClient(read), { read });

  return { client, auditInserts, correctionInserts, requestInserts };
}

function stubSession(
  tables: ReturnType<typeof makeAdminStub>["client"],
  rpc: (
    fn: string,
    args: JsonObject,
  ) => Promise<{ data: unknown; error: unknown }>,
) {
  const dispatch = vi.fn<typeof fetch>(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);

    if (
      !pathname.includes("/rpc/") ||
      pathname.endsWith("/rpc/staff_contribution_list")
    ) {
      return await tables.read(input, init);
    }

    const fn = z.string().parse(pathname.split("/").at(-1));

    if (fn === "staff_staged_gift_holds") {
      return Response.json([]);
    }

    if (
      fn !== "approve_and_post_staged_gift" &&
      fn !== "relink_staged_gift_donor"
    ) {
      throw new Error(`Unexpected RPC ${fn}`);
    }

    const args = await parsePostgrestJsonBody(
      init,
      z.record(z.string(), z.json()),
    );

    const { data, error } = await rpc(fn, args);

    return Response.json(error ?? data, { status: error === null ? 200 : 400 });
  });

  onTestFinished(() => {
    for (const result of dispatch.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected offline request", { cause: result.value });
      }
    }
  });
  stubCaller(
    {
      ...administrator,
      userId: USER_ID,
      tenantId: TENANT_ID,
      profileId: PROFILE_ID,
      email: null,
    },
    dispatch,
    "caller-jwt",
  );

  return observeClients();
}

function postAction(body: JsonObject) {
  return POST(
    new NextRequest(
      "http://localhost/api/admin/contribution-operations/actions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...callerHeaders(administrator, "caller-jwt"),
        },
        body: JSON.stringify(body),
      },
    ),
  );
}

describe("WP8b PR 2b contribution operations posting and relink commands", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("advertises approve_staged_gift as available for received and needs_review gifts even with external CRM posting retired", () => {
    for (const status of ["received", "needs_review"]) {
      const entries = buildContributionActionAvailability({
        stagedGift: {
          id: STAGED_GIFT_ID,
          status,
          receiptStatus: "pending",
        },
        paymentStatus: "completed",
      });

      const approve = entries.find(
        (entry) => entry.actionType === "approve_staged_gift",
      );

      expect(approve).toMatchObject({
        available: true,
        blockedReason: null,
        nextStep: null,
      });
    }

    expect(OPERATION_DEFINITIONS.approve_staged_gift.title).toBe(
      "Approve and post gift",
    );
    expect(contributionActionName("approve_staged_gift")).toBe(
      "Gift approval and posting",
    );
  });

  it("leaves approval and relink out of the shared action dependencies and maps their SQLSTATEs on the caller's session (D-18, AL-2681: the single gift route calls approve_and_post_staged_gift and the six-argument relink_staged_gift_donor itself, so the dependency factory no longer takes a session)", async () => {
    const { client: admin } = makeAdminStub({
      approvalMode: "no_approval_required",
    });

    const shared = createContributionActionDependencies(admin);
    expect("approveStagedGift" in shared).toBe(false);
    expect("relinkDonor" in shared).toBe(false);

    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: null,
        error: { code: "23514", message: "staged_gift_held" },
      })
      .mockResolvedValueOnce({
        data: null,
        error: { code: "42501", message: "forbidden" },
      });

    stubSession(admin, rpc);

    const held = await postAction({
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "approve_staged_gift",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
      idempotencyKey: IDEMPOTENCY_KEY,
      reason: "Held gift attempt",
      payload: {},
    });

    expect(held.status).toBe(409);
    expect(errorAnswer.parse(await held.json()).error).toBe(
      "This gift has an open hold that blocks posting. Resolve the hold before approving and posting.",
    );

    const forbidden = await postAction({
      contributionId: DONATION_ID,
      actionType: "donor_relink",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
      reason: "Unauthorized relink attempt",
      confirmationToken: "confirm-forbidden",
      payload: { donorId: NEW_DONOR_ID },
    });

    expect(forbidden.status).toBe(403);
    expect(errorAnswer.parse(await forbidden.json()).error).toBe(
      "You no longer have permission to run this action for this organization. Refresh the page or ask an administrator to check your access.",
    );
    expect(getAdminClient).not.toHaveBeenCalled();
  });

  it("refuses approve_staged_gift and donor_relink with 401 SESSION_REQUIRED when the request carries no Supabase session", async () => {
    const { client: admin } = makeAdminStub({
      approvalMode: "no_approval_required",
    });

    getAdminClient.mockReturnValue({ client: admin, error: null });
    vi.stubEnv("E2E_AUTH_BYPASS", "1");
    vi.stubEnv("ASYM_E2E_AUTH_SURFACE", "admin");

    const cookie = await createE2EAuthCookieValue({
      role: "admin",
      userId: USER_ID,
      tenantId: TENANT_ID,
      profileId: PROFILE_ID,
    });

    for (const body of [
      {
        contributionId: DONATION_ID,
        stagedGiftId: STAGED_GIFT_ID,
        actionType: "approve_staged_gift",
        reason: "Reviewed by finance",
        payload: {},
      },
      {
        contributionId: DONATION_ID,
        actionType: "donor_relink",
        reason: "Merged duplicate donor",
        confirmationToken: "confirm-1",
        payload: { donorId: NEW_DONOR_ID },
      },
    ]) {
      const count = observeClients();
      const start = count();

      const response = await POST(
        new NextRequest(
          "http://localhost/api/admin/contribution-operations/actions",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: `${E2E_AUTH_COOKIE_NAMES.admin}=${cookie}`,
              "x-asym-role-class": "staff",
            },
            body: JSON.stringify(body),
          },
        ),
      );

      expect(response.status).toBe(401);
      const json = codeAnswer.parse(await response.json());
      expect(json.code).toBe("SESSION_REQUIRED");
      expect(count() - start).toBe(1);
    }
  });

  it("executes POST approve_staged_gift via caller session RPC and answers with the posted gift as its audit reference (D-18, AL-2681: approve_and_post_staged_gift writes the staged_gift_posted audit row itself, so the route writes no service-role operation audit row)", async () => {
    const { client: admin, auditInserts } = makeAdminStub({});

    const rpc = vi.fn().mockResolvedValue({
      data: { posted_gift_id: "posted-1", duplicate: false },
      error: null,
    });

    const countClients = stubSession(admin, rpc);

    const response = await postAction({
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "approve_staged_gift",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
      idempotencyKey: IDEMPOTENCY_KEY,
      reason: "Checked allocations",
      payload: {},
    });

    const body = approveAnswer.parse(await response.json());

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(countClients()).toBe(2);
    expect(rpc).toHaveBeenCalledWith("approve_and_post_staged_gift", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_expected_updated_at: STAGED_UPDATED_AT,
      p_idempotency_key: IDEMPOTENCY_KEY,
      p_reason: "Checked allocations",
    });
    expect(body.result?.auditEventId).toBe("posted-1");
    expect(body.result?.idempotentReplay).toBe(false);
    expect(auditInserts).toHaveLength(0);
    expect(getAdminClient).not.toHaveBeenCalled();
  });

  it("executes POST donor_relink via caller session RPC when direct apply is permitted (D-18, AL-2681: the route calls the six-argument relink_staged_gift_donor with the screen's source surface and answers with the correction the command wrote)", async () => {
    const { client: admin } = makeAdminStub({
      approvalMode: "no_approval_required",
    });

    const rpc = vi.fn().mockResolvedValue({
      data: { correction_id: "corr-1", updated_at: STAGED_UPDATED_AT },
      error: null,
    });

    const countClients = stubSession(admin, rpc);

    const response = await postAction({
      contributionId: DONATION_ID,
      actionType: "donor_relink",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
      reason: "Merged duplicate donor",
      confirmationToken: "confirm-relink",
      payload: { donorId: NEW_DONOR_ID },
    });

    const body = relinkAnswer.parse(await response.json());

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(countClients()).toBe(2);
    expect(rpc).toHaveBeenCalledWith("relink_staged_gift_donor", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_donor_id: NEW_DONOR_ID,
      p_expected_updated_at: STAGED_UPDATED_AT,
      p_reason: "Merged duplicate donor",
      p_source_surface: "contribution_hub",
    });
    expect(body.result?.correctionId).toBe("corr-1");
    expect(getAdminClient).not.toHaveBeenCalled();
  });

  it("executes POST donor_relink directly via caller session RPC under default separation_of_duties policy without filing a correction request (D-18, AL-2681: relink_staged_gift_donor inserts the contribution_corrections row itself, so the route inserts none and returns the command's correction id)", async () => {
    const {
      client: admin,
      correctionInserts,
      requestInserts,
    } = makeAdminStub({
      approvalMode: "separation_of_duties",
    });

    const rpc = vi.fn().mockResolvedValue({
      data: { correction_id: "corr-1", updated_at: STAGED_UPDATED_AT },
      error: null,
    });

    const countClients = stubSession(admin, rpc);

    const response = await postAction({
      contributionId: DONATION_ID,
      actionType: "donor_relink",
      sourceSurface: "donor_crm_record",
      expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
      reason: "Merged duplicate donor",
      confirmationToken: "confirm-relink-sod",
      payload: { donorId: NEW_DONOR_ID },
    });

    const body = reviewedRelinkAnswer.parse(await response.json());

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(countClients()).toBe(2);
    expect(rpc).toHaveBeenCalledWith("relink_staged_gift_donor", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_donor_id: NEW_DONOR_ID,
      p_expected_updated_at: STAGED_UPDATED_AT,
      p_reason: "Merged duplicate donor",
      p_source_surface: "donor_crm_record",
    });
    expect(requestInserts).toHaveLength(0);
    expect(correctionInserts).toHaveLength(0);
    expect(body.result?.correctionId).toBe("corr-1");
    expect(body.result?.correctionRequestId).toBeUndefined();
    expect(body.result?.approvalStatus).not.toBe("pending_approval");
  });
});
