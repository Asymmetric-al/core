import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  recurringCaseAdoptPOST,
  recurringCommitmentsGET,
} from "../../../../../packages/api/src/admin/contributions";
import { recurringRoutes } from "../../../../../packages/api/src/admin/recurring/routes";

import type * as AuthModule from "../../../../../packages/auth/context";
import type { AuthContext } from "../../../../../packages/auth/context";

const TENANT = "10000000-0000-4000-8000-000000000001";
const GROUP = "20000000-0000-4000-8000-000000000001";
const LINE = "30000000-0000-4000-8000-000000000001";
const DONOR = "40000000-0000-4000-8000-000000000001";
const CASE = "50000000-0000-4000-8000-000000000001";
const OP = "60000000-0000-4000-8000-000000000001";
const KEY = "70000000-0000-4000-8000-000000000001";

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: h.auth,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => {
    throw new Error("monthly giving used the service key");
  },
}));

vi.mock("@asym/lib/audit/logger", () => ({ createAuditLogger: () => ({}) }));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (original) => ({
    ...(await original<object>()),
    createRequestSessionClient: async () => ({ rpc: h.rpc }),
    requestCarriesSupabaseSession: () => true,
  }),
);

function staff(
  staffRole: "finance" | "mobilizer" | null,
  isTenantAdmin = false,
  role: "staff" | "missionary" = "staff",
): AuthContext {
  return {
    userId: "00000000-0000-4000-9000-000000000001",
    email: "staff@example.test",
    tenantId: TENANT,
    role,
    profileId: "00000000-0000-4000-9000-000000000001",
    isAuthenticated: true,
    assignmentDenial: null,
    memberships: [
      { tenantId: TENANT, role, staffRole, isActive: true, isTenantAdmin },
    ],
    assignment: {
      assignmentId: "00000000-0000-4000-9000-0000000000a1",
      userId: "00000000-0000-4000-9000-000000000001",
      tenantId: TENANT,
      revision: "1",
      membershipRole: role,
      staffRole,
      isTenantAdmin,
    },
  };
}

const COMMITMENT = {
  group_id: GROUP,
  status: "past_due",
  revision: 3,
  ctrl_state: "managed",
  amount_cents: 5000,
  currency: "usd",
  lines: [
    {
      line_id: LINE,
      label: "Field worker",
      amount_cents: 5000,
      is_fee_cover: false,
    },
  ],
  giving_tz: "America/Chicago",
  anchor_date: "2027-01-31",
  next_date: "2027-03-31",
  invoice_status: "payment_failed",
  donor_id: DONOR,
  needs_proof: true,
  cases: [],
};

function get(query = "") {
  return new NextRequest(`http://localhost/api/admin/recurring${query}`, {
    headers: { authorization: "Bearer caller-token" },
  });
}

