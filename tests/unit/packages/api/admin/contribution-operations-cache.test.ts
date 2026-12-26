import { expectUnusedAdminClient } from "../../../../fixtures/expect-unused-admin-client";
import "next/dist/server/node-environment-baseline";
import {
  actionWithDetail,
  inContributionRequest,
  invalidations,
  stubCaller,
} from "./contribution-route-fixture";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { administrator, callerHeaders } from "./organization-funds-fixture";
import type { Caller } from "./organization-funds-fixture";
import { NextRequest } from "next/server";
import { afterAll, assert, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as submitAction } from "../../../../../packages/api/src/admin/contribution-operations/route";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import type { ContributionDetailInput } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { z } from "zod";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

afterAll(expectUnusedAdminClient);

const actionAnswer = z.looseObject({
  result: z.looseObject({
    idempotentReplay: z.boolean().optional(),
    correctionId: z.string().optional(),
  }),
});

const loadContributionDetailMock =
  vi.fn<
    typeof import("../../../../../packages/api/src/admin/contribution-operations/store").loadContributionDetailFromSupabase
  >();

const submit = actionWithDetail(loadContributionDetailMock);

function POST(request: NextRequest) {
  return inContributionRequest(request, () => submit(request));
}

const rpcMock =
  vi.fn<
    Parameters<typeof import("./contribution-route-fixture").stubCommands>[2]
  >();

const DONATION_ID = "11111111-1111-4111-8111-111111111111";
const STAGED_GIFT_ID = "33333333-3333-4333-8333-333333333333";
const DONOR_ID = "55555555-5555-4555-8555-555555555555";
const REQUEST_KEY = "77777777-7777-4777-8777-777777777777";
const DISPATCH_ID = "88888888-8888-4888-8888-888888888888";
const STAGED_UPDATED_AT = "2026-12-01T07:15:30.123456+00:00";

const tenants = new Map([
  ["tenant-1", "10000000-0000-4000-8000-000000000001"],
  ["tenant-2", "10000000-0000-4000-8000-000000000002"],
]);

const primaryTenant = z.string().parse(tenants.get("tenant-1"));
let actor: Caller;

function useActor(tenantId: string, denied = false) {
  actor = { ...administrator, tenantId, email: "finance@example.test" };

  if (denied) {
    actor = { ...actor, role: "donor", staffRole: null, isTenantAdmin: false };
  }

  stubCaller(
    actor,
    async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);

      if (
        url.pathname === "/rest/v1/contribution_approval_policies" &&
        url.searchParams.get("tenant_id") === `eq.${tenantId}`
      ) {
        return Response.json([]);
      }

      if (
        url.pathname === "/rest/v1/donors" &&
        url.searchParams.get("id") === `eq.${DONOR_ID}`
      ) {
        return Response.json({
          id: DONOR_ID,
          status: "active",
          tenant_id: tenantId,
        });
      }

      const name = url.pathname.slice("/rest/v1/rpc/".length);

      if (
        !url.pathname.startsWith("/rest/v1/rpc/") ||
        ![
          "approve_and_post_staged_gift",
          "relink_staged_gift_donor",
          "request_receipt_resend",
        ].includes(name)
      ) {
        throw new Error("Unexpected session request");
      }

      const args = z
        .record(z.string(), z.json())
        .parse(await new Request(input, init).json());

      const { data, error } = await rpcMock(name, args);

      return Response.json(error ?? data, {
        status: error === null ? 200 : 400,
      });
    },
    "caller-jwt",
  );
}

function giftDetail(tenantId: string) {
  const source: ContributionDetailInput = {
    isLineBasedGift: true,
    donation: {
      id: DONATION_ID,
      tenantId,
      donorId: "donor-1",
      missionaryId: null,
      fundId: null,
      amount: 20_000,
      currency: "usd",
      status: "completed",
      donationType: "one_time",
      paymentMethod: "card",
      isRecurring: false,
      recurringInterval: null,
      notes: null,
      stripePaymentIntentId: null,
      stripeChargeId: null,
      giftDate: "2026-05-01",
      campaignId: null,
      pledgeId: null,
      processedAt: null,
      completedAt: null,
      failedAt: null,
      errorCode: null,
      errorMessage: null,
      refundedAt: null,
      refundAmount: 0,
      source: "online",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
    },
    donor: {
      id: "donor-1",
      profileId: null,
      name: "Giver",
      email: "donor@example.test",
      phone: null,
      location: null,
      organization: null,
    },
    stagedGift: {
      id: STAGED_GIFT_ID,
      status: "posted",
      receiptStatus: "sent",
      crmPostStatus: null,
      reviewReason: null,
      twentyRecordId: null,
      updatedAt: STAGED_UPDATED_AT,
    },
  };

  return buildContributionDetail(source);
}

function actionRequest(
  body: import("@asym/database/types").JsonObject,
): NextRequest {
  return new NextRequest(
    "https://admin.example.test/api/admin/contribution-operations/actions",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...callerHeaders(actor, "caller-jwt"),
      },
      body: JSON.stringify(body),
    },
  );
}

