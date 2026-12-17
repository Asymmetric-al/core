import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { contributionDetailAnswerSchema } from "../../../../../packages/api/src/admin/contribution-operations/answers";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { resolveCorrectionApprovalPolicy } from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import {
  GET,
  POST,
  actionRequestSchema,
} from "../../../../../packages/api/src/admin/contribution-operations/route";

import type { ContributionDetailInput } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import type * as AuthContext from "@asym/auth/context";

type ReceiptAuth = {
  userId: string;
  email: string;
  tenantId: string;
  role: "staff";
  profileId: string;
  isAuthenticated: true;
  memberships: {
    tenantId: string;
    role: "staff";
    staffRole: "finance" | "communications" | "development";
    isActive: boolean;
  }[];
  assignment?: { tenantId: string; assignmentId: string };
};

type ReceiptInput = Parameters<
  typeof import("../../../../../packages/api/src/giving/receipts").sendStagedGiftReceipt
>[0];

const command = vi.hoisted(() => ({
  session: vi.fn(),
  authorize: vi.fn(),
  send: vi.fn<
    (input: ReceiptInput) => Promise<{ status: string; sendLogId?: string }>
  >(),
  mail: vi.fn<typeof fetch>(),
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (original) => ({
    ...(await original<object>()),
    createRequestSessionClient: command.session,
    requestCarriesSupabaseSession: () => true,
  }),
);

vi.mock(
  "../../../../../packages/api/src/giving/receipts",
  async (original) => ({
    ...(await original<object>()),
    sendStagedGiftReceipt: command.send,
  }),
);

const replayFixture = vi.hoisted(() => {
  const auditFilters: Record<string, string>[] = [];
  const adminFroms: string[] = [];

  return {
    key: "",
    gift: "80000000-0000-4000-8000-000000000003",
    parent: "80000000-0000-4000-8000-000000000004",
    audit: vi.fn(),
    auditFilters,
    adminFroms,
  };
});

const recordedDelivery = vi.hoisted(() => ({
  status: "complained",
  purpose: "receipt",
  source_id: "staged-1",
  error_code: null as string | null,
}));

const {
  getAuthContextMock,
  requireRoleMock,
  loadContributionDetailMock,
  loadCorrectionApprovalPolicyMock,
} = vi.hoisted(() => ({
  getAuthContextMock: vi.fn<() => Promise<ReceiptAuth>>(),
  requireRoleMock: vi.fn(),
  loadContributionDetailMock: vi.fn(),
  loadCorrectionApprovalPolicyMock: vi.fn(),
}));

function fixtureTable(table: string) {
  if (table === "posted_gifts") {
    return strictTableClient({
      posted_gifts: [
        {
          id: "posted-1",
          tenant_id: "tenant-1",
          donation_id: CONTRIBUTION_ID,
        },
        {
          id: "posted-foreign",
          tenant_id: "tenant-2",
          donation_id: CONTRIBUTION_ID,
        },
      ],
    }).from(table);
  }

  if (table === "gift_receipt_facts") {
    return strictTableClient({
      gift_receipt_facts: [
        {
          id: "facts-1",
          tenant_id: "tenant-1",
          posted_gift_id: "posted-1",
        },
        {
          id: "facts-foreign",
          tenant_id: "tenant-2",
          posted_gift_id: "posted-1",
        },
      ],
    }).from(table);
  }

  if (table === "contribution_receipt_snapshots") {
    throw new Error(
      "GET must not query retired contribution_receipt_snapshots",
    );
  }

  if (table === "contribution_operation_audit_events") {
    const filters: Record<string, string> = {};

    const seededRows: Record<string, string>[] = replayFixture.key
      ? [
          {
            id: "foreign-audit",
            tenant_id: "tenant-2",
            donation_id: CONTRIBUTION_ID,
            staged_gift_id: replayFixture.gift,
            operation: "resend_receipt",
            "downstream_effects->>linkedReceiptRequestKey": replayFixture.key,
            "downstream_effects->>reviewedDeliveryId": replayFixture.parent,
          },
          {
            id: "other-parent-audit",
            tenant_id: "tenant-1",
            donation_id: CONTRIBUTION_ID,
            staged_gift_id: replayFixture.gift,
            operation: "resend_receipt",
            "downstream_effects->>linkedReceiptRequestKey": replayFixture.key,
            "downstream_effects->>reviewedDeliveryId":
              "80000000-0000-4000-8000-0000000000ff",
          },
          {
            id: "original-audit",
            tenant_id: "tenant-1",
            donation_id: CONTRIBUTION_ID,
            staged_gift_id: replayFixture.gift,
            operation: "resend_receipt",
            "downstream_effects->>linkedReceiptRequestKey": replayFixture.key,
            "downstream_effects->>reviewedDeliveryId": replayFixture.parent,
          },
        ]
      : [];

    const query = {
      select: () => query,
      eq: (column: string, value: string) => {
        filters[column] = value;

        return query;
      },
      order: () => query,
      limit: () => query,
      maybeSingle: async () => {
        replayFixture.auditFilters.push({ ...filters });

        const match = seededRows.find((row) =>
          Object.entries(filters).every(
            ([column, value]) => row[column] === value,
          ),
        );

        return {
          data: match ? { id: match.id } : null,
          error: null,
        };
      },
    };

    return query;
  }

  if (table === "email_send_logs") {
    const current = {
      id: "80000000-0000-4000-8000-000000000001",
      tenant_id: "tenant-1",
      staged_gift_id: "staged-1",
      ...recordedDelivery,
      recipient_id: "donor-1",
      requested_at: "2026-01-01",
    };

    return strictTableClient({
      email_send_logs: [
        current,
        ...(replayFixture.key
          ? [
              {
                ...current,
                id: "child",
                staged_gift_id: replayFixture.gift,
                resend_of: replayFixture.parent,
                metadata: {
                  receipt_resend_request_key: replayFixture.key,
                },
                status: "sent",
                requested_at: "2027-01-01",
              },
            ]
          : []),
        {
          ...current,
          id: "other",
          tenant_id: "tenant-2",
          requested_at: "2026-02-01",
        },
        {
          ...current,
          id: "auth",
          purpose: "auth_recovery",
          requested_at: "2026-03-01",
        },
      ],
    }).from(table);
  }

  const answer =
    table === "donors"
      ? { data: { email: "donor@example.test", do_not_email: false } }
      : { data: null };

  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ ...answer, error: null }),
  };

  return chain;
}

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthContext>()),
  getAuthContext: getAuthContextMock,
  requireAuth: vi.fn(),
  requireRole: requireRoleMock,
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
}));

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/store",
  () => ({
    loadContributionDetailFromSupabase: loadContributionDetailMock,
    appendContributionOperationAuditEvent: replayFixture.audit,
  }),
);

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/operations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../../packages/api/src/admin/contribution-operations/operations")
    >()),
    loadCorrectionApprovalPolicy: loadCorrectionApprovalPolicyMock,
  }),
);

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "receipt-history-fixture");
});

