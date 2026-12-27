import { serviceClient, scopedClient } from "./staff-clients";
import { staffRequests, staffRpc } from "./staff-requests";
import type { Caller } from "./organization-funds-fixture";
import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import {
  approvePOST,
  autoPostingPATCH,
  relinkPOST,
  reviewPOST,
} from "../../../../../packages/api/src/admin/contributions/posting-commands";
import { PATCH as taxIdPATCH } from "../../../../../packages/api/src/admin/payment-accounts/tax-id";
import { PATCH as taxTimeZonePATCH } from "../../../../../packages/api/src/admin/payment-accounts/tax-time-zone";

const USER = "00000000-0000-4000-9000-000000000001";
const TENANT = "00000000-0000-4000-8000-0000000000a1";
const OTHER_TENANT = "00000000-0000-4000-8000-0000000000b2";
const ENTITY = "00000000-0000-4000-8000-00000000e001";
const GIFT = "00000000-0000-4000-8000-00000000g001".replace("g", "c");
const DONOR = "00000000-0000-4000-8000-00000000d001";
const FUND = "00000000-0000-4000-8000-00000000f001";
const IDEM = "00000000-0000-4000-8000-00000000a999";

const rpc =
  vi.fn<
    (name: string, args: unknown) => Promise<{ data: unknown; error: unknown }>
  >();

const staff = staffRequests(
  "caller-token",
  async (url, request) =>
    await staffRpc(url, request, USER, TENANT, async (name, args) => {
      if (
        ![
          "review_staged_gift_allocations",
          "relink_staged_gift_donor",
          "approve_and_post_staged_gift",
          "set_auto_posting_enabled",
          "set_legal_entity_tax_id",
          "set_legal_entity_tax_time_zone",
        ].includes(name)
      ) {
        throw new Error(`Unexpected posting RPC: ${name}`);
      }

      return await rpc(name, args);
    }),
);

function makeAuth(
  staffRole: "finance" | "development",
  isTenantAdmin = false,
): Caller {
  return {
    userId: USER,
    email: "staff@example.org",
    tenantId: TENANT,
    role: "staff",
    staffRole,
    isTenantAdmin,
    assignmentId: "00000000-0000-4000-8000-00000000a0a1",
    revision: "1",
    profileId: "00000000-0000-4000-8000-000000000001",
  };
}