function sendReceipt(handler = submit) {
  const request = actionRequest({
    contributionId: DONATION_ID,
    stagedGiftId: STAGED_GIFT_ID,
    actionType: "resend_receipt",
    sourceSurface: "contribution_hub",
    idempotencyKey: REQUEST_KEY,
    payload: {},
  });

  return inContributionRequest(request, async () => {
    const work = workAsyncStorage.getStore();
    assert.isDefined(work);

    const scheduled = vi
      .spyOn(work.afterContext, "after")
      .mockImplementation(() => {});

    return { response: await handler(request), scheduled };
  });
}

function relinkRequest(): NextRequest {
  return actionRequest({
    contributionId: DONATION_ID,
    actionType: "donor_relink",
    sourceSurface: "contribution_hub",
    expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
    reason: "Merged duplicate donor",
    confirmationToken: "confirmed",
    payload: { donorId: DONOR_ID },
  });
}

function expectContributionInvalidation(tenantId: string) {
  expect(invalidations).toEqual([
    ["admin:contributions", "max"],
    [`admin:contributions:tenant:${tenantId}`, "max"],
    ["admin:contributions:list", "max"],
    ["admin:contributions:staged-gifts", "max"],
    ["admin:contributions:summary", "max"],
  ]);
}

function unreadableDetail() {
  const detail = giftDetail(primaryTenant);

  return {
    ...detail,
    get actionAvailability(): never {
      throw new Error("Projection unavailable");
    },
  };
}

