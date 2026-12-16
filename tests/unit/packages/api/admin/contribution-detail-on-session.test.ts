import type { CookieMethodsServer } from "@supabase/ssr";
import type { SupabaseClientOptions } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { executeContributionAction } from "../../../../../packages/api/src/admin/contribution-operations/actions";
import { contributionDetailAnswerSchema } from "../../../../../packages/api/src/admin/contribution-operations/answers";
import { parseContributionCommand } from "../../../../../packages/api/src/admin/contribution-operations/command";
import { createContributionActionDependencies } from "../../../../../packages/api/src/admin/contribution-operations/dependencies";
import { loadContributionDetailFromSupabase } from "../../../../../packages/api/src/admin/contribution-operations/operations";
import { GET } from "../../../../../packages/api/src/admin/contribution-operations/route";
import type { JsonObject } from "@asym/database/types";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  strictReadFetch,
  callerHeaders,
  callerFetch,
  administrator,
} from "./organization-funds-fixture";

import { z } from "zod";

const TENANT = "10000000-0000-4000-8000-000000000001";
const OTHER_TENANT = "10000000-0000-4000-8000-000000000002";
const GIFT = "20000000-0000-4000-8000-000000000001";
const FOREIGN_GIFT = "20000000-0000-4000-8000-000000000002";
const STAGED = "30000000-0000-4000-8000-000000000001";
const DONOR = "40000000-0000-4000-8000-000000000001";
const GENERAL_FUND = "50000000-0000-4000-8000-000000000001";
const FEE_FUND = "50000000-0000-4000-8000-000000000002";
const HOLD = "60000000-0000-4000-8000-000000000001";
const DELIVERY = "70000000-0000-4000-8000-000000000001";

const state = vi.hoisted(() => {
  const sessionScopes: unknown[] = [];

  return { adminClients: 0, sessionScopes };
});

const staff = {
  ...administrator,
  userId: "00000000-0000-4000-8000-0000000000b1",
  profileId: "00000000-0000-4000-8000-0000000000c1",
  tenantId: TENANT,
  email: "finance@example.test",
  isTenantAdmin: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

let activeSession: ReturnType<typeof sessionOver>;

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Count caller client construction and inspect the resolved gift scope separately from its many reads.
vi.mock("@supabase/ssr", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/ssr")>();

  return {
    ...sdk,
    createServerClient: (
      url: string,
      key: string,
      options: SupabaseClientOptions<"public"> & {
        cookies: CookieMethodsServer;
      },
    ) => {
      if (url === "http://127.0.0.1:54321") {
        const headers = new Headers(options.global?.headers);
        state.sessionScopes.push({
          tenantId: headers.get("x-asym-tenant"),
          assignmentId: headers.get("x-asym-assignment"),
        });
      }

      return sdk.createServerClient(url, key, options);
    },
  };
});

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "forbidden-admin-fixture");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Detect service client construction even if gift detail never sends a privileged query.
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/supabase-js")>();

  return {
    ...sdk,
    createClient: (...args: Parameters<typeof sdk.createClient>) => {
      if (args[1] === "forbidden-admin-fixture") {
        state.adminClients += 1;
        throw new Error("Unexpected service-role client");
      }

      return sdk.createClient(...args);
    },
  };
});

type Row = JsonObject;

function sessionOver(tables: Record<string, Row[]>, rpcAnswers: Row) {
  const selects: string[] = [];
  const rpcs: { fn: string; args: Row }[] = [];

  const read = strictReadFetch(
    tables,
    (name, columns) => {
      selects.push(`${name}:${columns}`);
    },
    async (fn, args) => {
      rpcs.push({ fn, args });

      if (!(fn in rpcAnswers)) {
        throw new Error(`unexpected rpc ${fn}`);
      }

      return Response.json(rpcAnswers[fn]);
    },
  );

  const client = createFakeSupabaseClient(read);

  return Object.assign(client, { selects, rpcs, read });
}

