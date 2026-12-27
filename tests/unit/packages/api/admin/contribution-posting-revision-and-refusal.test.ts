import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import {
  administrator,
  callerFetch,
  contributionListRows,
} from "./organization-funds-fixture";
import type { Json } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NextRequest } from "next/server";
import {
  afterEach,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  describePostingCommandRefusal,
  isStaleContributionErrorMessage,
  RETURNED_GIFT_MESSAGE,
} from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { loadContributionDetailFromSupabase } from "../../../../../packages/api/src/admin/contribution-operations/operations";
import { POST } from "../../../../../packages/api/src/admin/contribution-operations/route";

import { z } from "zod";

const errorAnswer = z.looseObject({ error: z.string().optional() });

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handler(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

const getAdminClient = vi.fn(() => {
  throw new Error("Unexpected service-role client");
});

aroundEach(async (run) => {
  await runWithOperationResources({ createAuditLogger, getAdminClient }, run);
});

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const DONATION_ID = "22222222-2222-4222-8222-222222222222";
const STAGED_GIFT_ID = "33333333-3333-4333-8333-333333333333";
const OLD_DONOR_ID = "44444444-4444-4444-8444-444444444444";
const NEW_DONOR_ID = "55555555-5555-4555-8555-555555555555";
const PROFILE_ID = "66666666-6666-4666-8666-666666666666";
const USER_ID = "77777777-7777-4777-8777-777777777777";
const IDEMPOTENCY_KEY = "99999999-9999-4999-8999-999999999999";
const PAGE_UPDATED_AT = "2026-12-01T07:00:00.000000+00:00";
const FRESH_DB_UPDATED_AT = "2026-12-01T07:05:00.000000+00:00";

function tableTransport(options: {
  stagedUpdatedAt?: string;
  approvalMode?: "no_approval_required" | "separation_of_duties";
  pendingRequest?: Record<string, Json> | null;
}): typeof fetch {
  const stagedRow = {
    id: STAGED_GIFT_ID,
    donation_id: DONATION_ID,
    donor_id: OLD_DONOR_ID,
    status: "needs_review",
    review_reason: "manual review",
    receipt_status: "pending",
    crm_post_status: null,
    twenty_record_id: null,
    updated_at: options.stagedUpdatedAt ?? FRESH_DB_UPDATED_AT,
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
    stripe_payment_intent_id: "pi_r2_1",
    stripe_charge_id: "ch_r2_1",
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

  return async (input, init) => {
    const table = postgrestRequestUrl(input).pathname.slice("/rest/v1/".length);

    if (table === "contribution_approval_policies") {
      return Response.json(
        options.approvalMode === "no_approval_required"
          ? {
              ownership_mode: "no_approval_required",
              suppressed_gates: [],
              stronger_approval_categories: [],
            }
          : null,
      );
    }

    if (table === "donations") {
      return Response.json(donationRow);
    }

    if (table === "rpc/staff_gift_list") {
      return Response.json(contributionListRows([donationRow])[0]);
    }

    if (table === "staged_gifts") {
      return Response.json(stagedRow);
    }

    if (table === "posted_gifts") {
      return Response.json(null);
    }

    if (table === "donors") {
      return Response.json({
        id: OLD_DONOR_ID,
        profile_id: null,
        name: "Alice Donor",
        email: "alice@example.test",
        phone: null,
        mobile: null,
        location: null,
        organization: null,
      });
    }

    if (table === "contribution_correction_requests") {
      if (options.pendingRequest) {
        return Response.json(options.pendingRequest);
      }

      return Response.json([]);
    }

    if (
      table === "contribution_operation_audit_events" ||
      table === "contribution_corrections"
    ) {
      return Response.json(init?.method === "POST" ? { id: `${table}-1` } : []);
    }

    if (table === "contribution_notification_policies") {
      return Response.json({ donor_relink_mode: "suppressed" });
    }

    if (
      [
        "staged_gift_holds",
        "contribution_adjustments",
        "staged_gift_allocations",
        "rpc/line_based_gift_lines",
        "rpc/staff_gift_command_history",
      ].includes(table)
    ) {
      return Response.json([]);
    }

    throw new Error(`Unexpected action table ${table}`);
  };
}

const ALL_REFUSAL_CASES: {
  pgCode: string;
  rawMessage: string;
  expectedStatus: number;
  isStale: boolean;
}[] = [
  {
    pgCode: "40001",
    rawMessage: "staged_gift_stale_revision",
    expectedStatus: 409,
    isStale: true,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_already_posted",
    expectedStatus: 409,
    isStale: true,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_not_relinkable",
    expectedStatus: 409,
    isStale: true,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_refunded_or_closed",
    expectedStatus: 409,
    isStale: true,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_held",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_donor_required",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_unpaid",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_refund_reserved",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_deferred_event",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_allocations_unbalanced",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "legacy_staged_gift_refused",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_issuer_tax_time_zone_missing",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_payment_time_unknown",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23505",
    rawMessage: "approve_idempotency_key_conflict",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "55000",
    rawMessage: "read_committed_required",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "P0002",
    rawMessage: "staged_gift_not_found",
    expectedStatus: 404,
    isStale: false,
  },
  {
    pgCode: "P0002",
    rawMessage: "donor_not_found",
    expectedStatus: 404,
    isStale: false,
  },
  {
    pgCode: "P0002",
    rawMessage: "legal_entity_not_found",
    expectedStatus: 404,
    isStale: false,
  },
  {
    pgCode: "22023",
    rawMessage: "staged_gift_approve_reason_invalid",
    expectedStatus: 400,
    isStale: false,
  },
  {
    pgCode: "22023",
    rawMessage: "staged_gift_relink_reason_invalid",
    expectedStatus: 400,
    isStale: false,
  },
  {
    pgCode: "22023",
    rawMessage: "staged_gift_approve_input_invalid",
    expectedStatus: 400,
    isStale: false,
  },
  {
    pgCode: "22023",
    rawMessage: "staged_gift_relink_input_invalid",
    expectedStatus: 400,
    isStale: false,
  },
  {
    pgCode: "42501",
    rawMessage:
      "tenant_guard: the caller no longer holds the authority this command requires",
    expectedStatus: 403,
    isStale: false,
  },
  {
    pgCode: "42501",
    rawMessage: "tenant_guard: tenant mismatch",
    expectedStatus: 403,
    isStale: false,
  },
  {
    pgCode: "42501",
    rawMessage: "constructor",
    expectedStatus: 403,
    isStale: false,
  },
  {
    pgCode: "42501",
    rawMessage: "__proto__",
    expectedStatus: 403,
    isStale: false,
  },
];

function useSession(
  tables: typeof fetch,
  rpc: (
    fn: string,
    args: Record<string, Json>,
  ) => Promise<{ data: unknown; error: unknown }>,
) {
  vi.stubGlobal(
    "fetch",
    checkedFetch(
      callerFetch(
        {
          ...administrator,
          tenantId: TENANT_ID,
          userId: USER_ID,
          profileId: PROFILE_ID,
        },
        async ({ pathname }, request) => {
          if (
            !pathname.startsWith("/rest/v1/rpc/") ||
            pathname === "/rest/v1/rpc/line_based_gift_lines" ||
            pathname === "/rest/v1/rpc/staff_gift_command_history" ||
            pathname === "/rest/v1/rpc/staff_gift_list"
          ) {
            return await tables(request, {
              method: request.method,
              headers: request.headers,
            });
          }

          const fn = pathname.slice("/rest/v1/rpc/".length);

          if (fn === "staff_staged_gift_holds") {
            return Response.json([]);
          }

          if (
            fn !== "approve_and_post_staged_gift" &&
            fn !== "relink_staged_gift_donor"
          ) {
            throw new Error(`Unexpected action RPC ${fn}`);
          }

          const result = await rpc(
            fn,
            z.record(z.string(), z.json()).parse(await request.json()),
          );

          return result.error === null
            ? Response.json(result.data)
            : Response.json(result.error, { status: 400 });
        },
        "caller-jwt",
      ),
    ),
  );
}

function postAction(body: Record<string, Json>) {
  return POST(
    new NextRequest(
      "http://localhost/api/admin/contribution-operations/actions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer caller-jwt",
          "x-asym-role-class": "staff",
        },
        body: JSON.stringify(body),
      },
    ),
  );
}