function makeReq(method: "POST" | "PATCH", path: string, body: unknown) {
  return new NextRequest(`https://admin.example.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...staff.headers(),
    },
    body: JSON.stringify(body),
  });
}

async function callPosting(handler: typeof reviewPOST, request: NextRequest) {
  const forged = new NextRequest(request.clone());
  forged.headers.set("x-asym-tenant", OTHER_TENANT);
  const previousSessions = scopedClient.mock.calls.length;
  const previousCalls = rpc.mock.calls.length;
  const refused = await handler(forged);
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("x-asym-scope-refused"), "no_assignment");
  assert.lengthOf(scopedClient.mock.calls, previousSessions);
  assert.lengthOf(rpc.mock.calls, previousCalls);

  return await handler(request);
}

describe("WP8b PR 2a caller-token posting command routes", () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it("PATCH /api/admin/payment-accounts/tax-id enforces payments.manage_account, uses auth.tenantId, and calls set_legal_entity_tax_id on caller token", async () => {
    staff.select(makeAuth("development", false));

    const denied = await callPosting(
      taxIdPATCH,
      makeReq("PATCH", "/api/admin/payment-accounts/tax-id", {
        legalEntityId: ENTITY,
        taxId: "12-3456789",
        reason: "Verified IRS determination letter",
      }),
    );

    expect(denied.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();

    staff.select(makeAuth("finance", true));
    rpc.mockResolvedValue({
      data: {
        tenant_id: TENANT,
        legal_entity_id: ENTITY,
        country_code: "US",
        has_tax_id: true,
        changed: true,
      },
      error: null,
    });

    const ok = await callPosting(
      taxIdPATCH,
      makeReq("PATCH", "/api/admin/payment-accounts/tax-id", {
        legalEntityId: ENTITY,
        taxId: "12-3456789",
        reason: "Verified IRS determination letter",
      }),
    );

    expect(ok.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("set_legal_entity_tax_id", {
      p_tenant_id: TENANT,
      p_legal_entity_id: ENTITY,
      p_tax_id: "12-3456789",
      p_reason: "Verified IRS determination letter",
    });
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("PATCH /api/admin/payment-accounts/tax-time-zone enforces payments.manage_account, calls set_legal_entity_tax_time_zone on the caller's token, and answers a refused zone in plain words (AL-2671 FR-01)", async () => {
    staff.select(makeAuth("development", false));

    const body = {
      legalEntityId: ENTITY,
      timeZone: " America/Los_Angeles ",
      reason: "The ministry files its taxes in California",
    };

    const denied = await callPosting(
      taxTimeZonePATCH,
      makeReq("PATCH", "/api/admin/payment-accounts/tax-time-zone", body),
    );

    expect(denied.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();

    staff.select(makeAuth("finance", true));
    rpc.mockResolvedValueOnce({
      data: {
        tenant_id: TENANT,
        legal_entity_id: ENTITY,
        tax_time_zone: "America/Los_Angeles",
        changed: true,
      },
      error: null,
    });

    const ok = await callPosting(
      taxTimeZonePATCH,
      makeReq("PATCH", "/api/admin/payment-accounts/tax-time-zone", body),
    );

    expect(ok.status).toBe(200);
    await expect(ok.json()).resolves.toMatchObject({
      result: {
        tenant_id: TENANT,
        legal_entity_id: ENTITY,
        tax_time_zone: "America/Los_Angeles",
        changed: true,
      },
    });
    expect(rpc).toHaveBeenCalledWith("set_legal_entity_tax_time_zone", {
      p_tenant_id: TENANT,
      p_legal_entity_id: ENTITY,
      p_time_zone: "America/Los_Angeles",
      p_reason: "The ministry files its taxes in California",
    });

    rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "22023",
        message: "legal_entity_tax_time_zone_invalid",
      },
    });

    const refused = await callPosting(
      taxTimeZonePATCH,
      makeReq("PATCH", "/api/admin/payment-accounts/tax-time-zone", {
        ...body,
        timeZone: "america/los_angeles",
      }),
    );

    expect(refused.status).toBe(400);
    await expect(refused.json()).resolves.toMatchObject({
      error:
        "That is not a time zone the database knows. Choose one from the list.",
    });

    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0002", message: "legal_entity_not_found" },
    });

    const missing = await callPosting(
      taxTimeZonePATCH,
      makeReq("PATCH", "/api/admin/payment-accounts/tax-time-zone", body),
    );

    expect(missing.status).toBe(404);

    const callsBefore = rpc.mock.calls.length;

    const blank = await callPosting(
      taxTimeZonePATCH,
      makeReq("PATCH", "/api/admin/payment-accounts/tax-time-zone", {
        ...body,
        timeZone: "   ",
      }),
    );

    expect(blank.status).toBe(400);
    expect(rpc).toHaveBeenCalledTimes(callsBefore);
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("POST review, relink, approve and PATCH auto-posting enforce capabilities, bind auth.tenantId, and map SQLSTATEs without touching service_role", async () => {
    staff.select(makeAuth("development", false));

    for (const call of [
      () =>
        callPosting(
          reviewPOST,
          makeReq("POST", "/api/admin/contributions/review", {
            stagedGiftId: GIFT,
            allocations: [{ fund_id: FUND, amount: 5000 }],
            expectedUpdatedAt: "2026-11-30T10:00:00.000Z",
            reason: "Reviewing split",
          }),
        ),
      () =>
        callPosting(
          relinkPOST,
          makeReq("POST", "/api/admin/contributions/relink", {
            stagedGiftId: GIFT,
            donorId: DONOR,
            expectedUpdatedAt: "2026-11-30T10:00:00.000Z",
            reason: "Relinking donor",
          }),
        ),
      () =>
        callPosting(
          approvePOST,
          makeReq("POST", "/api/admin/contributions/approve", {
            stagedGiftId: GIFT,
            expectedUpdatedAt: "2026-11-30T10:00:00.000Z",
            idempotencyKey: IDEM,
            reason: "Approving gift",
          }),
        ),
      () =>
        callPosting(
          autoPostingPATCH,
          makeReq("PATCH", "/api/admin/contributions/auto-posting", {
            enabled: true,
            reason: "Turning on auto-posting",
          }),
        ),
    ]) {
      const res = await call();
      expect(res.status).toBe(403);
    }

    expect(rpc).not.toHaveBeenCalled();

    staff.select(makeAuth("finance", true));
    rpc.mockResolvedValueOnce({ data: { staged_gift_id: GIFT }, error: null });

    const revOk = await callPosting(
      reviewPOST,
      makeReq("POST", "/api/admin/contributions/review", {
        stagedGiftId: GIFT,
        allocations: [{ fund_id: FUND, amount: 5000 }],
        expectedUpdatedAt: "2026-11-30T10:00:00.000Z",
        reason: "Reviewing split",
      }),
    );

    expect(revOk.status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith("review_staged_gift_allocations", {
      p_tenant_id: TENANT,
      p_staged_gift_id: GIFT,
      p_allocations: [{ fund_id: FUND, amount: 5000 }],
      p_expected_updated_at: "2026-11-30T10:00:00.000Z",
      p_reason: "Reviewing split",
    });

    rpc.mockResolvedValueOnce({ data: { staged_gift_id: GIFT }, error: null });

    const relinkOk = await callPosting(
      relinkPOST,
      makeReq("POST", "/api/admin/contributions/relink", {
        stagedGiftId: GIFT,
        donorId: DONOR,
        expectedUpdatedAt: "2026-11-30T10:00:00.000Z",
        reason: "Relinking donor",
      }),
    );

    expect(relinkOk.status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith("relink_staged_gift_donor", {
      p_tenant_id: TENANT,
      p_staged_gift_id: GIFT,
      p_donor_id: DONOR,
      p_expected_updated_at: "2026-11-30T10:00:00.000Z",
      p_reason: "Relinking donor",
    });

    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "40001", message: "staged_gift_stale_revision" },
    });

    const stale = await callPosting(
      approvePOST,
      makeReq("POST", "/api/admin/contributions/approve", {
        stagedGiftId: GIFT,
        expectedUpdatedAt: "2026-11-30T10:00:00.000Z",
        idempotencyKey: IDEM,
        reason: "Approving gift",
      }),
    );

    expect(stale.status).toBe(409);

    rpc.mockResolvedValueOnce({
      data: { auto_posting_enabled: true, auto_posting_version: 2 },
      error: null,
    });

    const autoOk = await callPosting(
      autoPostingPATCH,
      makeReq("PATCH", "/api/admin/contributions/auto-posting", {
        enabled: true,
        reason: "Turning on auto-posting",
      }),
    );

    expect(autoOk.status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith("set_auto_posting_enabled", {
      p_tenant_id: TENANT,
      p_enabled: true,
      p_reason: "Turning on auto-posting",
    });
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("maps unparsable expectedUpdatedAt (SQLSTATE 22007) to 400 on review, relink and approve (R9b)", async () => {
    staff.select(makeAuth("finance", false));

    for (const [call] of [
      [
        () =>
          callPosting(
            reviewPOST,
            makeReq("POST", "/api/admin/contributions/review", {
              stagedGiftId: GIFT,
              allocations: [{ fund_id: FUND, amount: 5000 }],
              expectedUpdatedAt: "not-a-timestamp",
              reason: "Reviewing split",
            }),
          ),
      ],
      [
        () =>
          callPosting(
            relinkPOST,
            makeReq("POST", "/api/admin/contributions/relink", {
              stagedGiftId: GIFT,
              donorId: DONOR,
              expectedUpdatedAt: "not-a-timestamp",
              reason: "Relinking donor",
            }),
          ),
      ],
      [
        () =>
          callPosting(
            approvePOST,
            makeReq("POST", "/api/admin/contributions/approve", {
              stagedGiftId: GIFT,
              expectedUpdatedAt: "not-a-timestamp",
              idempotencyKey: IDEM,
              reason: "Approving gift",
            }),
          ),
      ],
    ] as const) {
      rpc.mockResolvedValueOnce({
        data: null,
        error: {
          code: "22007",
          message:
            'invalid input syntax for type timestamp with time zone: "not-a-timestamp"',
        },
      });
      const res = await call();
      expect(res.status).toBe(400);
    }
  });
});