afterAll(() => vi.unstubAllEnvs());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Receipt detail must never start a service-key table read. The SDK recorder observes from() even if its query is never awaited.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => {
      replayFixture.adminFroms.push(table);

      return fixtureTable(table);
    },
  }),
}));

const CONTRIBUTION_ID = "11111111-1111-4111-8111-111111111111";

const CURRENT_ADJUSTMENT_ID = "a0000000-0000-4000-8000-000000000002";

type CorrectionRequests = ContributionDetailInput["correctionRequests"];

function detail(input: {
  receiptStatus: string;
  paymentStatus?: string;
  posted?: boolean;
  stagedStatus?: string;
  correctionRequests?: CorrectionRequests;
  adjustments?: ContributionDetailInput["adjustments"];
}) {
  const source: ContributionDetailInput = {
    isLineBasedGift: input.posted ?? false,
    donation: {
      id: CONTRIBUTION_ID,
      tenantId: "tenant-1",
      donorId: "donor-1",
      missionaryId: null,
      fundId: null,
      amount: 20_000,
      currency: "usd",
      status: input.paymentStatus ?? "completed",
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
      id: "staged-1",
      status: input.stagedStatus ?? "posted",
      receiptStatus: input.receiptStatus,
      crmPostStatus: null,
      reviewReason: null,
      twentyRecordId: null,
    },
    correctionRequests: input.correctionRequests,
    adjustments: input.adjustments,
  };

  return buildContributionDetail(source);
}

function amountRequest(id: string, requestedByProfileId: string) {
  return {
    id,
    actionType: "amount_correction",
    status: "pending",
    reason: "Bank statement shows a different amount",
    requestedByProfileId,
    createdAt: "2026-05-02T00:00:00.000Z",
  };
}

