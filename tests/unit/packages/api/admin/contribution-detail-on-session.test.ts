import type { SupabaseClientOptions } from "@supabase/supabase-js";
import type * as SupabaseSSR from "../../../../../packages/auth/node_modules/@supabase/ssr";

import { NextRequest } from "next/server";
import {
  afterAll,
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  bulkReceiptRowsToSend,
  planBulkReceipt,
} from "../../../../../apps/admin/app/(app)/contributions/hub-model";
import { contributionDetailAnswerSchema } from "../../../../../packages/api/src/admin/contribution-operations/answers";
import { loadContributionDetailFromSupabase } from "../../../../../packages/api/src/admin/contribution-operations/operations";
import { GET } from "../../../../../packages/api/src/admin/contribution-operations/route";
import type { Database, JsonObject } from "@asym/database/types";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  strictReadFetch,
  callerHeaders,
  callerFetch,
  administrator,
} from "./organization-funds-fixture";
import {
  receiptDeliveryAction,
  receiptDeliveryMessage,
} from "../../../../../packages/api/src/admin/contribution-shared/receipt-delivery-state";
import { GET as listContributions } from "../../../../../packages/api/src/admin/contributions";
import { adminContributionsListAnswerSchema } from "../../../../../packages/api/src/admin/contributions/answers";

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

const staff: import("./organization-funds-fixture").Caller = {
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
  const sdk = await importOriginal<typeof SupabaseSSR>();

  return {
    ...sdk,
    createServerClient: (
      url: string,
      key: string,
      options: SupabaseClientOptions<"public"> & {
        cookies: SupabaseSSR.CookieMethodsServer;
      },
    ) => {
      if (url === "http://127.0.0.1:54321") {
        const headers = new Headers(options.global?.headers);
        state.sessionScopes.push({
          tenantId: headers.get("x-asym-tenant"),
          assignmentId: headers.get("x-asym-assignment"),
        });
      }

      return sdk.createServerClient<Database>(url, key, options);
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
    createClient: (...args: Parameters<typeof sdk.createClient<Database>>) => {
      if (args[1] === "forbidden-admin-fixture") {
        state.adminClients += 1;
        throw new Error("Unexpected service-role client");
      }

      return sdk.createClient<Database>(...args);
    },
  };
});

type Row = JsonObject;

function sessionOver(
  tables: Record<string, Row[]>,
  rpcOwnAnswers: Row,
  rpcFailures: Record<string, number> = {},
) {
  const rpcAnswers: Row = {
    staff_receipt_delivery_states: [],
    ...rpcOwnAnswers,
  };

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

      const failure = rpcFailures[fn];

      return Response.json(rpcAnswers[fn], { status: failure ?? 200 });
    },
    TENANT,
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
    gift_disputes: [],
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

const databaseWithoutGiftList = (url: URL) => {
  const name = url.pathname.split("/").at(-1);

  if (name === "staff_gift_list") {
    return Response.json(
      { code: "PGRST202", message: "No such function" },
      { status: 404 },
    );
  }

  if (name === "staff_contribution_list") {
    expect(url.searchParams.get("select")).not.toMatch(
      /posted_only|recorded_outside_asym/,
    );
    url.pathname = "/rest/v1/rpc/staff_gift_list";
  }

  return null;
};