describe("contribution route cache invalidation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useActor(primaryTenant);

    loadContributionDetailMock.mockImplementation(
      async ({ tenantId }: { tenantId: string }) => giftDetail(tenantId),
    );
    rpcMock.mockResolvedValue({
      data: { correction_id: "correction-1", updated_at: STAGED_UPDATED_AT },
      error: null,
    });
  });

  it.each(["tenant-1", "tenant-2"])(
    "invalidates Contributions after a receipt is queued for %s",
    async (label) => {
      const tenantId = z.string().parse(tenants.get(label));
      useActor(tenantId);
      rpcMock.mockResolvedValue({
        data: { outcome: "queued", dispatch_request_id: DISPATCH_ID },
        error: null,
      });

      const { response, scheduled } = await sendReceipt();
      expect(response.status).toBe(202);
      expect(actionAnswer.parse(await response.json()).result).toMatchObject({
        auditEventId: DISPATCH_ID,
        idempotentReplay: false,
        taskIds: [],
        providerOutcome: {
          provider: "resend",
          status: "queued",
          referenceId: DISPATCH_ID,
        },
        canonicalContribution: { id: DONATION_ID },
      });
      expect(rpcMock).toHaveBeenCalledExactlyOnceWith(
        "request_receipt_resend",
        expect.objectContaining({
          p_tenant_id: tenantId,
          p_request_key: REQUEST_KEY,
        }),
      );
      expect(scheduled).toHaveBeenCalledOnce();
      expectContributionInvalidation(tenantId);
    },
  );

  it.each([
    { status: 403, error: { code: "42501", message: "forbidden" } },
    {
      status: 409,
      error: { code: "23505", message: "receipt_resend_key_reused" },
    },
    { status: 503, error: { code: "XX000", message: "queue unavailable" } },
  ])(
    "keeps the cache when the resend command fails with $status",
    async ({ status, error }) => {
      rpcMock.mockResolvedValue({ data: null, error });

      const { response, scheduled } = await sendReceipt();
      expect(response.status).toBe(status);
      expect(rpcMock).toHaveBeenCalledExactlyOnceWith(
        "request_receipt_resend",
        expect.objectContaining({ p_tenant_id: primaryTenant }),
      );
      expect(scheduled).not.toHaveBeenCalled();
      expect(invalidations).toEqual([]);
    },
  );

  it("does not invalidate for a role-denied receipt resend", async () => {
    useActor(primaryTenant, true);
    const { response, scheduled } = await sendReceipt(submitAction);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: "Forbidden: requires admin.gifts.manage",
    });
    expect(scheduled).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalled();
    expect(invalidations).toEqual([]);
  });

  it("keeps the cache on a replay with a current receipt version", async () => {
    rpcMock.mockResolvedValue({
      data: {
        outcome: "replay",
        dispatch_request_id: DISPATCH_ID,
        current: { state: "not_due", facts_version: 3 },
      },
      error: null,
    });
    const { response, scheduled } = await sendReceipt();
    expect(response.status).toBe(202);
    expect(actionAnswer.parse(await response.json()).result).toMatchObject({
      idempotentReplay: true,
      receiptRequest: { state: "not_due", factsVersion: 3 },
    });
    expect(scheduled).not.toHaveBeenCalled();
    expect(invalidations).toEqual([]);
  });

  it("invalidates a queued resend before a later projection failure", async () => {
    rpcMock.mockResolvedValue({
      data: { outcome: "queued", dispatch_request_id: DISPATCH_ID },
      error: null,
    });
    loadContributionDetailMock
      .mockResolvedValueOnce(giftDetail(primaryTenant))
      .mockResolvedValueOnce(unreadableDetail());

    const { response, scheduled } = await sendReceipt();
    expect(response.status).toBe(500);
    expect(scheduled).toHaveBeenCalledOnce();
    expectContributionInvalidation(primaryTenant);
  });

  it("leaves the cache alone when a 500 prevents the command", async () => {
    loadContributionDetailMock.mockRejectedValueOnce(
      new Error("Cannot read receipt"),
    );
    const { response, scheduled } = await sendReceipt();
    expect(response.status).toBe(500);
    expect(scheduled).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalled();
    expect(invalidations).toEqual([]);
  });

  it.each(["tenant-1", "tenant-2"])(
    "invalidates Contributions after an applied direct action for %s (D-18, AL-2681: the applied action is a donor relink run on the caller's session, not a mocked shared executor)",
    async (label) => {
      const tenantId = z.string().parse(tenants.get(label));
      useActor(tenantId);

      const response = await POST(relinkRequest());

      expect(response.status).toBe(200);
      expect(actionAnswer.parse(await response.json()).result).toMatchObject({
        correctionId: "correction-1",
      });
      expect(rpcMock).toHaveBeenCalledWith(
        "relink_staged_gift_donor",
        expect.objectContaining({ p_tenant_id: tenantId }),
      );
      expectContributionInvalidation(tenantId);
    },
  );

  it.each([
    { status: 403, error: { code: "42501", message: "forbidden" } },
    {
      status: 409,
      error: { code: "40001", message: "staged_gift_stale_revision" },
    },
    { status: 500, error: { code: "XX000", message: "unexpected" } },
  ])(
    "does not invalidate when a direct action fails with $status (D-18, AL-2681: the failure is the session command's refusal)",
    async ({ status, error }) => {
      rpcMock.mockResolvedValue({ data: null, error });

      const response = await POST(relinkRequest());

      expect(response.status).toBe(status);
      expect(invalidations).toEqual([]);
    },
  );

  it("does not invalidate for a retired correction request, which runs no command (D-18, AL-2681: no single action waits for approval any more; a legacy correction answers 410 before any write)", async () => {
    const response = await POST(
      actionRequest({
        contributionId: DONATION_ID,
        actionType: "amount_correction",
        sourceSurface: "contribution_hub",
        reason: "Correct the recorded amount",
        confirmationToken: "confirmed",
        idempotencyKey: "correction-1",
        payload: { amountCents: 8000 },
      }),
    );

    expect(response.status).toBe(410);
    expect(rpcMock).not.toHaveBeenCalled();
    expect(invalidations).toEqual([]);
  });

  it.each([
    {
      label: "an approval the command reports as a duplicate",
      body: {
        contributionId: DONATION_ID,
        stagedGiftId: STAGED_GIFT_ID,
        actionType: "approve_staged_gift",
        sourceSurface: "contribution_hub",
        expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
        reason: "Checked allocations",
        payload: {},
      },
      status: 200,
      answer: { posted_gift_id: "posted-1", duplicate: true },
    },
    {
      label: "a receipt resend the command reports as a replay",
      body: {
        contributionId: DONATION_ID,
        stagedGiftId: STAGED_GIFT_ID,
        actionType: "resend_receipt",
        sourceSurface: "contribution_hub",
        idempotencyKey: REQUEST_KEY,
        payload: {},
      },
      status: 202,
      answer: { outcome: "replay", dispatch_request_id: DISPATCH_ID },
    },
  ])(
    "does not invalidate for an idempotent direct action replay: $label (D-18, AL-2681: replays now come from the session commands' own duplicate and replay answers)",
    async ({ body, answer, status }) => {
      rpcMock.mockResolvedValue({ data: answer, error: null });

      const response = await POST(actionRequest(body));

      expect(response.status).toBe(status);
      expect(
        actionAnswer.parse(await response.json()).result.idempotentReplay,
      ).toBe(true);
      expect(invalidations).toEqual([]);
    },
  );

  it("does not invalidate for a role-denied direct request", async () => {
    useActor(primaryTenant, true);

    const request = relinkRequest();

    const response = await inContributionRequest(request, () =>
      submitAction(request),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: "Forbidden: requires admin.gifts.manage",
    });
    expect(rpcMock).not.toHaveBeenCalled();
    expect(invalidations).toEqual([]);
  });

  it("invalidates an applied direct write before a later projection failure", async () => {
    loadContributionDetailMock
      .mockResolvedValueOnce(giftDetail(primaryTenant))
      .mockResolvedValueOnce(unreadableDetail());

    const response = await POST(relinkRequest());

    expect(response.status).toBe(500);
    expectContributionInvalidation(primaryTenant);
  });
});