const detailSession = {
  from: fixtureTable,
  rpc: async (
    fn: string,
  ): Promise<{
    data: import("@asym/database/types").Json[] | null;
    error: { message: string } | null;
  }> =>
    fn === "staff_receipt_delivery_states"
      ? { data: [], error: null }
      : { data: null, error: { message: `unexpected rpc ${fn}` } },
};

const detailAnswer = z.looseObject({
  contribution: z.looseObject({
    receiptDelivery: z.looseObject({}).nullish(),
    receiptFileVisible: z.boolean().optional(),
    canResolveHolds: z.boolean().optional(),
    correctionRequests: z.array(z.looseObject({})),
  }),
});

const heldDetailAnswer = z.looseObject({
  contribution: z.looseObject({
    stagedGift: z
      .looseObject({ holds: z.array(z.unknown()).optional() })
      .nullable(),
  }),
});

async function onSession() {
  const auth = await getAuthContextMock();

  getAuthContextMock.mockResolvedValue({
    ...auth,
    assignment: { tenantId: auth.tenantId, assignmentId: "assignment-1" },
  });
  command.session.mockResolvedValue(detailSession);
  replayFixture.adminFroms = [];
}

async function contributionOf(input: Parameters<typeof detail>[0]) {
  loadContributionDetailMock.mockResolvedValue(detail(input));
  await onSession();

  const response = await GET(
    new NextRequest(
      `https://admin.example.test/api/admin/contribution-operations/${CONTRIBUTION_ID}`,
    ),
    { params: Promise.resolve({ contributionId: CONTRIBUTION_ID }) },
  );

  expect(response.status).toBe(200);
  expect(replayFixture.adminFroms).toEqual([]);

  const body = detailAnswer.parse(await response.json());

  return body.contribution;
}

async function receiptDeliveryOf(input: Parameters<typeof detail>[0]) {
  return (await contributionOf(input)).receiptDelivery;
}