function installSession(
  forList = false,
  refuse: (url: URL) => Response | null = () => null,
) {
  const rejected: unknown[] = [];

  const session = callerFetch(
    staff,
    async (url, request) => {
      const refused = refuse(url);

      if (refused) {
        return refused;
      }

      if (url.pathname === "/rest/v1/rpc/staff_gift_list" && forList) {
        expect(url.searchParams.get("or")).toContain(
          "status.in.(processing,completed,failed,refunded)",
        );
        url.searchParams.delete("or");
      }

      return await activeSession.read(url, {
        method: request.method,
        headers: request.headers,
        body: request.method === "POST" ? await request.text() : undefined,
      });
    },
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

  return rejected;
}

async function detailOf(id: string, refuse?: (url: URL) => Response | null) {
  const rejected = installSession(false, refuse);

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

function suppressedGiftSession(
  current: Row = {},
  {
    log = {},
    staged = "suppressed",
    gift = {},
  }: {
    log?: Row;
    staged?: string;
    gift?: Row;
  } = {},
) {
  const tables = tablesFor("posted", true);

  assert.isDefined(tables.donations[1]);
  assert.isDefined(tables.email_send_logs[1]);

  const session = sessionOver(
    {
      ...tables,
      donations: [
        donation({ refund_amount: 713, ...gift }),
        tables.donations[1],
      ],
      staged_gifts: [{ ...tables.staged_gifts[0], receipt_status: staged }],
      email_send_logs: [
        { ...tables.email_send_logs[0], status: "suppressed", ...log },
        tables.email_send_logs[1],
      ],
    },
    {
      staff_staged_gift_holds: [],
      staff_posted_contribution_rows: [
        {
          donation_id: GIFT,
          correction_state: "none",
          line_count: 2,
          lines: POSTED_LINES,
        },
      ],
      staff_receipt_delivery_states: [
        {
          contribution_id: GIFT,
          state: "withheld",
          receipt_status: "not_sent",
          facts_version: 3,
          receipt_number: 41,
          reason: "contact_blocked",
          attempted_at: "2026-12-02T00:00:00.000Z",
          next_attempt_at: null,
          attempt_id: DELIVERY,
          can_retry_suppressed: true,
          ...current,
        },
      ],
    },
  );

  return session;
}

async function readReceiptDetail() {
  const { status, body } = await detailOf(GIFT);
  expect(status).toBe(200);
  const { contribution } = contributionDetailAnswerSchema.parse(body);

  return {
    contribution,
    resend: contribution.actionAvailability.find(
      (entry) => entry.actionType === "resend_receipt",
    ),
  };
}

async function listedGifts(refuse?: (url: URL) => Response | null) {
  const rejected = installSession(true, refuse);

  const response = await listContributions(
    new NextRequest("https://admin.example.test/api/admin/contributions", {
      headers: callerHeaders(staff, "session-token"),
    }),
  );

  expect(rejected).toEqual([]);

  expect(response.status).toBe(200);

  const { rows } = adminContributionsListAnswerSchema.parse(
    await response.json(),
  );

  expect(rows.map((row) => row.id)).toEqual([GIFT]);

  return rows;
}

const bulkPlan = async () => planBulkReceipt(await listedGifts());

describe("admin/contribution-operations GET: the gift detail on the caller's session", () => {
  beforeEach(() => {
    state.adminClients = 0;
    state.sessionScopes = [];
    staff.staffRole = "finance";
  });

  it.each([
    { state: "owed", receipt_status: "pending", reason: null },
    { state: "withheld", receipt_status: "not_sent", reason: "sender_missing" },
    { state: "failed", receipt_status: "failed", reason: "delivery_failed" },
  ])(
    "uses current $state version after a refund even when the first receipt was suppressed",
    async (current) => {
      const attempted = current.state === "failed";

      activeSession = suppressedGiftSession(
        {
          ...current,
          facts_version: 2,
          attempt_id: attempted ? DELIVERY : null,
          attempted_at: attempted ? "2026-12-03T00:00:00.000Z" : null,
          can_retry_suppressed: null,
        },
        { log: { status: attempted ? "failed" : "suppressed" } },
      );

      const { contribution, resend } = await readReceiptDetail();

      expect(contribution.stagedGift?.receiptStatus).toBe(
        current.receipt_status,
      );
      expect(contribution.receiptState).toMatchObject({
        state: current.state,
        factsVersion: 2,
      });
      expect.soft(contribution.shared).not.toHaveProperty("receiptSuppressed");
      expect.soft(contribution.receipt.status).toBe(current.receipt_status);
      expect.soft(resend?.available).toBe(true);
      assert.isDefined(contribution.receiptState);
      assert.isNotNull(contribution.receiptState);
      expect(receiptDeliveryAction(contribution.receiptState)).toMatchObject({
        label: "Send receipt v2",
        blocked: false,
      });

      const plan = await bulkPlan();

      expect.soft(plan.skipped).toEqual([]);
      expect(plan.alreadySent).toEqual([]);
      expect(bulkReceiptRowsToSend(plan, false)).toMatchObject([
        { id: GIFT, receiptState: { factsVersion: 2, state: current.state } },
      ]);
      expect(state.adminClients).toBe(0);
    },
  );

  it("requires explicit copy approval for a sent replacement of a suppressed first receipt", async () => {
    activeSession = suppressedGiftSession(
      {
        state: "sent",
        receipt_status: "sent",
        reason: null,
        facts_version: 2,
        can_retry_suppressed: null,
      },
      { log: { status: "sent" } },
    );

    const { contribution, resend } = await readReceiptDetail();

    expect.soft(resend?.available).toBe(true);
    assert.isDefined(contribution.receiptState);
    assert.isNotNull(contribution.receiptState);
    expect(receiptDeliveryAction(contribution.receiptState).sendsCopy).toBe(
      true,
    );

    const plan = await bulkPlan();

    expect(bulkReceiptRowsToSend(plan, false)).toEqual([]);
    expect(bulkReceiptRowsToSend(plan, true)).toMatchObject([
      { id: GIFT, receiptState: { factsVersion: 2, state: "sent" } },
    ]);
  });

  it("offers the current suppressed receipt in gift detail after contact repair without changing the staged record", async () => {
    activeSession = suppressedGiftSession();
    const { contribution, resend } = await readReceiptDetail();
    expect(resend).toMatchObject({
      available: true,
      blockedReason: null,
      nextStep: null,
    });
    expect(contribution.receiptAttempt).toEqual({
      id: DELIVERY,
      status: "suppressed",
    });
    expect(contribution.receiptState).toMatchObject({
      state: "withheld",
      reason: "contact_blocked",
      factsVersion: 3,
      attemptId: DELIVERY,
    });
    assert.isDefined(contribution.receiptState);
    assert.isNotNull(contribution.receiptState);
    expect(receiptDeliveryMessage(contribution.receiptState)).toBe(
      "Receipt #41 version 3 was withheld because email was blocked. The block has been cleared.",
    );
    const action = receiptDeliveryAction(contribution.receiptState);
    expect(action).toMatchObject({ label: "Send receipt v3", blocked: false });
    expect(action.sendsCopy).toBeUndefined();
    expect(contribution.stagedGift?.receiptStatus).toBe("not_sent");
    expect(contribution.receipt.status).toBe("not_sent");
    expect(contribution.shared.receiptStatus).toBe("not_sent");
    expect(contribution.shared).not.toHaveProperty("receiptSuppressed");
    expect(state.adminClients).toBe(0);
  });

  it("includes the repaired replacement from the grid in the default bulk plan with its reviewed parent and version", async () => {
    activeSession = suppressedGiftSession();
    const plan = await bulkPlan();
    expect(plan.skipped).toEqual([]);
    expect(plan.alreadySent).toEqual([]);
    expect(bulkReceiptRowsToSend(plan, false)).toMatchObject([
      {
        id: GIFT,
        receiptStatus: "not_sent",
        receiptSent: false,
        receiptState: { attemptId: DELIVERY, factsVersion: 3 },
      },
    ]);
    expect(plan.ready[0]?.shared).not.toHaveProperty("receiptSuppressed");
    expect(state.adminClients).toBe(0);
  });

  it.each([
    { can_retry_suppressed: false },
    { can_retry_suppressed: undefined },
    { attempt_id: null },
    { facts_version: null },
  ])(
    "does not release a contact block on unverified state %o",
    async (current) => {
      activeSession = suppressedGiftSession(current);
      expect((await readReceiptDetail()).resend?.available).toBe(false);
      expect(bulkReceiptRowsToSend(await bulkPlan(), false)).toEqual([]);
    },
  );

  const readEverywhere = async (current: Row, staged: string) => {
    activeSession = suppressedGiftSession(current, { staged });
    const { contribution, resend } = await readReceiptDetail();
    const [listed] = await listedGifts();

    assert.isDefined(listed);
    expect(listed.receiptStatus).toBe(contribution.shared.receiptStatus);
    expect(listed.receiptState).toEqual(contribution.receiptState);

    const { shared, receipt, receiptState, stagedGift } = contribution;

    return { shared, receipt, receiptState, stagedGift, resend, listed };
  };

  const WITHOUT_ATTEMPT = {
    state: null,
    receipt_status: "pending",
    attempt_id: null,
    can_retry_suppressed: null,
  };

  it.each([
    { reason: "needs_review" },
    { state: "queued", receipt_status: "pending", reason: null },
    { state: "sent", receipt_status: "sent", reason: null },
    { state: "failed", receipt_status: "failed", reason: "delivery_failed" },
    { ...WITHOUT_ATTEMPT, reason: "no_delivery_record" },
    { ...WITHOUT_ATTEMPT, reason: "no_receipt_facts", facts_version: null },
  ])(
    "the stored word on the staged gift changes nothing in the detail, the list or the send rule %o",
    async (current) => {
      const first = await readEverywhere(current, "pending");

      const others = [
        await readEverywhere(current, "sent"),
        await readEverywhere(current, "failed"),
        await readEverywhere(current, "suppressed"),
        await readEverywhere(current, "not_required"),
      ];

      expect(others).toEqual([first, first, first, first]);
    },
  );

  it.each([
    ["no_delivery_record", 3, true],
    ["no_receipt_facts", null, false],
  ])(
    "a gift with the reason %s reads Unavailable in the detail and the list",
    async (reason, facts_version, sendable) => {
      const { shared, stagedGift, resend, listed } = await readEverywhere(
        { ...WITHOUT_ATTEMPT, reason, facts_version },
        "sent",
      );

      expect(shared.receiptStatus).toBe("unavailable");
      expect(stagedGift?.receiptStatus).toBe("unavailable");
      expect(listed).toMatchObject({
        receiptStatus: "unavailable",
        receiptSent: false,
        receiptSentAt: null,
      });
      expect(resend?.available).toBe(sendable);
    },
  );

  it.each([
    { status: "sent" },
    { recipient_id: "different-donor" },
    { purpose: "updated_receipt" },
    { id: "70000000-0000-4000-8000-000000000003" },
  ])(
    "keeps detail blocked if the scoped delivery no longer matches the reviewed suppression %o",
    async (log) => {
      activeSession = suppressedGiftSession({}, { log });
      expect((await readReceiptDetail()).resend?.available).toBe(false);
    },
  );

  it("keeps the current contact block even when an earlier receipt went out", async () => {
    activeSession = suppressedGiftSession(
      { can_retry_suppressed: false },
      { staged: "sent" },
    );
    const { contribution, resend } = await readReceiptDetail();
    expect(resend?.available).toBe(false);
    assert.isDefined(contribution.receiptState);
    assert.isNotNull(contribution.receiptState);
    expect(receiptDeliveryAction(contribution.receiptState).blocked).toBe(true);
    expect(bulkReceiptRowsToSend(await bulkPlan(), true)).toEqual([]);
  });

  it("requires an explicit copy when the same version was accepted before a suppressed attempt", async () => {
    activeSession = suppressedGiftSession(
      {
        state: "sent",
        receipt_status: "sent",
        reason: null,
        can_retry_suppressed: null,
      },
      { staged: "sent" },
    );
    const { contribution } = await readReceiptDetail();
    assert.isDefined(contribution.receiptState);
    assert.isNotNull(contribution.receiptState);
    expect(receiptDeliveryAction(contribution.receiptState).sendsCopy).toBe(
      true,
    );
    const plan = await bulkPlan();
    expect(bulkReceiptRowsToSend(plan, false)).toEqual([]);
    expect(plan.alreadySent).toMatchObject([
      { id: GIFT, receiptStatus: "sent" },
    ]);
  });

  it("skips a withheld replacement with hidden evidence without revealing a contact block", async () => {
    activeSession = suppressedGiftSession(
      {
        reason: null,
        facts_version: null,
        receipt_number: null,
        attempted_at: null,
        attempt_id: null,
        can_retry_suppressed: null,
      },
      { staged: "sent" },
    );

    const { contribution, resend } = await readReceiptDetail();
    expect(contribution.receiptAttempt).toBeNull();
    expect(contribution.shared).not.toHaveProperty("receiptSuppressed");
    expect(resend).toMatchObject({
      available: false,
      blockedReason: "This receipt is withheld.",
    });
    const plan = await bulkPlan();
    expect(bulkReceiptRowsToSend(plan, true)).toEqual([]);
    expect(plan.skipped).toEqual([
      { reason: "This receipt is withheld.", count: 1 },
    ]);
  });

  it.each([{ intake_format: "legacy_header" }, { status: "processing" }])(
    "does not let contact repair override the gift's eligibility %o",
    async (gift) => {
      activeSession = suppressedGiftSession({}, { gift });
      expect((await readReceiptDetail()).resend?.available).toBe(false);
      expect(bulkReceiptRowsToSend(await bulkPlan(), true)).toEqual([]);
    },
  );

  it("does not grant receipt access or expose a repaired attempt to a viewer without receipt permission", async () => {
    staff.staffRole = "development";
    activeSession = suppressedGiftSession();
    const { contribution, resend } = await readReceiptDetail();
    expect(resend).toBeUndefined();
    expect(contribution.receiptAttempt).toBeNull();
    expect(contribution.receiptState).toMatchObject({
      factsVersion: null,
      reason: null,
      attemptedAt: null,
    });
    expect(contribution.shared).not.toHaveProperty("receiptSuppressed");
    expect(contribution.receiptState).not.toHaveProperty("canRetrySuppressed");
    expect(JSON.stringify(contribution)).not.toContain(DELIVERY);
  });

  it("reads a held gift and its holds on the session with no service-role client, labels its fee-cover line Processing Fee Fund with no designation issue though the session cannot read the fee-cover fund, and reads the crm approval policy, the staff receipt attempt and no legacy request fields", async () => {
    const session = sessionOver(tablesFor("needs_review", false), {
      staff_staged_gift_holds: [HOLD_ROW],
      staff_receipt_delivery_states: [],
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
        fundName: "Processing Fee Fund",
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
      {
        fn: "staff_receipt_delivery_states",
        args: { p_contribution_ids: [GIFT], p_include_attempts: true },
      },
    ]);
    expect(contribution.receiptState).toBeNull();
    expect(session.selects).toContain(
      "contribution_approval_policies:ownership_mode,suppressed_gates,stronger_approval_categories",
    );
    expect(session.selects).toContain(
      "contribution_correction_requests:id,action_type,status,reason,requested_by_profile_id,created_at",
    );
    expect(
      session.selects.filter((select) => select.startsWith("email_send_logs:")),
      "the gated receipt attempt function answers the six columns",
    ).toEqual([]);
    expect(
      session.selects.filter((select) =>
        /idempotency_key|metadata|payload|receipt_delivery_proposal|reminder_hours|profiles/.test(
          select,
        ),
      ),
    ).toEqual([]);
  });

  it("still lists and opens a gift on a database that has no staff_gift_list yet", async () => {
    activeSession = suppressedGiftSession();

    const [listed] = await listedGifts(databaseWithoutGiftList);
    const detail = await detailOf(GIFT, databaseWithoutGiftList);
    const { contribution } = contributionDetailAnswerSchema.parse(detail.body);

    expect(detail.status).toBe(200);
    expect(contribution.shared.amountCents).toBe(5175);
    expect(listed?.shared.amountCents).toBe(5175);
    expect(listed?.shared).not.toHaveProperty("recordedOutsideAsym");
    expect(contribution).not.toHaveProperty("postedOnly");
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
      "staff_receipt_delivery_states",
    ]);
  });

  const COMMITMENT = {
    group_id: "80000000-0000-4000-8000-000000000001",
    status: "stop_pending",
    cadence: "monthly",
    amount_cents: 5175,
    currency: "usd",
    labels: ["Mission General", "Field partner"],
    next_date: null,
    gift_count: 3,
    last_gift_date: "2026-12-01",
  };

  function monthlySession(
    answer: Row,
    { gift = {}, failure }: { gift?: Row; failure?: number } = {},
  ) {
    const tables = tablesFor("needs_review", false);

    return sessionOver(
      { ...tables, donations: [donation({ is_recurring: true, ...gift })] },
      { staff_staged_gift_holds: [], staff_gift_commitment: answer },
      failure === undefined ? {} : { staff_gift_commitment: failure },
    );
  }

  const commitmentReads = (session: ReturnType<typeof sessionOver>) =>
    session.rpcs.filter(({ fn }) => fn === "staff_gift_commitment");

  it.each([
    [
      "its commitment",
      { linked: true, commitment: COMMITMENT },
      {
        agreement: {
          id: COMMITMENT.group_id,
          status: "stop_pending",
          frequency: "monthly",
          amountCents: 5175,
          currencyCode: "USD",
          fundId: null,
          fundName: "Mission General, Field partner",
          missionaryId: null,
          missionaryName: null,
          nextExpectedGiftAt: null,
          stripeSubscriptionId: null,
          linkedGiftCount: 3,
          lastLinkedGiftAt: "2026-12-01",
        },
        alert: false,
      },
    ],
    [
      "a link without details when the reader withholds them",
      { linked: true, commitment: null },
      { agreement: null, alert: false },
    ],
    [
      "the missing link when no commitment is recorded",
      { linked: false, commitment: null },
      { agreement: null, alert: true },
    ],
  ])("shows a monthly gift with %s", async (_label, answer, expected) => {
    activeSession = monthlySession(answer);

    const { status, body } = await detailOf(GIFT);
    expect(status).toBe(200);
    const { contribution } = contributionDetailAnswerSchema.parse(body);

    expect(contribution.recurring).toEqual({
      isRecurring: true,
      interval: null,
      pledgeId: null,
      agreement: expected.agreement,
      providerRecurrenceWithoutAgreement: expected.alert,
    });
    expect(contribution.shared.recurringLinkState).toBe(
      expected.alert ? "provider_only" : "agreement_linked",
    );
    expect(commitmentReads(activeSession)).toEqual([
      { fn: "staff_gift_commitment", args: { p_donation_id: GIFT } },
    ]);
    expect(state.adminClients).toBe(0);
  });

  it("keeps a monthly gift linked without details on a database that does not have the reader yet", async () => {
    activeSession = monthlySession(
      { code: "PGRST202", message: "Could not find the function" },
      { failure: 404 },
    );

    const { status, body } = await detailOf(GIFT);
    expect(status).toBe(200);
    const { contribution } = contributionDetailAnswerSchema.parse(body);

    expect(contribution.recurring).toMatchObject({
      agreement: null,
      providerRecurrenceWithoutAgreement: false,
    });
  });

  it.each([
    [
      "the reader fails",
      { code: "57014", message: "canceling statement" },
      500,
    ],
    ["the answer has another shape", { linked: true }, undefined],
  ])(
    "fails the gift detail, and does not report a missing commitment, when %s",
    async (_label, answer, failure) => {
      activeSession = monthlySession(answer, { failure });

      const { status, body } = await detailOf(GIFT);

      expect(status).toBe(500);
      expect(body).not.toHaveProperty("contribution");
    },
  );

  it.each([
    ["a one-time gift", { is_recurring: false }],
    ["a gift with a legacy header", { intake_format: "legacy_header" }],
  ])("does not ask for the commitment of %s", async (_label, gift) => {
    activeSession = monthlySession(
      { linked: false, commitment: null },
      { gift },
    );

    expect((await detailOf(GIFT)).status).toBe(200);
    expect(commitmentReads(activeSession)).toEqual([]);
  });

  it("does not ask for the commitment when a gift action loads the detail with the service client", async () => {
    const admin = monthlySession({ linked: false, commitment: null });

    const detail = await loadContributionDetailFromSupabase({
      supabaseAdmin: admin,
      tenantId: TENANT,
      contributionId: GIFT,
      withHolds: false,
    });

    expect(detail.recurring.providerRecurrenceWithoutAgreement).toBe(false);
    expect(commitmentReads(admin)).toEqual([]);
  });

  it("does not change the revision when only the commitment changed", async () => {
    const read = async (commitment: Row) =>
      (
        await loadContributionDetailFromSupabase({
          sessionClient: monthlySession({ linked: true, commitment }),
          tenantId: TENANT,
          contributionId: GIFT,
        })
      ).revision;

    await expect(
      read({ ...COMMITMENT, status: "cancelled", gift_count: 9 }),
    ).resolves.toBe(await read(COMMITMENT));
  });

  it("answers a posted gift's current receipt state and version from the caller's own read once money went back, while the staged status still says the first receipt was sent", async () => {
    const tables = tablesFor("posted", true);

    const session = sessionOver(
      {
        ...tables,
        staged_gifts: tables.staged_gifts.map((row) => ({
          ...row,
          receipt_status: "sent",
        })),
      },
      {
        staff_staged_gift_holds: [],
        staff_posted_contribution_rows: [
          {
            donation_id: GIFT,
            correction_state: "none",
            line_count: 2,
            lines: POSTED_LINES,
          },
        ],
        staff_receipt_delivery_states: [
          {
            contribution_id: GIFT,
            state: "queued",
            receipt_status: "pending",
            facts_version: 2,
            receipt_number: 41,
            reason: null,
            attempted_at: null,
            next_attempt_at: "2026-12-02T00:05:00.000Z",
          },
          {
            contribution_id: FOREIGN_GIFT,
            state: "failed",
            receipt_status: "failed",
            facts_version: 3,
            receipt_number: 9,
            reason: "provider_rejected",
            attempted_at: "2026-12-02T00:00:00.000Z",
            next_attempt_at: null,
          },
        ],
      },
    );

    activeSession = session;

    const { status, body } = await detailOf(GIFT);

    expect(status).toBe(200);
    expect(state.adminClients).toBe(0);

    const { contribution } = contributionDetailAnswerSchema.parse(body);

    expect(contribution.receiptState).toEqual({
      state: "queued",
      factsVersion: 2,
      receiptNumber: 41,
      reason: null,
      attemptedAt: null,
      nextAttemptAt: "2026-12-02T00:05:00.000Z",
    });
    expect(contribution.shared.receiptStatus).toBe("pending");
    expect(contribution.receiptAttempt).toBeNull();
    expect(JSON.stringify(body)).not.toContain("provider_rejected");
    expect(
      session.rpcs.find(({ fn }) => fn === "staff_receipt_delivery_states"),
    ).toEqual({
      fn: "staff_receipt_delivery_states",
      args: { p_contribution_ids: [GIFT], p_include_attempts: true },
    });
  });

  it("answers the receipt state to staff without the receipt PDF permission but no receipt number, version or mail outcome, as it hides the receipt file from them", async () => {
    staff.staffRole = "development";
    const tables = tablesFor("posted", true);

    activeSession = sessionOver(tables, {
      staff_staged_gift_holds: [],
      staff_posted_contribution_rows: [
        {
          donation_id: GIFT,
          correction_state: "none",
          line_count: 2,
          lines: POSTED_LINES,
        },
      ],
      staff_receipt_delivery_states: [
        {
          contribution_id: GIFT,
          state: "failed",
          receipt_status: "failed",
          facts_version: 2,
          receipt_number: 41,
          reason: "provider_rejected",
          attempted_at: "2026-12-02T00:00:00.000Z",
          next_attempt_at: null,
        },
      ],
    });

    const { status, body } = await detailOf(GIFT);

    expect(status).toBe(200);

    const { contribution } = contributionDetailAnswerSchema.parse(body);

    expect(contribution.receiptFileVisible).toBe(false);
    expect(contribution.receiptState).toEqual({
      state: "failed",
      factsVersion: null,
      receiptNumber: null,
      reason: null,
      attemptedAt: null,
      nextAttemptAt: null,
    });
    expect(JSON.stringify(body)).not.toContain("provider_rejected");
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

describe("FR-144: the detail of a gift that was lowered and then refunded in full", () => {
  it("says refunded in every part of the answer, beside the original amount", async () => {
    const tables = {
      ...tablesFor("posted", true),
      donations: [donation({ refund_amount: 713 })],
    };

    const detail = await loadContributionDetailFromSupabase({
      sessionClient: sessionOver(tables, {
        staff_staged_gift_holds: [],
        staff_posted_contribution_rows: [
          {
            donation_id: GIFT,
            correction_state: "applied",
            line_count: 2,
            lines: POSTED_LINES.map((line, index) => ({
              ...line,
              amount: 0,
              correction_cents: index === 0 ? 713 - 5175 : 0,
            })),
          },
        ],
      }),
      tenantId: TENANT,
      contributionId: GIFT,
    });

    expect(detail).toMatchObject({
      original: { amountCents: 5175 },
      shared: { refundState: "refunded", paymentStatus: "refunded" },
      refund: { status: "refunded", amount: 713 },
      donorVisible: { status: "Refunded" },
    });
  });
});

describe("contribution detail revision parity across session and admin reads", () => {
  beforeEach(() => {
    state.adminClients = 0;
    state.sessionScopes = [];
    staff.staffRole = "finance";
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

  it("hands out from the detail GET the revision that the gift actions compare on the caller's session", async () => {
    const session = postedSessionOver(postedGiftWithCommandHistory());
    activeSession = session;

    const { status, body } = await detailOf(GIFT);
    const { contribution } = contributionDetailAnswerSchema.parse(body);

    const compared = await loadContributionDetailFromSupabase({
      sessionClient: session,
      tenantId: TENANT,
      contributionId: GIFT,
    });

    expect(status).toBe(200);
    expect(contribution.revision).toBe(compared.revision);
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

describe("AL-2671 FR-68, FR-77, FR-116: the list and the gift sheet say the same about a gift's state", () => {
  const STARTED_AT = "2026-12-22T09:15:00.000Z";

  const DISPUTE = {
    id: "80000000-0000-4000-8000-000000000001",
    tenant_id: TENANT,
    donation_id: GIFT,
    status: "open",
    reserved_cents: 4000,
    amount_cents: 4000,
    gift_cents: 4000,
    currency: "usd",
  };

  const paidLines = {
    staff_staged_gift_holds: [],
    staff_posted_contribution_rows: [],
  };

  function giftTables(staged: Row, disputes: Row[]) {
    const tables = tablesFor("needs_review", false);

    return {
      ...tables,
      donations: [
        donation({
          gift_date: staged.gift_date ?? STARTED_AT,
          created_at: STARTED_AT,
        }),
        ...tables.donations.slice(1),
      ],
      staged_gifts: [
        {
          ...tables.staged_gifts[0],
          gift_date: null,
          paid_at: null,
          ...staged,
        },
      ],
      gift_disputes: disputes,
    };
  }

  async function listed() {
    const rejected = installSession(true);

    const response = await listContributions(
      new NextRequest("https://admin.example.test/api/admin/contributions", {
        headers: callerHeaders(staff, "session-token"),
      }),
    );

    expect(rejected).toEqual([]);

    return {
      status: response.status,
      body: z.looseObject({}).parse(await response.json()),
    };
  }

  async function bothScreens(tables: Record<string, Row[]>) {
    activeSession = sessionOver(tables, paidLines);

    const list = await listed();
    const [row] = adminContributionsListAnswerSchema.parse(list.body).rows;
    assert.isDefined(row);

    const detail = await detailOf(GIFT);

    const { contribution } = contributionDetailAnswerSchema.parse(detail.body);

    return { row, contribution };
  }

  beforeEach(() => {
    state.adminClients = 0;
    state.sessionScopes = [];
    staff.staffRole = "finance";
  });

  it("a paid, undated gift under review with an open dispute carries all of it on both screens (red: neither says so)", async () => {
    const { row, contribution } = await bothScreens(
      giftTables({ review_reason: "awaiting_review" }, [DISPUTE]),
    );

    const facts = {
      postingState: "needs_review",
      giftDatePending: true,
      receiptDue: "not_yet",
      dispute: { state: "open", amountCents: 4000, currencyCode: "USD" },
    };

    expect(row.shared).toMatchObject(facts);
    expect(contribution.shared).toMatchObject(facts);
    expect(row.stagedGiftReviewReason).toBe("awaiting_review");
    expect(contribution.stagedGift?.reviewReason).toBe("awaiting_review");
    expect(state.adminClients).toBe(0);
  });

  it("a gift whose staged date is known shows it on both screens, before it is posted", async () => {
    const { row, contribution } = await bothScreens(
      giftTables({ status: "ready_to_post", gift_date: "2026-12-21" }, []),
    );

    expect(row.shared.postingState).toBe("ready_to_post");
    expect(row.shared).not.toHaveProperty("giftDatePending");
    expect(contribution.shared).not.toHaveProperty("giftDatePending");
    expect(row.shared.giftDate).toBe("2026-12-21");
    expect(contribution.shared.giftDate).toBe("2026-12-21");
    expect(contribution.gift.date).toBe("2026-12-21");
  });

  it("staff who may not read disputes get Reversed and never the word dispute, not even in the review reason", async () => {
    staff.staffRole = "mobilizer";

    const { row, contribution } = await bothScreens(
      giftTables(
        { status: "voided", review_reason: "lost payment dispute" },
        [],
      ),
    );

    expect(row.status).toBe("completed");
    expect(row.shared.paymentStatus).toBe("reversed");
    expect(contribution.shared.paymentStatus).toBe("reversed");
    expect(row.stagedGiftReviewReason).toBeNull();
    expect(contribution.stagedGift?.reviewReason).toBeNull();
    expect(JSON.stringify([row, contribution])).not.toMatch(/dispute/i);
  });

  it("a gift that is no longer due a receipt offers no Send receipt", async () => {
    const { contribution } = await bothScreens(
      giftTables({ status: "voided", review_reason: null }, []),
    );

    expect(contribution.shared.receiptDue).toBe("not_due");
    expect(
      contribution.actionAvailability.find(
        (entry) => entry.actionType === "resend_receipt",
      ),
    ).toMatchObject({ available: false });
  });

  it("a failed read of the disputes is an error on both screens, never a gift without one", async () => {
    const { gift_disputes: _unreadable, ...tables } = giftTables({}, []);
    const session = sessionOver(tables, paidLines);

    activeSession = Object.assign(session, {
      read: async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input);

        return url.pathname.endsWith("/gift_disputes")
          ? Response.json({ message: "statement timeout" }, { status: 500 })
          : await sessionOver(tables, paidLines).read(input, init);
      },
    });

    const list = await listed();
    const detail = await detailOf(GIFT);

    expect(list.status).toBe(500);
    expect(detail.status).toBe(500);
    expect(list.body).not.toHaveProperty("rows");
    expect(detail.body).not.toHaveProperty("contribution");
  });
});
