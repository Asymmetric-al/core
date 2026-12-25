import { expectUnusedAdminClient } from "../../../../fixtures/expect-unused-admin-client";
import { resolveAssignmentCapabilities } from "../../../../../packages/auth/capabilities";
import { entryAt } from "../../../../../packages/api/tests/fixtures/defined";
import { NextRequest } from "next/server";
import { afterAll, aroundEach, describe, expect, it, vi } from "vitest";

import {
  recurringCaseAdoptPOST,
  recurringCommitmentsGET,
  recurringFollowUpClosePOST,
} from "../../../../../packages/api/src/admin/contributions";
import { recurringRoutes } from "../../../../../packages/api/src/admin/recurring/routes";

import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import { offlineFetch } from "../../../../../packages/api/tests/unit/offline-supabase";
import { callerHeaders, callerFetch } from "./organization-funds-fixture";
import type { Caller, rpcFetch } from "./organization-funds-fixture";
import { z } from "zod";

const TENANT = "10000000-0000-4000-8000-000000000001";
const GROUP = "20000000-0000-4000-8000-000000000001";
const LINE = "30000000-0000-4000-8000-000000000001";
const DONOR = "40000000-0000-4000-8000-000000000001";
const CASE = "50000000-0000-4000-8000-000000000001";
const OP = "60000000-0000-4000-8000-000000000001";
const KEY = "70000000-0000-4000-8000-000000000001";
const ITEM = "80000000-0000-4000-8000-000000000001";
const TASK = "90000000-0000-4000-8000-000000000001";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

afterAll(expectUnusedAdminClient);

const getAdminClient = vi.fn(() => {
  throw new Error("monthly giving used the service key");
});

aroundEach(async (run) => {
  await runWithOperationResources({ createAuditLogger, getAdminClient }, run);
});