describe("admin/contribution-operations GET: the receipt delivery block", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    command.mail.mockRejectedValue(new Error("Unexpected delivery transport"));
    vi.stubGlobal("fetch", command.mail);
    replayFixture.key = "";
    replayFixture.parent = "80000000-0000-4000-8000-000000000004";
    replayFixture.adminFroms = [];
    Object.assign(recordedDelivery, {
      status: "complained",
      purpose: "receipt",
      source_id: "staged-1",
      error_code: null,
    });
    getAuthContextMock.mockResolvedValue({
      userId: "user-1",
      email: "finance@example.test",
      tenantId: "tenant-1",
      role: "staff",
      memberships: [
        {
          tenantId: "tenant-1",
          role: "staff",
          staffRole: "finance",
          isActive: true,
        },
      ],
      profileId: "profile-1",
      isAuthenticated: true,
    });
    loadCorrectionApprovalPolicyMock.mockResolvedValue(
      resolveCorrectionApprovalPolicy(null),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("never offers a historical delivery as the parent of an owed replacement", async () => {
    const rpc = vi.spyOn(detailSession, "rpc").mockResolvedValueOnce({
      data: [
        {
          contribution_id: CONTRIBUTION_ID,
          state: "owed",
          receipt_status: "pending",
          facts_version: 2,
          receipt_number: 21,
          attempted_at: null,
          next_attempt_at: null,
          reason: null,
          attempt_id: null,
        },
      ],
      error: null,
    });

    try {
      const answer = await contributionOf({ receiptStatus: "sent" });
      expect(answer).toMatchObject({
        receiptState: { state: "owed", factsVersion: 2 },
        receiptAttempt: null,
      });
    } finally {
      rpc.mockRestore();
    }
  });

  it("offers evidence on the server answer only for the receipt manager and current deliverable unknown receipt", async () => {
    Object.assign(recordedDelivery, { status: "unknown" });
    const answer = await contributionOf({ receiptStatus: "pending" });
    expect(
      contributionDetailAnswerSchema.parse({
        contribution: answer,
        requestId: "detail",
      }).contribution.receiptAttempt,
    ).toMatchObject({ reconciliation: { kind: "ordinary" } });
    const auth = await getAuthContextMock();
    getAuthContextMock.mockResolvedValue({
      ...auth,
      memberships: auth.memberships.map((m) => ({
        ...m,
        staffRole: "communications",
      })),
    });
    await expect(
      contributionOf({ receiptStatus: "pending" }),
    ).resolves.toMatchObject({
      receiptAttempt: null,
    });
  });

  it.each([
    { stagedStatus: "refunded", paymentStatus: "completed" },
    { stagedStatus: "posted", paymentStatus: "refunded" },
  ])(
    "withholds ordinary reconciliation for a refunded legacy gift with a previous sent receipt (%o)",
    async (state) => {
      Object.assign(recordedDelivery, { status: "unknown" });

      const contribution = await contributionOf({
        receiptStatus: "sent",
        ...state,
      });

      const { receiptAttempt } = contributionDetailAnswerSchema.parse({
        contribution,
        requestId: "read",
      }).contribution;

      expect(receiptAttempt?.status).toBe("unknown");
      expect(receiptAttempt?.reconciliation).toBeUndefined();
    },
  );

  it("retires corrected snapshot reconciliation while preserving read-only attempt state and holding unlinked posted corrections", async () => {
    Object.assign(recordedDelivery, {
      status: "unknown",
      purpose: "updated_receipt",
      source_id: "a0000000-0000-4000-8000-000000000003",
    });

    const adjustment: NonNullable<
      ContributionDetailInput["adjustments"]
    >[number] = {
      id: CURRENT_ADJUSTMENT_ID,
      adjustmentType: "amount_correction",
      status: "applied",
      effectiveValues: { amountCents: 25_000 },
      reason: "Correct amount",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      createdAt: "2026-05-02",
    };

    const input = {
      receiptStatus: "sent",
      adjustments: [adjustment],
    };

    const current = await contributionOf(input);

    const parsedCurrent = contributionDetailAnswerSchema.parse({
      contribution: current,
      requestId: "read",
    }).contribution;

    expect(parsedCurrent.receiptAttempt?.status).toBe("unknown");
    expect(parsedCurrent.receiptAttempt?.reconciliation).toBeUndefined();
    expect("legacyReceipt" in current).toBe(false);
    const posted = await contributionOf({ ...input, posted: true });

    const held = contributionDetailAnswerSchema.parse({
      contribution: posted,
      requestId: "read",
    }).contribution.receiptAttempt;

    expect(held?.postedFileUnlinked).toBe(true);
    expect(held?.reconciliation).toBeUndefined();
    Object.assign(recordedDelivery, {
      purpose: "receipt",
      source_id: "staged-1",
    });
    const superseded = await contributionOf(input);
    expect(
      contributionDetailAnswerSchema.parse({
        contribution: superseded,
        requestId: "read",
      }).contribution.receiptAttempt?.reconciliation,
    ).toBeUndefined();
  });

  it.each([
    ["40001", 409, "The delivery changed."],
    ["42501", 403, "Your active assignment"],
    ["42501", 401, "Sign in again.", "SESSION_EXPIRED"],
    ["42501", 403, "Confirm your identity", "FRESH_PROOF_REQUIRED"],
    ["P0002", 404, "No unknown receipt delivery"],
    ["22023", 400, "The provider evidence"],
  ])(
    "returns a safe staff refusal for %s without calling mail (D-18, AL-2681: the evidence now goes to request_receipt_resend on the caller's session, which records the non-delivery and queues the resend, so its refusal is the one mapped)",
    async (code, status, message, hint?) => {
      const auth = await getAuthContextMock();
      getAuthContextMock.mockResolvedValue({
        ...auth,
        assignment: { tenantId: "tenant-1", assignmentId: "active" },
      });

      const giftId = "80000000-0000-4000-8000-000000000003";
      const parentId = "80000000-0000-4000-8000-000000000004";

      const current = detail({ receiptStatus: "pending" });
      loadContributionDetailMock.mockResolvedValue({
        ...current,
        stagedGift: { ...current.stagedGift, id: giftId },
      });
      command.session.mockResolvedValue({ rpc: command.authorize });
      command.authorize.mockResolvedValue({
        data: null,
        error: { code, hint, message: "case-private-123" },
      });

      const response = await POST(
        new NextRequest(
          "http://localhost/api/admin/contribution-operations/actions",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              actionType: "resend_receipt",
              contributionId: CONTRIBUTION_ID,
              stagedGiftId: giftId,
              sourceSurface: "contribution_hub",
              payload: { resendOf: parentId },
              idempotencyKey: parentId,
              receiptEvidence: {
                kind: "provider_case",
                reference: "case-private-123",
                identifier: "exact",
              },
            }),
          },
        ),
      );

      const body = await response.text();
      expect(response.status, body).toBe(status);
      expect(body).toContain(message);

      expect(
        z.object({ code: z.string().optional() }).parse(JSON.parse(body)).code,
      ).toBe(hint);

      expect(body).not.toContain("case-private-123");
      expect(command.authorize).toHaveBeenCalledExactlyOnceWith(
        "request_receipt_resend",
        {
          p_tenant_id: "tenant-1",
          p_donation_id: CONTRIBUTION_ID,
          p_staged_gift_id: giftId,
          p_resend_of: parentId,
          p_request_key: parentId,
          p_source_surface: "contribution_hub",
          p_evidence: {
            kind: "provider_case",
            reference: "case-private-123",
            identifier: "exact",
          },
        },
      );
      expect(command.send).not.toHaveBeenCalled();
      expect(command.mail).not.toHaveBeenCalled();
    },
  );

  it.each(["other_role", "other_organization"])(
    "refuses %s before authorizing or sending",
    async (which) => {
      const auth = await getAuthContextMock();
      const tenant = which === "other_role" ? "tenant-1" : "tenant-2";
      getAuthContextMock.mockResolvedValue({
        ...auth,
        tenantId: tenant,
        memberships: auth.memberships.map((m) => ({
          ...m,
          tenantId: tenant,
          staffRole: which === "other_role" ? "communications" : "finance",
        })),
        assignment: { tenantId: tenant, assignmentId: "active" },
      });
      command.session.mockResolvedValue({ rpc: command.authorize });
      loadContributionDetailMock.mockResolvedValue({
        ...detail({ receiptStatus: "pending" }),
        stagedGift: null,
      });
      const id = "80000000-0000-4000-8000-000000000004";

      const response = await POST(
        new NextRequest(
          "http://localhost/api/admin/contribution-operations/actions",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              actionType: "resend_receipt",
              contributionId: CONTRIBUTION_ID,
              stagedGiftId: id,
              sourceSurface: "contribution_hub",
              payload: { resendOf: id },
              idempotencyKey: id,
              receiptEvidence: {
                kind: "provider_case",
                reference: "case-abc",
                identifier: "exact",
              },
            }),
          },
        ),
      );

      expect(response.status, await response.text()).toBe(
        which === "other_role" ? 403 : 404,
      );
      expect(command.authorize).not.toHaveBeenCalled();
      expect(command.send).not.toHaveBeenCalled();
    },
  );

  it("replays the same linked action by its request key, and refuses a screen whose revision changed before anything is queued (D-18, AL-2681: the replay is now the ledger's answer to the same request key, and the stale-revision 409 holds for every key, as for the other actions)", async () => {
    replayFixture.key = "80000000-0000-4000-8000-000000000009";
    const auth = await getAuthContextMock();
    getAuthContextMock.mockResolvedValue({
      ...auth,
      assignment: { tenantId: "tenant-1", assignmentId: "active" },
    });
    const current = detail({ receiptStatus: "sent" });
    loadContributionDetailMock.mockResolvedValue({
      ...current,
      stagedGift: { ...current.stagedGift, id: replayFixture.gift },
      revision: "after-send",
    });
    command.session.mockResolvedValue({ rpc: command.authorize });
    command.authorize.mockResolvedValue({
      data: {
        outcome: "replay",
        dispatch_request_id: "80000000-0000-4000-8000-00000000000a",
      },
      error: null,
    });

    const send = (key: string, expectedRevision?: string) =>
      POST(
        new NextRequest(
          "http://localhost/api/admin/contribution-operations/actions",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              actionType: "resend_receipt",
              contributionId: CONTRIBUTION_ID,
              stagedGiftId: replayFixture.gift,
              sourceSurface: "donor_crm_record",
              expectedRevision,
              payload: { resendOf: replayFixture.parent },
              idempotencyKey: key,
              receiptEvidence: {
                kind: "provider_case",
                reference: "case-abc",
                identifier: "exact",
              },
            }),
          },
        ),
      );

    expect((await send(replayFixture.parent, "before-send")).status).toBe(409);
    expect((await send(replayFixture.key, "before-send")).status).toBe(409);
    expect(command.authorize).not.toHaveBeenCalled();

    const response = await send(replayFixture.key);
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({
      result: {
        idempotentReplay: true,
        auditEventId: "80000000-0000-4000-8000-00000000000a",
      },
    });
    expect(command.authorize).toHaveBeenCalledExactlyOnceWith(
      "request_receipt_resend",
      expect.objectContaining({
        p_request_key: replayFixture.key,
        p_resend_of: replayFixture.parent,
        p_source_surface: "donor_crm_record",
      }),
    );
    expect(command.send).not.toHaveBeenCalled();
    expect(replayFixture.audit).not.toHaveBeenCalled();
    expect(replayFixture.adminFroms).toEqual([]);
  });

  it("normalizes uppercase resendOf UUID at the request boundary before replay matching and audit lookup (T8) (D-18, AL-2681: the lower-case parent now reaches request_receipt_resend, whose ledger context the replay matches)", async () => {
    replayFixture.key = "80000000-0000-4000-8000-000000000009";
    replayFixture.parent = "80000000-0000-4000-8000-00000000abcd";
    const upperParent = replayFixture.parent.toUpperCase();

    const parsed = actionRequestSchema.parse({
      actionType: "resend_receipt",
      contributionId: CONTRIBUTION_ID,
      stagedGiftId: replayFixture.gift,
      sourceSurface: "contribution_hub",
      payload: { resendOf: upperParent },
      idempotencyKey: replayFixture.key,
      receiptEvidence: {
        kind: "provider_case",
        reference: "case-abc",
        identifier: "exact",
      },
    });

    expect(parsed.payload.resendOf).toBe(replayFixture.parent);

    const auth = await getAuthContextMock();
    getAuthContextMock.mockResolvedValue({
      ...auth,
      assignment: { tenantId: "tenant-1", assignmentId: "active" },
    });
    const current = detail({ receiptStatus: "sent" });
    loadContributionDetailMock.mockResolvedValue({
      ...current,
      stagedGift: { ...current.stagedGift, id: replayFixture.gift },
      revision: "after-send",
    });
    command.session.mockResolvedValue({ rpc: command.authorize });
    command.authorize.mockResolvedValue({
      data: {
        outcome: "replay",
        dispatch_request_id: "80000000-0000-4000-8000-00000000000a",
      },
      error: null,
    });

    const response = await POST(
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/actions",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            actionType: "resend_receipt",
            contributionId: CONTRIBUTION_ID,
            stagedGiftId: replayFixture.gift,
            sourceSurface: "contribution_hub",
            payload: { resendOf: upperParent },
            idempotencyKey: replayFixture.key,
            receiptEvidence: {
              kind: "provider_case",
              reference: "case-abc",
              identifier: "exact",
            },
          }),
        },
      ),
    );

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({
      result: { idempotentReplay: true },
    });
    expect(command.authorize).toHaveBeenCalledExactlyOnceWith(
      "request_receipt_resend",
      expect.objectContaining({
        p_resend_of: replayFixture.parent,
        p_request_key: replayFixture.key,
      }),
    );
    expect(command.send).not.toHaveBeenCalled();
    expect(command.mail).not.toHaveBeenCalled();
    expect(replayFixture.adminFroms).toEqual([]);
  });

  it("refuses an evidence command without a parent, an idempotency key or provider proof (D-18, AL-2681: a live action now names its source surface, so the accepted body carries one)", () => {
    const id = "80000000-0000-4000-8000-000000000001";

    const body = {
      actionType: "resend_receipt",
      contributionId: id,
      stagedGiftId: id,
      sourceSurface: "contribution_hub",
      payload: { resendOf: id },
      idempotencyKey: id,
      receiptEvidence: {
        kind: "provider_case",
        identifier: "exact-key",
        reference: "case-327",
      },
    };

    expect(actionRequestSchema.parse(body)).toMatchObject(body);

    for (const input of [
      { ...body, idempotencyKey: null },
      { ...body, payload: {} },
      {
        ...body,
        receiptEvidence: {
          kind: "donor_report",
          identifier: "exact-key",
          reference: "donor",
        },
      },
      { ...body, receiptEvidence: { ...body.receiptEvidence, reference: "" } },
      { ...body, receiptEvidence: { ...body.receiptEvidence, identifier: "" } },
    ]) {
      expect(actionRequestSchema.safeParse(input).success).toBe(false);
    }
  });

  it("passes the recorded corrected-PDF refusal through the detail parser only for receipt managers", async () => {
    Object.assign(recordedDelivery, {
      status: "not_sent",
      error_code: "corrected_receipt_file_unavailable",
    });
    const contribution = await contributionOf({ receiptStatus: "sent" });

    const answer = contributionDetailAnswerSchema.parse({
      requestId: "read",
      contribution,
    });

    expect(answer.contribution.receiptAttempt).toMatchObject({
      refusal: "corrected_receipt_file_unavailable",
    });
    const auth = await getAuthContextMock();
    getAuthContextMock.mockResolvedValue({
      ...auth,
      memberships: auth.memberships.map((m) => ({
        ...m,
        staffRole: "communications",
      })),
    });
    await expect(
      contributionOf({ receiptStatus: "sent" }),
    ).resolves.toMatchObject({
      receiptAttempt: null,
    });
  });

  it("the detail parser retains the authorized receipt download and reviewed delivery reference", async () => {
    const contribution = await contributionOf({ receiptStatus: "sent" });

    const attempt = {
      id: "80000000-0000-4000-8000-000000000001",
      status: "complained",
    };

    expect(contribution).toMatchObject({
      receiptAttempt: attempt,
      receiptFileVisible: true,
    });

    const parsed = contributionDetailAnswerSchema.parse({
      requestId: "detail",
      contribution: {
        ...contribution,
        receiptFileVisible: true,
        receiptAttempt: attempt,
      },
    });

    expect(parsed.contribution).toMatchObject({
      receiptFileVisible: true,
      receiptAttempt: attempt,
    });
  });

  it("omits legacyReceipt and never queries snapshots while keeping read-only receiptAttempt and receiptFileVisible", async () => {
    const contribution = await contributionOf({
      receiptStatus: "sent",
      adjustments: [
        {
          id: CURRENT_ADJUSTMENT_ID,
          adjustmentType: "amount_correction",
          status: "applied",
          effectiveValues: { amountCents: 25_000 },
          reason: "Corrected amount",
          actorProfileId: "finance",
          sourceSurface: "contribution_hub",
          createdAt: "2026-05-01T01:00:00Z",
        },
      ],
    });

    const answer = contributionDetailAnswerSchema.parse({
      requestId: "detail",
      contribution,
    });

    expect("legacyReceipt" in contribution).toBe(false);
    expect(answer.contribution.receiptDelivery).toBeNull();
    expect(answer.contribution.receiptFileVisible).toBe(true);
    expect(answer.contribution.receiptAttempt).toMatchObject({
      id: "80000000-0000-4000-8000-000000000001",
      status: "complained",
    });
  });

  it.each([true, false, undefined])(
    "preserves the no-contact flag (%s) when the client reads a contribution",
    async (doNotContact) => {
      const contribution = await contributionOf({ receiptStatus: "sent" });

      const donor = {
        email: "donor@example.test",
        doNotEmail: false,
        ...(doNotContact === undefined ? undefined : { doNotContact }),
      };

      const body = contributionDetailAnswerSchema.parse({
        requestId: "req-contact",
        contribution: {
          ...contribution,
          receiptDelivery: {
            options: [],
            defaultChoice: null,
            deferReasonRequired: true,
            requireDeliveryAction: false,
            donor,
          },
        },
      });

      expect(body.contribution.receiptDelivery?.donor).toEqual(donor);
    },
  );

  it.each([
    { receiptStatus: "pending" },
    { receiptStatus: "failed" },
    { receiptStatus: "sent" },
    { receiptStatus: "not_required" },
    { receiptStatus: "suppressed" },
    { receiptStatus: "pending", paymentStatus: "processing" },
    { receiptStatus: "failed", paymentStatus: "processing" },
  ])(
    "GET returns null receiptDelivery for every receipt status after snapshot retirement: %o",
    async (input) => {
      await expect(receiptDeliveryOf(input)).resolves.toBeNull();
    },
  );

  it("GET answers each legacy correction request with its id, action, status, reason, requester id and time alone: no decision flag, requester name, proposed change or receipt proposal", async () => {
    const answered = await contributionOf({
      receiptStatus: "sent",
      correctionRequests: [
        amountRequest("request-own", "profile-1"),
        amountRequest("request-other", "profile-2"),
      ],
    });

    expect(answered.correctionRequests).toEqual(
      ["request-own", "request-other"].map((id) => ({
        id,
        actionType: "amount_correction",
        status: "pending",
        reason: "Bank statement shows a different amount",
        requestedByProfileId: id === "request-own" ? "profile-1" : "profile-2",
        createdAt: "2026-05-02T00:00:00.000Z",
      })),
    );
  });

  it("(note 9) GET answers receiptFileVisible true for staff who hold the organization's PDF capability, with or without a delivery block", async () => {
    expect(
      (await contributionOf({ receiptStatus: "sent" })).receiptFileVisible,
    ).toBe(true);
    expect(
      (await contributionOf({ receiptStatus: "not_required" }))
        .receiptFileVisible,
    ).toBe(true);
  });

  it("(note 9) GET answers receiptFileVisible false for staff without the organization's PDF capability", async () => {
    getAuthContextMock.mockResolvedValue({
      userId: "user-2",
      email: "care@example.test",
      tenantId: "tenant-1",
      role: "staff",
      memberships: [
        {
          tenantId: "tenant-1",
          role: "staff",
          staffRole: "development",
          isActive: true,
        },
      ],
      profileId: "profile-2",
      isAuthenticated: true,
    });
    expect(
      (await contributionOf({ receiptStatus: "sent" })).receiptFileVisible,
    ).toBe(false);
    expect(
      (await contributionOf({ receiptStatus: "not_required" }))
        .receiptFileVisible,
    ).toBe(false);
  });

  it("(AL-2681) GET answers canResolveHolds true for finance staff who hold contributions.apply_corrections, and the answer schema keeps it", async () => {
    const contribution = await contributionOf({
      receiptStatus: "pending",
      stagedStatus: "needs_review",
    });

    expect(
      contributionDetailAnswerSchema.parse({
        contribution,
        requestId: "detail",
      }).contribution.canResolveHolds,
    ).toBe(true);
  });

  it.each(["refunded", "voided", "failed"])(
    "(AL-2681) GET answers canResolveHolds false on a %s gift, even for finance staff, because a closed gift's holds stay as evidence",
    async (stagedStatus) => {
      expect(
        (
          await contributionOf({
            receiptStatus: "pending",
            stagedStatus,
          })
        ).canResolveHolds,
      ).toBe(false);
    },
  );

  it("(AL-2681) GET answers canResolveHolds false for staff without contributions.apply_corrections", async () => {
    getAuthContextMock.mockResolvedValue({
      userId: "user-2",
      email: "care@example.test",
      tenantId: "tenant-1",
      role: "staff",
      memberships: [
        {
          tenantId: "tenant-1",
          role: "staff",
          staffRole: "development",
          isActive: true,
        },
      ],
      profileId: "profile-2",
      isAuthenticated: true,
    });
    expect(
      (
        await contributionOf({
          receiptStatus: "pending",
          stagedStatus: "needs_review",
        })
      ).canResolveHolds,
    ).toBe(false);
  });

  it("(AL-2681) GET reads the detail, the crm approval policy and the receipt attempt on the caller's session, never a service-role client, and answers a held gift's holds", async () => {
    const hold = {
      id: "hold-1",
      reason: "restricted_worker",
      label: null,
      createdAt: "2026-05-01T00:00:00.000Z",
      resolvedAt: null,
      resolutionReason: null,
    };

    const held = detail({
      receiptStatus: "pending",
      stagedStatus: "needs_review",
    });

    const heldGift = held.stagedGift;

    assert.exists(heldGift);
    loadContributionDetailMock.mockResolvedValue({
      ...held,
      stagedGift: { ...heldGift, holds: [hold] },
    });
    await onSession();

    const response = await GET(
      new NextRequest(
        `https://admin.example.test/api/admin/contribution-operations/${CONTRIBUTION_ID}`,
      ),
      { params: Promise.resolve({ contributionId: CONTRIBUTION_ID }) },
    );

    expect(response.status).toBe(200);
    expect(replayFixture.adminFroms).toEqual([]);
    expect(loadContributionDetailMock).toHaveBeenCalledWith({
      sessionClient: detailSession,
      tenantId: "tenant-1",
      contributionId: CONTRIBUTION_ID,
    });
    expect(loadCorrectionApprovalPolicyMock).toHaveBeenCalledWith(
      detailSession,
      "tenant-1",
      "crm",
    );

    const body = heldDetailAnswer.parse(await response.json());

    expect(body.contribution.stagedGift?.holds).toEqual([hold]);
  });
});