function donation(overrides: Row = {}) {
  return {
    id: GIFT,
    tenant_id: TENANT,
    donor_id: DONOR,
    missionary_id: null,
    fund_id: GENERAL_FUND,
    amount: 5175,
    currency: "usd",
    status: "completed",
    intake_format: "line_based",
    gift_date: "2026-12-01",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function tablesFor(stagedStatus: string, posted: boolean) {
  return {
    donations: [
      donation(),
      donation({ id: FOREIGN_GIFT, tenant_id: OTHER_TENANT }),
    ],
    contribution_adjustments: [],
    donors: [{ id: DONOR, tenant_id: TENANT, name: "Ann Lee" }],
    staged_gifts: [
      {
        id: STAGED,
        tenant_id: TENANT,
        donation_id: GIFT,
        status: stagedStatus,
        review_reason: stagedStatus === "posted" ? null : "held",
        receipt_status: "pending",
        updated_at: "2026-12-01T00:00:00.000Z",
      },
    ],
    contribution_operation_audit_events: [],
    audit_logs: [],
    contribution_corrections: [],
    contribution_correction_requests: [],
    donation_crm_links: [],
    donor_pledges: [],
    posted_gifts: posted
      ? [{ id: "posted-1", tenant_id: TENANT, donation_id: GIFT }]
      : [],
    staged_gift_allocations: [
      {
        id: "allocation-1",
        tenant_id: TENANT,
        staged_gift_id: STAGED,
        line_number: 1,
        amount: 5000,
        fund_id: GENERAL_FUND,
        missionary_id: null,
        memo: null,
        is_fee_cover: false,
        created_at: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "allocation-2",
        tenant_id: TENANT,
        staged_gift_id: STAGED,
        line_number: 2,
        amount: 175,
        fund_id: FEE_FUND,
        missionary_id: null,
        memo: null,
        is_fee_cover: true,
        created_at: "2026-12-01T00:00:01.000Z",
      },
    ],
    funds: [
      {
        id: GENERAL_FUND,
        tenant_id: TENANT,
        name: "Mission General",
        fund_kind: "organization",
      },
    ],
    contribution_approval_policies: [],
    contribution_receipt_delivery_policies: [],
    email_send_logs: [
      {
        id: DELIVERY,
        tenant_id: TENANT,
        staged_gift_id: STAGED,
        purpose: "receipt",
        status: "sent",
        recipient_id: DONOR,
        resend_of: null,
        error_code: null,
        requested_at: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "70000000-0000-4000-8000-000000000002",
        tenant_id: OTHER_TENANT,
        staged_gift_id: STAGED,
        purpose: "receipt",
        status: "failed",
        recipient_id: DONOR,
        resend_of: null,
        error_code: null,
        requested_at: "2026-12-02T00:00:00.000Z",
      },
    ],
  };
}

const POSTED_LINES = [
  {
    line_number: 1,
    fund_id: GENERAL_FUND,
    fund_name: "Mission General",
    missionary_id: null,
    worker_public_name: null,
    is_fee_cover: false,
    amount: 5000,
  },
  {
    line_number: 2,
    fund_id: FEE_FUND,
    fund_name: "Fee cover",
    missionary_id: null,
    worker_public_name: null,
    is_fee_cover: true,
    amount: 175,
  },
];

const HOLD_ROW = {
  id: HOLD,
  reason: "name_mismatch",
  created_at: "2026-12-01T00:00:02.000Z",
  resolved_at: null,
  resolution_reason: null,
};

async function detailOf(id: string) {
  const rejected: unknown[] = [];

  const session = callerFetch(
    staff,
    async (url, request) =>
      await activeSession.read(url, {
        method: request.method,
        headers: request.headers,
        body: request.method === "POST" ? await request.text() : undefined,
      }),
    "session-token",
  );

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        return await session(input, init);
      } catch (error) {
        rejected.push(error);
        throw error;
      }
    }),
  );

  const response = await GET(
    new NextRequest(
      `https://admin.example.test/api/admin/contribution-operations/${id}`,
      { headers: callerHeaders(staff, "session-token") },
    ),
    { params: Promise.resolve({ contributionId: id }) },
  );

  expect(rejected).toEqual([]);

  return {
    status: response.status,
    body: z.looseObject({}).parse(await response.json()),
  };
}