function staff(
  staffRole: "finance" | "mobilizer" | null,
  isTenantAdmin = false,
  role: "staff" | "missionary" = "staff",
) {
  const identity: Caller = {
    userId: "00000000-0000-4000-9000-000000000001",
    profileId: "00000000-0000-4000-9000-000000000001",
    tenantId: TENANT,
    assignmentId: "00000000-0000-4000-9000-0000000000a1",
    revision: "1",
    role,
    email: "staff@example.test",
    staffRole,
    isTenantAdmin,
  };

  const rpc = vi.fn<Parameters<typeof rpcFetch>[1]>();

  const session = callerFetch(
    identity,
    async (url, request) => {
      if (
        request.method !== "POST" ||
        !url.pathname.startsWith("/rest/v1/rpc/")
      ) {
        throw new Error(`Unexpected monthly request ${url.pathname}`);
      }

      const args = z.record(z.string(), z.json()).parse(await request.json());

      const { data, error } = await rpc(
        url.pathname.slice("/rest/v1/rpc/".length),
        args,
      );

      return Response.json(error ?? data, {
        status: error === null ? 200 : 400,
      });
    },
    "caller-token",
  );

  offlineFetch((_url, request) => session(request));
  const authorization = callerHeaders(identity, "caller-token");

  function get(query = "") {
    return new NextRequest(`http://localhost/api/admin/recurring${query}`, {
      headers: authorization,
    });
  }

  function post(path: string, body: unknown, key: string | null = KEY) {
    const headers = new Headers({
      ...authorization,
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

  return { rpc, get, post };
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

const groupParams = { params: Promise.resolve({ groupId: GROUP }) };
const caseParams = { params: Promise.resolve({ caseId: CASE }) };

describe("staff monthly commitments", () => {
  it("returns only the verified fee allocation or review state for each invoice and accepts older rows", async () => {
    const { get, rpc } = staff("finance");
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

    rpc.mockResolvedValue({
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
    expect(getAdminClient).not.toHaveBeenCalled();

    const responseBody = z
      .object({ commitments: z.array(z.json()) })
      .parse(await response.json());

    expect(responseBody.commitments).toEqual([row]);
  });

  it("reads on the caller's session with one lookahead row and says which actions the caller holds", async () => {
    const { get, rpc } = staff("finance");
    rpc.mockResolvedValue({ data: [COMMITMENT], error: null });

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
    expect(rpc).toHaveBeenCalledWith("staff_recurring_commitments", {
      p_tenant: TENANT,
      p_donor: DONOR,
      p_status: "past_due",
      p_limit: 51,
    });
  });

  it.each([true, false, null])(
    "answers whether the giver asked to be anonymous (%s) and drops a key it does not know",
    async (isAnonymous) => {
      const { get, rpc } = staff("finance");
      const row = { ...COMMITMENT, is_anonymous: isAnonymous };

      rpc.mockResolvedValue({
        data: [{ ...row, a_later_key: "not read" }],
        error: null,
      });
      const response = await recurringCommitmentsGET(get());

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        commitments: [row],
      });
    },
  );

  it("continues from the last displayed gift and keeps the donor and status filters", async () => {
    const { get, rpc } = staff("finance");

    const rows = Array.from({ length: 51 }, (_, index) => ({
      ...COMMITMENT,
      group_id: crypto.randomUUID(),
      needs_proof: false,
      donor_label: `Giver ${index}`,
    }));

    rpc
      .mockResolvedValueOnce({ data: rows, error: null })
      .mockResolvedValueOnce({ data: [rows[50]], error: null });
    const filter = `?donorId=${DONOR}&status=past_due`;
    const first = await recurringCommitmentsGET(get(filter));
    const after = entryAt(rows, 49).group_id;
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
    expect(rpc).toHaveBeenLastCalledWith("staff_recurring_commitments", {
      p_tenant: TENANT,
      p_donor: DONOR,
      p_status: `past_due@${after}`,
      p_limit: 51,
    });
  });

  it("refuses a malformed continuation before reading any commitments", async () => {
    const { get, rpc } = staff("finance");
    expect(
      (await recurringCommitmentsGET(get("?after=not-a-gift"))).status,
    ).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a missionary before any read", async () => {
    const { get, rpc } = staff(null, false, "missionary");

    const response = await recurringCommitmentsGET(get());

    expect(response.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses an unknown status filter before any read", async () => {
    const { get, rpc } = staff("finance");

    const response = await recurringCommitmentsGET(get("?status=paused"));

    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not show a row the contract does not describe", async () => {
    const { get, rpc } = staff("finance");
    rpc.mockResolvedValue({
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
    const { post, rpc } = staff("finance");

    const answer = {
      outcome: "stop_requested",
      group_id: GROUP,
      status: "stop_pending",
      revision: 4,
      op_id: OP,
    };

    rpc.mockResolvedValue({ data: answer, error: null });

    const response = await cancelPOST(
      post(path, { reason: "  Donor asked by phone  ", revision: 3 }),
      groupParams,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ result: answer });
    expect(rpc).toHaveBeenCalledWith("cancel_recurring_staff", {
      p_tenant: TENANT,
      p_group: GROUP,
      p_reason: "Donor asked by phone",
      p_rev: 3,
      p_key: KEY,
    });
    expect(dispatch.sendOperation).toHaveBeenCalledWith(OP);
  });

  it("returns a stop recorded for a lost payment account without trying to send it", async () => {
    const dispatch = { sendOperation: vi.fn().mockResolvedValue(undefined) };
    const { cancelPOST } = recurringRoutes({ dispatch });
    const { post, rpc } = staff("finance");

    const answer = {
      outcome: "stop_recorded",
      group_id: GROUP,
      status: "stop_pending",
      revision: 4,
      op_id: OP,
    };

    rpc.mockResolvedValue({ data: answer, error: null });

    const response = await cancelPOST(
      post(path, { reason: "Guest asked by phone", revision: 3 }),
      groupParams,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ result: answer });
    expect(
      dispatch.sendOperation,
      "Core makes no call on an account it no longer controls",
    ).not.toHaveBeenCalled();
  });

  it("keeps the recorded stop when the immediate send fails", async () => {
    const dispatch = {
      sendOperation: vi.fn().mockRejectedValue(new Error("provider down")),
    };

    const { cancelPOST } = recurringRoutes({ dispatch });
    const { post, rpc } = staff("finance");
    rpc.mockResolvedValue({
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
    const { post, rpc } = staff("finance");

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
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses staff without the correction capability", async () => {
    const { cancelPOST } = recurringRoutes();
    const { post, rpc } = staff("mobilizer");

    const response = await cancelPOST(
      post(path, { reason: "Donor asked", revision: 3 }),
      groupParams,
    );

    expect(response.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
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
    const { post, rpc } = staff("finance");
    rpc.mockResolvedValue({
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

  it("requires the tenant administrator grant for the mobilizer to adopt", async () => {
    const admin = {
      tenantId: TENANT,
      assignmentId: "00000000-0000-4000-9000-0000000000a1",
      isTenantAdmin: true,
    };

    expect(
      resolveAssignmentCapabilities({
        ...admin,
        membershipRole: "staff",
        staffRole: null,
      }),
    ).toContain("contributions.use_provider_actions");
    expect(
      resolveAssignmentCapabilities({
        ...admin,
        membershipRole: "staff",
        staffRole: "mobilizer",
        isTenantAdmin: false,
      }),
    ).not.toContain("contributions.use_provider_actions");
    const { post, rpc } = staff("mobilizer");

    const response = await recurringCaseAdoptPOST(
      post(path, { lines, reason: "Paid amount confirmed" }),
      caseParams,
    );

    expect(response.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("adopts the case as one gift at the amounts staff give", async () => {
    const { post, rpc } = staff("mobilizer", true);

    const answer = {
      outcome: "adopted",
      case_id: CASE,
      donation_id: "80000000-0000-4000-8000-000000000001",
      staged_gift_id: "90000000-0000-4000-8000-000000000001",
    };

    rpc.mockResolvedValue({ data: answer, error: null });

    const response = await recurringCaseAdoptPOST(
      post(path, { lines, reason: "Paid amount confirmed" }),
      caseParams,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ result: answer });
    expect(rpc).toHaveBeenCalledWith("adopt_recurring_invoice_case", {
      p_tenant: TENANT,
      p_case: CASE,
      p_lines: lines,
      p_reason: "Paid amount confirmed",
    });
  });

  it("refuses staff without provider actions", async () => {
    const { post, rpc } = staff("finance");

    const response = await recurringCaseAdoptPOST(
      post(path, { lines, reason: "Paid amount confirmed" }),
      caseParams,
    );

    expect(response.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reports a conflicting split with the allocation already recorded", async () => {
    const { post, rpc } = staff("mobilizer", true);

    const result = {
      outcome: "allocation_conflict",
      case_id: CASE,
      donation_id: crypto.randomUUID(),
      staged_gift_id: crypto.randomUUID(),
      recorded_lines: [{ line_id: crypto.randomUUID(), amount_cents: 4000 }],
    };

    rpc.mockResolvedValue({ data: result, error: null });

    const response = await recurringCaseAdoptPOST(
      post(path, { lines, reason: "Confirmed by phone" }),
      caseParams,
    );

    expect(response.status).toBe(409);
    const conflict: unknown = expect.stringMatching(/already/i);
    await expect(response.json()).resolves.toMatchObject({
      result,
      error: conflict,
    });
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("never reports an unreadable adoption outcome as success", async () => {
    const { post, rpc } = staff("mobilizer", true);
    rpc.mockResolvedValue({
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

describe("closing a monthly gift follow-up", () => {
  const lastSeenAt = "2026-11-01T00:00:00.123456+00:00";
  const path = `/api/admin/recurring/follow-ups/${ITEM}/close`;
  const itemParams = { params: Promise.resolve({ itemId: ITEM }) };

  it.each([
    ["in_place", "settled"],
    ["not_in_place", "settled"],
    ["dismissed", "dismissed"],
    ["in_place", "already_closed"],
  ])(
    "records %s with its reason on the caller's session and returns %s",
    async (outcome, answered) => {
      const { post, rpc } = staff("finance");
      const answer = { outcome: answered, item_id: ITEM, task_id: TASK };
      rpc.mockResolvedValue({ data: answer, error: null });

      const response = await recurringFollowUpClosePOST(
        post(
          path,
          { lastSeenAt, outcome, reason: "  Checked in the dashboard  " },
          null,
        ),
        itemParams,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ result: answer });
      expect(rpc).toHaveBeenCalledExactlyOnceWith("close_monthly_follow_up", {
        p_tenant: TENANT,
        p_item: ITEM,
        p_last_seen_at: lastSeenAt,
        p_outcome: outcome,
        p_reason: "Checked in the dashboard",
      });
    },
  );

  it.each([
    [{ lastSeenAt, outcome: "in_place", reason: "no" }],
    [{ lastSeenAt, outcome: "in_place", reason: "x".repeat(501) }],
    [{ lastSeenAt, outcome: "in_place" }],
    [{ lastSeenAt, outcome: "received", reason: "Checked in the dashboard" }],
    [{ lastSeenAt, reason: "Checked in the dashboard" }],
    [{ outcome: "in_place", reason: "Checked in the dashboard" }],
    [
      {
        lastSeenAt: "yesterday",
        outcome: "in_place",
        reason: "Checked in the dashboard",
      },
    ],
  ])("refuses %j before it reaches the database", async (body) => {
    const { post, rpc } = staff("finance");

    const response = await recurringFollowUpClosePOST(
      post(path, body),
      itemParams,
    );

    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("needs a valid follow-up ID", async () => {
    const { post, rpc } = staff("finance");

    const response = await recurringFollowUpClosePOST(
      post(path, { lastSeenAt, outcome: "dismissed", reason: "Checked" }),
      { params: Promise.resolve({ itemId: "staged:1" }) },
    );

    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses staff without the correction capability", async () => {
    const { post, rpc } = staff("mobilizer");

    const response = await recurringFollowUpClosePOST(
      post(path, { lastSeenAt, outcome: "dismissed", reason: "Checked" }),
      itemParams,
    );

    expect(response.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    [
      "55000",
      409,
      "The payment provider can still charge this donor, so this can’t be recorded as not in place. Stop the charge with the payment provider first.",
    ],
    [
      "40001",
      409,
      "This follow-up changed after you opened it, so nothing was recorded. Check it again before you answer.",
    ],
    ["P0002", 404, "Follow-up not found."],
    [
      "PGRST202",
      409,
      "Follow-ups can’t be closed yet. Try again in a few minutes.",
    ],
  ])("answers a refusal %s as %i", async (code, status, message) => {
    const { post, rpc } = staff("finance");
    rpc.mockResolvedValue({
      data: null,
      error: { code, message: "internal detail" },
    });

    const response = await recurringFollowUpClosePOST(
      post(path, { lastSeenAt, outcome: "not_in_place", reason: "Checked" }),
      itemParams,
    );

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ error: message });
  });

  it.each([
    { outcome: "closed", item_id: ITEM, task_id: TASK },
    { outcome: "settled", item_id: CASE, task_id: TASK },
    null,
  ])("never reports the unreadable answer %j as success", async (data) => {
    const { post, rpc } = staff("finance");
    rpc.mockResolvedValue({ data, error: null });

    const response = await recurringFollowUpClosePOST(
      post(path, { lastSeenAt, outcome: "in_place", reason: "Checked" }),
      itemParams,
    );

    expect(response.status).toBe(500);
  });
});