describe("WP8b PR 2b R2 & R5: page-held staged gift revision and plain-sentence refusal map", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    const rejected = transportFailures.splice(0);

    if (rejected.length > 0) {
      throw new AggregateError(rejected, "Unexpected offline request");
    }
  });

  it("exposes stagedGift.updatedAt on loaded detail and changes detail.revision when staged_gifts.updated_at moves", async () => {
    const detailAtT0 = await loadContributionDetailFromSupabase({
      supabaseAdmin: createFakeSupabaseClient(
        tableTransport({ stagedUpdatedAt: PAGE_UPDATED_AT }),
      ),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    const detailAtT1 = await loadContributionDetailFromSupabase({
      supabaseAdmin: createFakeSupabaseClient(
        tableTransport({ stagedUpdatedAt: FRESH_DB_UPDATED_AT }),
      ),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    expect(detailAtT0.stagedGift?.updatedAt).toBe(PAGE_UPDATED_AT);
    expect(detailAtT1.stagedGift?.updatedAt).toBe(FRESH_DB_UPDATED_AT);
    expect(detailAtT0.revision).not.toBe(detailAtT1.revision);
  });

  it("passes caller-supplied expectedStagedGiftUpdatedAt directly to relink and approve RPCs instead of re-reading fresh updated_at (D-18, AL-2681: both commands now run from the single gift route on the caller's session, and relink takes the screen's source surface as its sixth argument)", async () => {
    const tables = tableTransport({ stagedUpdatedAt: FRESH_DB_UPDATED_AT });

    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: { correction_id: "corr-1", updated_at: FRESH_DB_UPDATED_AT },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { posted_gift_id: "posted-1", duplicate: false },
        error: null,
      });

    useSession(tables, rpc);

    const relink = await postAction({
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "donor_relink",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: PAGE_UPDATED_AT,
      reason: "Merged duplicate donor",
      confirmationToken: "confirm-relink-r2",
      payload: { donorId: NEW_DONOR_ID },
    });

    expect(relink.status, await relink.clone().text()).toBe(200);
    expect(rpc).toHaveBeenNthCalledWith(1, "relink_staged_gift_donor", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_donor_id: NEW_DONOR_ID,
      p_expected_updated_at: PAGE_UPDATED_AT,
      p_reason: "Merged duplicate donor",
      p_source_surface: "contribution_hub",
    });

    const approve = await postAction({
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "approve_staged_gift",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: PAGE_UPDATED_AT,
      idempotencyKey: IDEMPOTENCY_KEY,
      reason: "Verified donor and lines",
      payload: {},
    });

    expect(approve.status, await approve.clone().text()).toBe(200);
    expect(rpc).toHaveBeenNthCalledWith(2, "approve_and_post_staged_gift", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_expected_updated_at: PAGE_UPDATED_AT,
      p_idempotency_key: IDEMPOTENCY_KEY,
      p_reason: "Verified donor and lines",
    });

    const relinkWithoutRevision = await postAction({
      contributionId: DONATION_ID,
      actionType: "donor_relink",
      sourceSurface: "contribution_hub",
      reason: "Missing page revision",
      confirmationToken: "confirm-relink-missing",
      payload: { donorId: NEW_DONOR_ID },
    });

    expect(relinkWithoutRevision.status).toBe(400);

    const approveWithoutRevision = await postAction({
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "approve_staged_gift",
      sourceSurface: "contribution_hub",
      reason: "Missing page revision",
      payload: {},
    });

    expect(approveWithoutRevision.status).toBe(400);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(getAdminClient).not.toHaveBeenCalled();
  });

  it("forwards expectedStagedGiftUpdatedAt on POST approve_staged_gift and maps every 2a refusal code to a plain sentence (R5) (D-18, AL-2681: the route reads the gift on the caller's session, so the session stub now serves the detail tables)", async () => {
    for (const refusal of ALL_REFUSAL_CASES) {
      const tables = tableTransport({ stagedUpdatedAt: PAGE_UPDATED_AT });

      const rpc = vi.fn().mockResolvedValue({
        data: null,
        error: { code: refusal.pgCode, message: refusal.rawMessage },
      });

      useSession(tables, rpc);

      const response = await POST(
        new NextRequest(
          "http://localhost/api/admin/contribution-operations/actions",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: "Bearer caller-jwt",
              "x-asym-role-class": "staff",
            },
            body: JSON.stringify({
              contributionId: DONATION_ID,
              stagedGiftId: STAGED_GIFT_ID,
              actionType: "approve_staged_gift",
              sourceSurface: "contribution_hub",
              expectedStagedGiftUpdatedAt: PAGE_UPDATED_AT,
              idempotencyKey: IDEMPOTENCY_KEY,
              reason: "Checked allocations",
              payload: {},
            }),
          },
        ),
      );

      expect(response.status, refusal.rawMessage).toBe(refusal.expectedStatus);
      const body = errorAnswer.parse(await response.json());
      expect(body.error, refusal.rawMessage).toBeTruthy();
      expect(body.error, refusal.rawMessage).toMatch(/^[A-Z].+\.$/);
      expect(body.error, refusal.rawMessage).not.toContain(refusal.rawMessage);
      expect(body.error, refusal.rawMessage).not.toMatch(
        /\b(staged_gift_|donor_not_found|legal_entity_not_found|tenant_guard:)/,
      );
    }
  });

  it("answers staged_gift_refunded_or_closed with the neutral closed-or-refunded message that stays marked stale, while keeping the returned-gift message marked stale", async () => {
    const expectedNeutralMessage =
      "This gift cannot be posted: it has failed, been voided or refunded, or a refund on it is still open. Reload the latest detail to review its status.";

    const tables = tableTransport({ stagedUpdatedAt: PAGE_UPDATED_AT });

    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "23514", message: "staged_gift_refunded_or_closed" },
    });

    useSession(tables, rpc);

    const response = await postAction({
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "approve_staged_gift",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: PAGE_UPDATED_AT,
      idempotencyKey: IDEMPOTENCY_KEY,
      reason: "Checked allocations",
      payload: {},
    });

    expect(response.status).toBe(409);
    const body = errorAnswer.parse(await response.json());
    expect(body.error).toBe(expectedNeutralMessage);
    expect(isStaleContributionErrorMessage(expectedNeutralMessage)).toBe(true);
    expect(isStaleContributionErrorMessage(RETURNED_GIFT_MESSAGE)).toBe(true);
  });
});