describe("admin/contribution-operations GET: the gift detail on the caller's session", () => {
  beforeEach(() => {
    state.adminClients = 0;
    state.sessionScopes = [];
  });

  it("reads a held gift and its holds on the session with no service-role client, labels its fee-cover line Fee cover with no designation issue though the session cannot read the fee-cover fund, and reads the crm approval policy, the staff receipt attempt and no legacy request fields", async () => {
    const session = sessionOver(tablesFor("needs_review", false), {
      staff_staged_gift_holds: [HOLD_ROW],
    });

    activeSession = session;

    const { status, body } = await detailOf(GIFT);

    expect(status).toBe(200);
    expect(state.adminClients).toBe(0);
    expect(state.sessionScopes).toEqual([
      { tenantId: TENANT, assignmentId: staff.assignmentId },
    ]);

    const { contribution } = contributionDetailAnswerSchema.parse(body);

    expect(contribution.designations.lines).toMatchObject([
      { fundId: GENERAL_FUND, fundName: "Mission General", amountCents: 5000 },
      {
        fundId: FEE_FUND,
        fundName: "Fee cover",
        fundType: "general",
        amountCents: 175,
      },
    ]);
    expect(contribution.designations.issues).toEqual([]);
    expect(contribution.designations.reconcilesToGiftAmount).toBe(true);
    expect(contribution.stagedGift?.holds).toEqual([
      {
        id: HOLD,
        reason: "name_mismatch",
        label: null,
        createdAt: HOLD_ROW.created_at,
        resolvedAt: null,
        resolutionReason: null,
      },
    ]);
    expect(contribution.receiptAttempt).toMatchObject({
      id: DELIVERY,
      status: "sent",
    });

    expect(session.rpcs).toEqual([
      { fn: "staff_staged_gift_holds", args: { p_staged_gift_id: STAGED } },
    ]);
    expect(session.selects).toContain(
      "contribution_approval_policies:ownership_mode,suppressed_gates,stronger_approval_categories",
    );
    expect(session.selects).toContain(
      "contribution_correction_requests:id,action_type,status,reason,requested_by_profile_id,created_at",
    );
    expect(session.selects).toContain(
      "email_send_logs:id,status,purpose,recipient_id,resend_of,error_code",
    );
    expect(
      session.selects.filter((select) =>
        /idempotency_key|metadata|payload|receipt_delivery_proposal|reminder_hours|profiles/.test(
          select,
        ),
      ),
    ).toEqual([]);
  });

  it("reads a posted gift's lines through the staff posted-row reader on the session, and its fee-cover line raises no designation issue though the fee-cover fund is hidden from the session", async () => {
    const session = sessionOver(tablesFor("posted", true), {
      staff_staged_gift_holds: [],
      staff_posted_contribution_rows: [
        {
          donation_id: GIFT,
          correction_state: "none",
          line_count: 2,
          lines: POSTED_LINES,
        },
      ],
    });

    activeSession = session;

    const { status, body } = await detailOf(GIFT);

    expect(status).toBe(200);
    expect(state.adminClients).toBe(0);

    const { contribution } = contributionDetailAnswerSchema.parse(body);

    expect(contribution.isPostedLineBasedGift).toBe(true);
    expect(contribution.designations.lines).toMatchObject([
      { fundId: GENERAL_FUND, fundName: "Mission General", amountCents: 5000 },
      {
        fundId: FEE_FUND,
        fundName: "Fee cover",
        fundType: "general",
        amountCents: 175,
      },
    ]);
    expect(contribution.designations.issues).toEqual([]);
    expect(session.rpcs.map(({ fn }) => fn)).toEqual([
      "staff_staged_gift_holds",
      "staff_posted_contribution_rows",
    ]);
  });

  it("answers another organization's gift id with the same 404 as an id that does not exist, on the session", async () => {
    const answers: { status: number; body: { error: unknown } }[] = [];

    for (const id of [FOREIGN_GIFT, "20000000-0000-4000-8000-0000000000ff"]) {
      activeSession = sessionOver(tablesFor("needs_review", false), {
        staff_staged_gift_holds: [],
      });

      const answer = await detailOf(id);

      answers.push({
        status: answer.status,
        body: { error: answer.body.error },
      });
    }

    expect(answers[0]).toEqual({
      status: 404,
      body: { error: "Contribution not found." },
    });
    expect(answers[1]).toEqual(answers[0]);
    expect(state.adminClients).toBe(0);
  });

  it("reads the donor without the retired donor login column and answers the donor's profileId as null even when the donor row holds a login id (the column is retired; nothing reads the field)", async () => {
    const tables = tablesFor("needs_review", false);

    const session = sessionOver(
      {
        ...tables,
        donors: [
          {
            id: DONOR,
            tenant_id: TENANT,
            profile_id: "80000000-0000-4000-8000-000000000001",
            name: "Ann Lee",
          },
        ],
      },
      { staff_staged_gift_holds: [] },
    );

    activeSession = session;

    const { status, body } = await detailOf(GIFT);

    expect(status).toBe(200);

    const { contribution } = contributionDetailAnswerSchema.parse(body);

    expect(contribution.donor).toMatchObject({
      id: DONOR,
      name: "Ann Lee",
      profileId: null,
    });
    expect(
      session.selects.filter((select) => select.startsWith("donors:")),
    ).toEqual(["donors:id,name,email,phone,mobile,location,organization"]);
  });
});

function adminOver(tables: Record<string, Row[]>) {
  const postedRows = POSTED_LINES.map((line) => ({
    ...line,
    donation_id: GIFT,
  }));

  return sessionOver(
    { staged_gift_holds: [], ...tables },
    { line_based_gift_lines: postedRows },
  );
}