function post(path: string, body: unknown, key: string | null = KEY) {
  const headers = new Headers({
    authorization: "Bearer caller-token",
    "content-type": "application/json",
    "sec-fetch-site": "same-origin",
  });

  if (key) {
    headers.set("idempotency-key", key);
  }

  return new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const groupParams = { params: Promise.resolve({ groupId: GROUP }) };
const caseParams = { params: Promise.resolve({ caseId: CASE }) };

beforeEach(() => {
  h.auth.mockReset();
  h.rpc.mockReset();
});

describe("staff monthly commitments", () => {
  it("returns only the verified fee allocation or review state for each invoice and accepts older rows", async () => {
    h.auth.mockResolvedValue(staff("finance"));
    const fee = { line_id: crypto.randomUUID(), amount_cents: 180 };

    const invoice = {
      case_id: CASE,
      kind: "amount_mismatch",
      expected_cents: 5180,
      paid_cents: 5080,
      currency: "usd",
    };

    const cases = [
      { ...invoice, fee_cover: fee },
      { ...invoice, case_id: crypto.randomUUID(), fee_cover: "unverified" },
      { ...invoice, case_id: crypto.randomUUID() },
    ];

    const row = {
      ...COMMITMENT,
      amount_cents: 5210,
      lines: [
        ...COMMITMENT.lines,
        { ...fee, amount_cents: 210, label: "Fee cover", is_fee_cover: true },
      ],
      cases,
    };

    h.rpc.mockResolvedValue({
      data: [
        {
          ...row,
          cases: [
            {
              ...invoice,
              fee_cover: {
                ...fee,
                item_id: "si_internal",
                fund_id: crypto.randomUUID(),
              },
            },
            ...cases.slice(1),
          ],
        },
      ],
      error: null,
    });
    const response = await recurringCommitmentsGET(get());

    expect(response.status).toBe(200);
    expect((await response.json()).commitments).toEqual([row]);
  });

  it("reads on the caller's session with one lookahead row and says which actions the caller holds", async () => {
    h.auth.mockResolvedValue(staff("finance"));
    h.rpc.mockResolvedValue({ data: [COMMITMENT], error: null });

    const response = await recurringCommitmentsGET(
      get(`?donorId=${DONOR}&status=past_due`),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    await expect(response.json()).resolves.toEqual({
      commitments: [COMMITMENT],
      canCancel: true,
      canAdopt: false,
    });
    expect(h.rpc).toHaveBeenCalledWith("staff_recurring_commitments", {
      p_tenant: TENANT,
      p_donor: DONOR,
      p_status: "past_due",
      p_limit: 51,
    });
  });

  it("continues from the last displayed gift and keeps the donor and status filters", async () => {
    h.auth.mockResolvedValue(staff("finance"));

    const rows = Array.from({ length: 51 }, (_, index) => ({
      ...COMMITMENT,
      group_id: crypto.randomUUID(),
      needs_proof: false,
      donor_label: `Giver ${index}`,
    }));

    h.rpc
      .mockResolvedValueOnce({ data: rows, error: null })
      .mockResolvedValueOnce({ data: [rows[50]], error: null });
    const filter = `?donorId=${DONOR}&status=past_due`;
    const first = await recurringCommitmentsGET(get(filter));
    const after = rows[49]!.group_id;
    await expect(first.json()).resolves.toMatchObject({
      commitments: rows.slice(0, 50),
      nextCursor: after,
    });
    const next = await recurringCommitmentsGET(get(`${filter}&after=${after}`));
    await expect(next.json()).resolves.toEqual({
      commitments: [rows[50]],
      canCancel: true,
      canAdopt: false,
    });
    expect(h.rpc).toHaveBeenLastCalledWith("staff_recurring_commitments", {
      p_tenant: TENANT,
      p_donor: DONOR,
      p_status: `past_due@${after}`,
      p_limit: 51,
    });
  });

  it("refuses a malformed continuation before reading any commitments", async () => {
    h.auth.mockResolvedValue(staff("finance"));
    expect(
      (await recurringCommitmentsGET(get("?after=not-a-gift"))).status,
    ).toBe(400);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("refuses a missionary before any read", async () => {
    h.auth.mockResolvedValue(staff(null, false, "missionary"));

    const response = await recurringCommitmentsGET(get());

    expect(response.status).toBe(403);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("refuses an unknown status filter before any read", async () => {
    h.auth.mockResolvedValue(staff("finance"));

    const response = await recurringCommitmentsGET(get("?status=paused"));

    expect(response.status).toBe(400);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("does not show a row the contract does not describe", async () => {
    h.auth.mockResolvedValue(staff("finance"));
    h.rpc.mockResolvedValue({
      data: [{ ...COMMITMENT, amount_cents: 0 }],
      error: null,
    });

    const response = await recurringCommitmentsGET(get());

    expect(response.status).toBe(500);
  });
});

describe("staff cancel", () => {
  const path = `/api/admin/recurring/${GROUP}/cancel`;

  it("cancels with the reason, revision and request key, then sends the queued stop", async () => {
    const dispatch = { sendOperation: vi.fn().mockResolvedValue(undefined) };
    const { cancelPOST } = recurringRoutes({ dispatch });
    h.auth.mockResolvedValue(staff("finance"));

    const answer = {
      outcome: "stop_requested",
      group_id: GROUP,
      status: "stop_pending",
      revision: 4,
      op_id: OP,
    };

    h.rpc.mockResolvedValue({ data: answer, error: null });

    const response = await cancelPOST(
      post(path, { reason: "  Donor asked by phone  ", revision: 3 }),
      groupParams,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ result: answer });
    expect(h.rpc).toHaveBeenCalledWith("cancel_recurring_staff", {
      p_tenant: TENANT,
      p_group: GROUP,
      p_reason: "Donor asked by phone",
      p_rev: 3,
      p_key: KEY,
    });
    expect(dispatch.sendOperation).toHaveBeenCalledWith(OP);
  });

  it("keeps the recorded stop when the immediate send fails", async () => {
    const dispatch = {
      sendOperation: vi.fn().mockRejectedValue(new Error("provider down")),
    };

    const { cancelPOST } = recurringRoutes({ dispatch });
    h.auth.mockResolvedValue(staff("finance"));
    h.rpc.mockResolvedValue({
      data: {
        outcome: "stop_requested",
        group_id: GROUP,
        status: "stop_pending",
        revision: 4,
        op_id: OP,
      },
      error: null,
    });

    const response = await cancelPOST(
      post(path, { reason: "Donor asked", revision: 3 }),
      groupParams,
    );

    expect(response.status).toBe(200);
    expect(dispatch.sendOperation).toHaveBeenCalledExactlyOnceWith(OP);
    await expect(response.json()).resolves.toMatchObject({
      result: {
        outcome: "stop_requested",
        group_id: GROUP,
        status: "stop_pending",
        revision: 4,
        op_id: OP,
      },
    });
  });

  it("needs a reason of 3 to 500 characters and a request key", async () => {
    const { cancelPOST } = recurringRoutes();
    h.auth.mockResolvedValue(staff("finance"));

    expect(
      (await cancelPOST(post(path, { reason: "no", revision: 3 }), groupParams))
        .status,
    ).toBe(400);
    expect(
      (
        await cancelPOST(
          post(path, { reason: "Donor asked", revision: 3 }, null),
          groupParams,
        )
      ).status,
    ).toBe(400);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("refuses staff without the correction capability", async () => {
    const { cancelPOST } = recurringRoutes();
    h.auth.mockResolvedValue(staff("mobilizer"));

    const response = await cancelPOST(
      post(path, { reason: "Donor asked", revision: 3 }),
      groupParams,
    );

    expect(response.status).toBe(403);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["40001", 409, "This monthly gift changed. Reload it and try again."],
    [
      "55000",
      409,
      "Core no longer controls this monthly gift. Cancel it in the payment provider's dashboard.",
    ],
    ["P0002", 404, "Monthly gift not found."],
  ])("answers a refusal %s as %i", async (code, status, message) => {
    const { cancelPOST } = recurringRoutes();
    h.auth.mockResolvedValue(staff("finance"));
    h.rpc.mockResolvedValue({
      data: null,
      error: { code, message: "internal detail" },
    });

    const response = await cancelPOST(
      post(path, { reason: "Donor asked", revision: 3 }),
      groupParams,
    );

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ error: message });
  });
});

describe("adopting an invoice case", () => {
  const path = `/api/admin/recurring/invoice-cases/${CASE}/adopt`;
  const lines = [{ line_id: LINE, amount_cents: 4000 }];

  it("adopts the case as one gift at the amounts staff give", async () => {
    h.auth.mockResolvedValue(staff(null, true));

    const answer = {
      outcome: "adopted",
      case_id: CASE,
      donation_id: "80000000-0000-4000-8000-000000000001",
      staged_gift_id: "90000000-0000-4000-8000-000000000001",
    };

    h.rpc.mockResolvedValue({ data: answer, error: null });

    const response = await recurringCaseAdoptPOST(
      post(path, { lines, reason: "Paid amount confirmed" }),
      caseParams,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ result: answer });
    expect(h.rpc).toHaveBeenCalledWith("adopt_recurring_invoice_case", {
      p_tenant: TENANT,
      p_case: CASE,
      p_lines: lines,
      p_reason: "Paid amount confirmed",
    });
  });

  it("refuses staff without provider actions", async () => {
    h.auth.mockResolvedValue(staff("finance"));

    const response = await recurringCaseAdoptPOST(
      post(path, { lines, reason: "Paid amount confirmed" }),
      caseParams,
    );

    expect(response.status).toBe(403);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("reports a conflicting split with the allocation already recorded", async () => {
    h.auth.mockResolvedValue(staff(null, true));

    const result = {
      outcome: "allocation_conflict",
      case_id: CASE,
      donation_id: crypto.randomUUID(),
      staged_gift_id: crypto.randomUUID(),
      recorded_lines: [{ line_id: crypto.randomUUID(), amount_cents: 4000 }],
    };

    h.rpc.mockResolvedValue({ data: result, error: null });

    const response = await recurringCaseAdoptPOST(
      post(path, { lines, reason: "Confirmed by phone" }),
      caseParams,
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      result,
      error: expect.stringMatching(/already/i),
    });
    expect(h.rpc).toHaveBeenCalledOnce();
  });

  it("never reports an unreadable adoption outcome as success", async () => {
    h.auth.mockResolvedValue(staff(null, true));
    h.rpc.mockResolvedValue({
      data: {
        outcome: "other",
        case_id: CASE,
        donation_id: null,
        staged_gift_id: null,
      },
      error: null,
    });

    const response = await recurringCaseAdoptPOST(
      post(path, { lines, reason: "Confirmed by phone" }),
      caseParams,
    );

    expect(response.status).toBe(500);
  });
});