describe("AL-2671 FR-01: a gift whose date is not resolved yet is refused in plain words", () => {
  it("tells staff to set the legal entity's tax time zone when the issuer has none", () => {
    expect(
      describePostingCommandRefusal(
        {
          code: "23514",
          message: "staged_gift_issuer_tax_time_zone_missing",
        },
        "Request failed.",
      ),
    ).toEqual({
      status: 409,
      message:
        "This gift's date cannot be set yet because its legal entity has no tax time zone. Set the tax time zone in Payments settings, then approve and post.",
      stale: false,
    });
  });

  it("says the payment time is unknown when no provider record dates the payment", () => {
    expect(
      describePostingCommandRefusal(
        { code: "23514", message: "staged_gift_payment_time_unknown" },
        "Request failed.",
      ),
    ).toEqual({
      status: 409,
      message:
        "This gift's date cannot be set because no payment record says when it was paid. Check the payment with the payment provider before posting.",
      stale: false,
    });
  });
});

describe("AL-2671 FR-103: an approval refused because the gift is already posted", () => {
  const PATTERNS_IN_TABS_OPENED_BEFORE_THE_NEW_WORDS = [
    /changed since you loaded/i,
    /another person changed this gift/i,
    /another person already posted this gift/i,
    /can no longer be relinked/i,
    /already been refunded, voided, or closed/i,
  ];

  const WORDS_OF_A_SERVER_NOT_YET_REPLACED =
    "Another person already posted this gift. Refresh the detail to view the posted gift.";

  beforeEach(() => {
    useSession(
      tableTransport({ stagedUpdatedAt: PAGE_UPDATED_AT }),
      vi.fn().mockResolvedValue({
        data: null,
        error: { code: "23514", message: "staged_gift_already_posted" },
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    const rejected = transportFailures.splice(0);

    if (rejected.length > 0) {
      throw new AggregateError(rejected, "Unexpected offline request");
    }
  });

  async function approveAnAlreadyPostedGift() {
    const response = await postAction({
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "approve_staged_gift",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: PAGE_UPDATED_AT,
      idempotencyKey: IDEMPOTENCY_KEY,
      payload: {},
    });

    const { error } = errorAnswer.parse(await response.json());

    return { status: response.status, words: error ?? "" };
  }

  it("says the gift is posted and to refresh, and names nobody, because the same person may have posted it (red: Another person already posted this gift)", async () => {
    const { status, words } = await approveAnAlreadyPostedGift();

    expect(status).toBe(409);
    expect(words).toMatch(/already posted/i);
    expect(words).toMatch(/refresh/i);
    expect(words).not.toMatch(/person|someone|somebody|colleague|else/i);
  });

  it("is read as a stale gift by a tab opened before the new words and by a new tab, so both refresh", async () => {
    const { words } = await approveAnAlreadyPostedGift();

    expect(words).not.toBe(WORDS_OF_A_SERVER_NOT_YET_REPLACED);
    expect(
      PATTERNS_IN_TABS_OPENED_BEFORE_THE_NEW_WORDS.some((pattern) =>
        pattern.test(words),
      ),
    ).toBe(true);
    expect(isStaleContributionErrorMessage(words)).toBe(true);
  });

  it("a new tab still reads the old words of a server not yet replaced as a stale gift", () => {
    expect(
      isStaleContributionErrorMessage(WORDS_OF_A_SERVER_NOT_YET_REPLACED),
    ).toBe(true);
  });
});

describe("ISM-20: Link donor refuses an archived donor without calling relink_staged_gift_donor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    const rejected = transportFailures.splice(0);

    if (rejected.length > 0) {
      throw new AggregateError(rejected, "Unexpected offline request");
    }
  });

  function tablesForArchivedChosenDonor() {
    const base = tableTransport({ stagedUpdatedAt: PAGE_UPDATED_AT });

    return async (
      input: Request | URL | string,
      init?: RequestInit,
    ): Promise<Response> => {
      const asRequest =
        input instanceof Request ? input : new Request(input, init);

      const url = new URL(asRequest.url);

      if (
        url.pathname === "/rest/v1/donors" &&
        url.searchParams.get("id")?.includes(NEW_DONOR_ID)
      ) {
        return Response.json({
          id: NEW_DONOR_ID,
          status: "archived",
          tenant_id: TENANT_ID,
        });
      }

      return await base(input, init);
    };
  }

  it("answers 409 with 'That donor is archived. Choose another donor.' and does not call relink_staged_gift_donor", async () => {
    const rpc = vi.fn();

    useSession(tablesForArchivedChosenDonor(), rpc);

    const response = await postAction({
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "donor_relink",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: PAGE_UPDATED_AT,
      reason: "Guest checkout gift from Ruth Ames",
      confirmationToken: "confirm-relink-archived",
      payload: { donorId: NEW_DONOR_ID },
    });

    expect(response.status).toBe(409);
    const body = errorAnswer.parse(await response.json());
    expect(body.error).toBe("That donor is archived. Choose another donor.");
    expect(
      rpc.mock.calls.some((call) => call[0] === "relink_staged_gift_donor"),
    ).toBe(false);
  });
});