function postedGiftWithCommandHistory(operationEvents: Row[] = []) {
  return {
    ...tablesFor("posted", true),
    contribution_operation_audit_events: operationEvents,
    audit_logs: [
      {
        id: "log-posted-1",
        tenant_id: TENANT,
        resource_id: STAGED,
        action: "staged_gift_posted",
        details: { source_surface: "contribution_hub" },
        created_at: "2026-12-01T00:05:00.000Z",
      },
      {
        id: "log-foreign-1",
        tenant_id: OTHER_TENANT,
        resource_id: STAGED,
        action: "staged_gift_posted",
        details: { source_surface: "contribution_hub" },
        created_at: "2026-12-01T00:06:00.000Z",
      },
    ],
  };
}

function postedSessionOver(tables: Record<string, Row[]>) {
  return sessionOver(tables, {
    staff_staged_gift_holds: [],
    staff_posted_contribution_rows: [
      {
        donation_id: GIFT,
        correction_state: "none",
        line_count: 2,
        lines: POSTED_LINES,
      },
    ],
  });
}

describe("contribution detail revision parity across session and admin reads", () => {
  beforeEach(() => {
    state.adminClients = 0;
    state.sessionScopes = [];
  });

  it("computes equal revisions on the session client and the admin client for a gift with staged_gift_posted command history while keeping merged history on the session detail", async () => {
    const tables = postedGiftWithCommandHistory();
    const session = postedSessionOver(tables);
    const admin = adminOver(tables);

    const sessionDetail = await loadContributionDetailFromSupabase({
      sessionClient: session,
      tenantId: TENANT,
      contributionId: GIFT,
    });

    const adminDetail = await loadContributionDetailFromSupabase({
      supabaseAdmin: admin,
      tenantId: TENANT,
      contributionId: GIFT,
    });

    expect(sessionDetail.auditEvents.map((event) => event.id)).toEqual([
      "log-posted-1",
    ]);
    expect(sessionDetail.revision).toBe(adminDetail.revision);
  });

  it("allows a receipt resend that carries the revision returned by the session detail GET for a gift with command history", async () => {
    const tables = postedGiftWithCommandHistory();
    activeSession = postedSessionOver(tables);
    const admin = adminOver(tables);

    const { status, body } = await detailOf(GIFT);
    expect(status).toBe(200);
    const { contribution } = contributionDetailAnswerSchema.parse(body);

    const dependencies = createContributionActionDependencies(admin);

    const sendReceipt = vi.fn(async () => ({
      sendLogId: "send-1",
      status: "sent" as const,
    }));

    const appendAuditEvent = vi.fn(async () => "audit-resend-1");

    const result = await executeContributionAction({
      tenantId: TENANT,
      actorProfileId: "profile-1",
      actorPermissions: ["finance:manage_contributions"],
      actorCapabilities: [
        "admin.gifts.manage",
        "contributions.view_detail",
        "contributions.manage_receipts",
      ],
      sourceSurface: "contribution_hub",
      contributionId: GIFT,
      stagedGiftId: STAGED,
      command: parseContributionCommand("resend_receipt", {}),
      expectedRevision: contribution.revision,
      dependencies: {
        ...dependencies,
        sendReceipt,
        appendAuditEvent,
      },
    });

    expect(result.auditEventId).toBe("audit-resend-1");
    expect(sendReceipt).toHaveBeenCalledOnce();
  });

  it("still changes the revision when a new operation audit event is recorded and keeps session and admin revisions equal", async () => {
    const beforeTables = postedGiftWithCommandHistory([]);

    const afterTables = postedGiftWithCommandHistory([
      {
        id: "op-resend-1",
        tenant_id: TENANT,
        donation_id: GIFT,
        operation: "resend_receipt",
        source_surface: "contribution_hub",
        reason: null,
        downstream_effects: null,
        created_at: "2026-12-01T00:10:00.000Z",
      },
    ]);

    const sessionBefore = await loadContributionDetailFromSupabase({
      sessionClient: postedSessionOver(beforeTables),
      tenantId: TENANT,
      contributionId: GIFT,
    });

    const sessionAfter = await loadContributionDetailFromSupabase({
      sessionClient: postedSessionOver(afterTables),
      tenantId: TENANT,
      contributionId: GIFT,
    });

    const adminAfter = await loadContributionDetailFromSupabase({
      supabaseAdmin: adminOver(afterTables),
      tenantId: TENANT,
      contributionId: GIFT,
    });

    expect(sessionAfter.revision).not.toBe(sessionBefore.revision);
    expect(sessionAfter.revision).toBe(adminAfter.revision);
    expect(sessionAfter.auditEvents.map((event) => event.id)).toEqual([
      "op-resend-1",
      "log-posted-1",
    ]);
  });
});
