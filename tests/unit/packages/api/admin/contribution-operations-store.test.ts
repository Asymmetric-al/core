import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { assert, describe, expect, it } from "vitest";

import { memberRow } from "../../../../fixtures/fake-service-client";

import {
  createContributionCorrectionRecord,
  loadContributionDetailFromSupabase,
} from "../../../../../packages/api/src/admin/contribution-operations/store";

import type { ContributionCorrectionRecordInput } from "../../../../../packages/api/src/admin/contribution-operations/types";

type QueryResult = {
  data: unknown;
  error: null;
  count?: number | null;
};

type SupabaseQueryState = {
  table: string;
  select: string | null;
  eqFilters: Map<string, unknown>;
  inFilters: Map<string, unknown[]>;
  orderBy: { column: string; ascending?: boolean }[];
  limitCount: number | null;
};

type QueryResolver = QueryResult | ((query: SupabaseQueryState) => QueryResult);

const emptyRows = { data: [], error: null } satisfies QueryResult;
const nullRow = { data: null, error: null } satisfies QueryResult;

function queryState(
  table: string,
  params: URLSearchParams,
): SupabaseQueryState {
  const limit = params.get("limit");

  const state: SupabaseQueryState = {
    table,
    select: params.get("select"),
    eqFilters: new Map(),
    inFilters: new Map(),
    orderBy: [],
    limitCount: limit === null ? null : Number(limit),
  };

  for (const [column, filter] of params) {
    if (filter.startsWith("eq.")) {
      state.eqFilters.set(column, filter.slice(3));
    }

    if (filter.startsWith("in.(")) {
      state.inFilters.set(column, filter.slice(4, -1).split(","));
    }

    if (column === "order") {
      for (const field of filter.split(",")) {
        const [key, direction] = field.split(".");
        assert.isDefined(key);
        state.orderBy.push({ column: key, ascending: direction === "asc" });
      }
    }
  }

  return state;
}

/**
 * `members` are the profile ids whose logins hold a membership in the tenant,
 * answered by `tenant_member_profiles` (AL-2675, NR-68).
 */
function createSupabaseStub(
  resultsByTable: Record<string, QueryResolver>,
  members: string[] = [],
  logins: Record<string, string> = {},
) {
  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (pathname.startsWith("/rest/v1/rpc/")) {
      const fn = pathname.slice("/rest/v1/rpc/".length);

      if (fn === "tenant_login_emails") {
        const { p_user_ids: asked } = await parsePostgrestJsonBody(
          init,
          z.object({
            p_tenant_id: z.string(),
            p_user_ids: z.array(z.string()),
          }),
        );

        return Response.json(
          Object.entries(logins)
            .filter(([id]) => asked.includes(id))
            .map(([user_id, email]) => ({ user_id, email })),
        );
      }

      if (fn !== "tenant_member_profiles") {
        throw new Error(`Unexpected Supabase rpc: ${fn}`);
      }

      const args = await parsePostgrestJsonBody(
        init,
        z.object({
          p_profile_ids: z.array(z.string()).nullish(),
          p_after_membership_id: z.string().nullish(),
        }),
      );

      if (args.p_after_membership_id) {
        return Response.json([]);
      }

      return Response.json(
        members.flatMap((id) =>
          !args.p_profile_ids || args.p_profile_ids.includes(id)
            ? [memberRow({ profileId: id })]
            : [],
        ),
      );
    }

    const table = pathname.slice("/rest/v1/".length);
    const resolver = resultsByTable[table];

    if (!resolver) {
      throw new Error(`Unexpected Supabase table query: ${table}`);
    }

    const result =
      "data" in resolver ? resolver : resolver(queryState(table, searchParams));

    const headers = new Headers();

    if (result.count !== undefined && result.count !== null) {
      headers.set("content-range", `0-0/${result.count}`);
    }

    return Response.json(result.data, { headers });
  });
}

function expectTenantScoped(query: SupabaseQueryState, tenantId: string): void {
  expect(query.eqFilters.get("tenant_id")).toBe(tenantId);
}

function expectIncludesIds(
  query: SupabaseQueryState,
  expectedIds: string[],
): void {
  expect(new Set(query.inFilters.get("id"))).toEqual(new Set(expectedIds));
}

function baseContributionTables() {
  return {
    staged_gifts: nullRow,
    contribution_operation_audit_events: emptyRows,
    contribution_corrections: emptyRows,
    contribution_correction_requests: emptyRows,
    donation_crm_links: emptyRows,
  } satisfies Record<string, QueryResolver>;
}

describe("contribution operations store", () => {
  it("hydrates donation missionary labels from the login's current address when name fields are blank", async () => {
    const tenantId = "00000000-0000-4000-8000-000000000001";
    const donationId = "00000000-0000-4000-8000-000000000002";
    const missionaryId = "00000000-0000-4000-8000-000000000003";
    const queriedMissionaryIds: unknown[][] = [];

    const supabaseAdmin = createSupabaseStub(
      {
        donations: {
          data: {
            id: donationId,
            tenant_id: tenantId,
            missionary_id: missionaryId,
            amount: 5000,
            currency: "usd",
            status: "completed",
            donation_type: "one_time",
            payment_method: "card",
            is_recurring: false,
            refund_amount: 0,
            created_at: "2026-05-01T00:00:00.000Z",
            updated_at: "2026-05-01T00:00:00.000Z",
          },
          error: null,
        },
        contribution_adjustments: emptyRows,
        missionaries: (query) => {
          queriedMissionaryIds.push(query.inFilters.get("id") ?? []);
          expectTenantScoped(query, tenantId);
          expectIncludesIds(query, [missionaryId]);

          return {
            data: [
              {
                id: missionaryId,
                party_id: `${missionaryId}-party`,
              },
            ],
            error: null,
          };
        },
        account_links: (query) => {
          expectTenantScoped(query, tenantId);
          expect(query.inFilters.get("party_id")).toEqual([
            `${missionaryId}-party`,
          ]);

          return {
            data: [
              {
                party_id: `${missionaryId}-party`,
                user_id: `${missionaryId}-login`,
              },
            ],
            error: null,
          };
        },
        profiles: {
          data: [
            {
              id: `${missionaryId}-login`,
              display_name: "",
              full_name: "",
              first_name: "",
              last_name: "",
              email: "worker.before@example.com",
            },
          ],
          error: null,
        },
        ...baseContributionTables(),
      },
      [],
      { [`${missionaryId}-login`]: "worker@example.com" },
    );

    const detail = await loadContributionDetailFromSupabase({
      supabaseAdmin,
      tenantId,
      contributionId: donationId,
    });

    expect(queriedMissionaryIds).toEqual([[missionaryId]]);
    expect(detail.designations.lines).toHaveLength(1);
    const line = detail.designations.lines[0];
    assert.isDefined(line);
    expect(line.missionaryName).toBe("worker@example.com");
    expect(detail.shared.designationSummary.missionaryName).toBe(
      "worker@example.com",
    );
  });

  it("answers each correction request with its id, action, status, reason, requester id and time alone, and reads no profile (AL-2681)", async () => {
    const tenantId = "00000000-0000-4000-8000-000000000001";
    const donationId = "00000000-0000-4000-8000-000000000002";
    const currentFundId = "00000000-0000-4000-8000-000000000010";
    const proposedFundId = "00000000-0000-4000-8000-000000000011";
    const requesterId = "00000000-0000-4000-8000-000000000020";
    const queriedProfileIds: unknown[][] = [];

    const supabaseAdmin = createSupabaseStub(
      {
        donations: {
          data: {
            id: donationId,
            tenant_id: tenantId,
            fund_id: currentFundId,
            amount: 100_000,
            currency: "usd",
            status: "completed",
            donation_type: "one_time",
            payment_method: "card",
            is_recurring: false,
            refund_amount: 0,
            created_at: "2026-05-01T00:00:00.000Z",
            updated_at: "2026-05-01T00:00:00.000Z",
          },
          error: null,
        },
        contribution_adjustments: emptyRows,
        funds: (query) => {
          expectTenantScoped(query, tenantId);
          expectIncludesIds(query, [currentFundId]);

          return {
            data: [{ id: currentFundId, name: "General Fund" }],
            error: null,
          };
        },
        profiles: (query) => {
          queriedProfileIds.push(query.inFilters.get("id") ?? []);

          return {
            data: [{ id: requesterId, display_name: "Joel Ramirez" }],
            error: null,
          };
        },
        ...baseContributionTables(),
        contribution_correction_requests: {
          data: [
            {
              id: "request_amount",
              action_type: "amount_correction",
              status: "pending",
              reason: "Donor sent a larger check",
              requested_by_profile_id: requesterId,
              created_at: "2026-05-06T00:00:00.000Z",
              payload: { amount: 150_000 },
            },
            {
              id: "request_fund",
              action_type: "fund_correction",
              status: "pending",
              reason: "Wrong fund",
              requested_by_profile_id: requesterId,
              created_at: "2026-05-07T00:00:00.000Z",
              payload: { fundId: proposedFundId },
            },
          ],
          error: null,
        },
      },
      [requesterId],
    );

    const detail = await loadContributionDetailFromSupabase({
      supabaseAdmin,
      tenantId,
      contributionId: donationId,
    });

    expect(queriedProfileIds).toEqual([]);
    expect(detail.correctionRequests).toEqual([
      {
        id: "request_amount",
        actionType: "amount_correction",
        status: "pending",
        reason: "Donor sent a larger check",
        requestedByProfileId: requesterId,
        createdAt: "2026-05-06T00:00:00.000Z",
      },
      {
        id: "request_fund",
        actionType: "fund_correction",
        status: "pending",
        reason: "Wrong fund",
        requestedByProfileId: requesterId,
        createdAt: "2026-05-07T00:00:00.000Z",
      },
    ]);
  });

  it("hydrates donor, CRM, correction request, and recurring agreement detail (D-18, AL-2681: the detail also reads the staged gift's holds, answered empty here)", async () => {
    const tenantId = "00000000-0000-4000-8000-000000000011";
    const donationId = "00000000-0000-4000-8000-000000000012";
    const donorId = "00000000-0000-4000-8000-000000000013";
    const donationFundId = "00000000-0000-4000-8000-000000000014";
    const pledgeId = "00000000-0000-4000-8000-000000000015";
    const pledgeFundId = "00000000-0000-4000-8000-000000000016";
    const stagedGiftId = "00000000-0000-4000-8000-000000000017";
    const allocationId = "00000000-0000-4000-8000-000000000018";
    const linkedAllocationId = "00000000-0000-4000-8000-000000000019";
    const pledgeMissionaryId = "00000000-0000-4000-8000-000000000020";

    const historyReads: SupabaseQueryState[] = [];
    const designationReads: SupabaseQueryState[] = [];
    const parentReads: SupabaseQueryState[] = [];

    const supabaseAdmin = createSupabaseStub({
      donations: (query) => {
        // Second donations query: the tenant-scoped gift-history aggregate
        // for the linked recurring agreement.
        if (query.eqFilters.has("pledge_id")) {
          historyReads.push(query);

          return {
            data: [{ gift_date: "2026-05-05T00:00:00.000Z" }],
            error: null,
            count: 6,
          };
        }

        return {
          data: {
            id: donationId,
            tenant_id: tenantId,
            donor_id: donorId,
            fund_id: donationFundId,
            pledge_id: pledgeId,
            amount: 7500,
            currency: "usd",
            status: "completed",
            donation_type: "recurring",
            payment_method: "card",
            stripe_payment_intent_id: "pi_recurring",
            stripe_charge_id: "ch_recurring",
            stripe_refund_ids: ["re_recurring_1", "re_recurring_2"],
            is_recurring: true,
            recurring_interval: "month",
            refund_amount: 0,
            gift_date: "2026-05-05T00:00:00.000Z",
            created_at: "2026-05-05T00:00:00.000Z",
            updated_at: "2026-05-05T00:00:00.000Z",
          },
          error: null,
        };
      },
      contribution_adjustments: emptyRows,
      donors: (query) => {
        expectTenantScoped(query, tenantId);
        expect(query.eqFilters.get("id")).toBe(donorId);

        return {
          data: {
            id: donorId,
            profile_id: "profile_donor",
            name: "Jordan Donor",
            email: "jordan@example.com",
            phone: "555-0100",
            mobile: "555-0101",
            location: "Austin, TX",
            organization: "Jordan Family",
          },
          error: null,
        };
      },
      staged_gifts: {
        data: {
          id: stagedGiftId,
          donation_id: donationId,
          status: "posted",
          receipt_status: "sent",
          crm_post_status: "queued",
          twenty_record_id: "twenty_staged",
        },
        error: null,
      },
      staged_gift_holds: emptyRows,
      staged_gift_allocations: {
        data: [
          {
            id: allocationId,
            amount: 3750,
            fund_id: donationFundId,
            missionary_id: null,
            memo: null,
          },
          {
            id: linkedAllocationId,
            amount: 3750,
            fund_id: donationFundId,
            missionary_id: null,
            memo: null,
          },
        ],
        error: null,
      },
      contribution_operation_audit_events: emptyRows,
      contribution_corrections: emptyRows,
      contribution_correction_requests: {
        data: [
          {
            id: "request_1",
            action_type: "designation_correction",
            status: "pending",
            reason: "Needs review",
            requested_by_profile_id: "profile_requester",
            created_at: "2026-05-06T00:00:00.000Z",
          },
        ],
        error: null,
      },
      donation_crm_links: (query) => {
        expectTenantScoped(query, tenantId);
        const allocationIds = query.inFilters.get("allocation_id");

        if (allocationIds) {
          designationReads.push(query);

          return {
            data: [
              {
                id: "crm_designation",
                scope: "designation",
                allocation_id: allocationId,
                donation_id: null,
                staged_gift_id: null,
                link_status: "failed",
                twenty_record_id: null,
                last_error: "Twenty rejected the child record.",
              },
              {
                id: "crm_designation_linked",
                scope: "designation",
                allocation_id: linkedAllocationId,
                donation_id: donationId,
                staged_gift_id: stagedGiftId,
                link_status: "failed",
                twenty_record_id: null,
                last_error: "Twenty rejected the linked child record.",
              },
            ],
            error: null,
          };
        }

        if (query.eqFilters.get("staged_gift_id") === stagedGiftId) {
          parentReads.push(query);

          return {
            data: [
              {
                id: "crm_parent",
                scope: "parent",
                allocation_id: null,
                donation_id: null,
                staged_gift_id: stagedGiftId,
                link_status: "active",
                twenty_record_id: "twenty_parent",
                last_error: null,
              },
            ],
            error: null,
          };
        }

        expect(query.eqFilters.get("donation_id")).toBe(donationId);

        return {
          data: [
            {
              id: "crm_designation_linked",
              scope: "designation",
              allocation_id: linkedAllocationId,
              donation_id: donationId,
              staged_gift_id: stagedGiftId,
              link_status: "failed",
              twenty_record_id: null,
              last_error: "Twenty rejected the linked child record.",
            },
          ],
          error: null,
        };
      },
      donor_pledges: (query) => {
        expectTenantScoped(query, tenantId);
        expect(query.eqFilters.get("id")).toBe(pledgeId);

        return {
          data: {
            id: pledgeId,
            status: "active",
            frequency: "month",
            amount: 7500,
            currency: "usd",
            fund_id: pledgeFundId,
            missionary_id: pledgeMissionaryId,
            next_payment_date: "2026-06-05",
            next_charge_at: "2026-06-05T12:00:00.000Z",
            stripe_subscription_id: "sub_123",
          },
          error: null,
        };
      },
      missionaries: (query) => {
        expectTenantScoped(query, tenantId);
        expectIncludesIds(query, [pledgeMissionaryId]);

        return {
          data: [
            {
              id: pledgeMissionaryId,
              party_id: `${pledgeMissionaryId}-party`,
            },
          ],
          error: null,
        };
      },
      account_links: (query) => {
        expectTenantScoped(query, tenantId);
        expect(query.inFilters.get("party_id")).toEqual([
          `${pledgeMissionaryId}-party`,
        ]);

        return {
          data: [
            {
              party_id: `${pledgeMissionaryId}-party`,
              user_id: `${pledgeMissionaryId}-login`,
            },
          ],
          error: null,
        };
      },
      profiles: {
        data: [
          {
            id: `${pledgeMissionaryId}-login`,
            display_name: "Pledge Worker",
            full_name: null,
            first_name: null,
            last_name: null,
            email: "pledge.worker@example.com",
          },
        ],
        error: null,
      },
      funds: (query) => {
        expectTenantScoped(query, tenantId);
        expectIncludesIds(query, [donationFundId, pledgeFundId]);

        return {
          data: [
            {
              id: donationFundId,
              name: "General Fund",
              missionary_id: null,
              goal_amount: null,
              start_date: null,
              end_date: null,
            },
            {
              id: pledgeFundId,
              name: "Monthly Support",
              missionary_id: null,
              goal_amount: null,
              start_date: null,
              end_date: null,
            },
          ],
          error: null,
        };
      },
    });

    const detail = await loadContributionDetailFromSupabase({
      supabaseAdmin,
      tenantId,
      contributionId: donationId,
    });

    expect(historyReads.length).toBeGreaterThan(0);

    for (const query of historyReads) {
      expectTenantScoped(query, tenantId);
      expect(query.eqFilters.get("pledge_id")).toBe(pledgeId);
      expect(query.limitCount).toBe(1);
    }

    expect(designationReads.length).toBeGreaterThan(0);

    for (const query of designationReads) {
      expect(new Set(query.inFilters.get("allocation_id"))).toEqual(
        new Set([allocationId, linkedAllocationId]),
      );
      expect(query.eqFilters.get("scope")).toBe("designation");
    }

    expect(parentReads.length).toBeGreaterThan(0);

    for (const query of parentReads) {
      expect(query.eqFilters.get("scope")).toBe("parent");
    }

    expect(detail.donor).toMatchObject({
      id: donorId,
      name: "Jordan Donor",
      email: "jordan@example.com",
      phoneNumbers: ["555-0100", "555-0101"],
    });
    expect(detail.correctionRequests).toEqual([
      {
        id: "request_1",
        actionType: "designation_correction",
        status: "pending",
        reason: "Needs review",
        requestedByProfileId: "profile_requester",
        createdAt: "2026-05-06T00:00:00.000Z",
      },
    ]);
    expect(detail.payment.stripe).toMatchObject({
      paymentIntentId: "pi_recurring",
      chargeId: "ch_recurring",
      refundIds: ["re_recurring_1", "re_recurring_2"],
    });
    expect(detail.crm.parent.twentyRecordId).toBe("twenty_parent");
    expect(detail.crm.designationRecords).toHaveLength(2);
    expect(detail.crm.designationRecords).toEqual(
      expect.arrayContaining([
        {
          allocationId,
          status: "failed",
          twentyRecordId: null,
          lastError: "Twenty rejected the child record.",
        },
        {
          allocationId: linkedAllocationId,
          status: "failed",
          twentyRecordId: null,
          lastError: "Twenty rejected the linked child record.",
        },
      ]),
    );
    expect(detail.crm.failedScopes).toHaveLength(2);
    expect(detail.crm.failedScopes).toEqual(
      expect.arrayContaining([
        { scope: "designation", allocationId },
        { scope: "designation", allocationId: linkedAllocationId },
      ]),
    );
    expect(detail.recurring).toMatchObject({
      isRecurring: true,
      interval: "month",
      pledgeId,
      providerRecurrenceWithoutAgreement: false,
      agreement: {
        id: pledgeId,
        fundId: pledgeFundId,
        fundName: "Monthly Support",
        missionaryId: pledgeMissionaryId,
        missionaryName: "Pledge Worker",
        stripeSubscriptionId: "sub_123",
        linkedGiftCount: 6,
        lastLinkedGiftAt: "2026-05-05T00:00:00.000Z",
      },
    });
  });

  it("hydrates summary labels from the effective missionary after corrections", async () => {
    const tenantId = "00000000-0000-4000-8000-000000000021";
    const donationId = "00000000-0000-4000-8000-000000000022";
    const originalMissionaryId = "00000000-0000-4000-8000-000000000023";
    const effectiveMissionaryId = "00000000-0000-4000-8000-000000000024";
    const queriedMissionaryIds: unknown[][] = [];

    const supabaseAdmin = createSupabaseStub({
      donations: {
        data: {
          id: donationId,
          tenant_id: tenantId,
          missionary_id: originalMissionaryId,
          amount: 5000,
          currency: "usd",
          status: "completed",
          donation_type: "one_time",
          payment_method: "card",
          is_recurring: false,
          refund_amount: 0,
          created_at: "2026-05-01T00:00:00.000Z",
          updated_at: "2026-05-01T00:00:00.000Z",
        },
        error: null,
      },
      contribution_adjustments: {
        data: [
          {
            id: "adjustment_1",
            adjustment_type: "allocation_correction",
            status: "applied",
            effective_values: { missionaryId: effectiveMissionaryId },
            reason: "Correct missionary",
            actor_profile_id: "profile_actor",
            source_surface: "contribution_hub",
            created_at: "2026-05-02T00:00:00.000Z",
          },
        ],
        error: null,
      },
      missionaries: (query) => {
        queriedMissionaryIds.push(query.inFilters.get("id") ?? []);
        expectTenantScoped(query, tenantId);
        expectIncludesIds(query, [effectiveMissionaryId]);

        return {
          data: [
            {
              id: effectiveMissionaryId,
              party_id: `${effectiveMissionaryId}-party`,
            },
          ],
          error: null,
        };
      },
      account_links: (query) => {
        expectTenantScoped(query, tenantId);
        expect(query.inFilters.get("party_id")).toEqual([
          `${effectiveMissionaryId}-party`,
        ]);

        return {
          data: [
            {
              party_id: `${effectiveMissionaryId}-party`,
              user_id: `${effectiveMissionaryId}-login`,
            },
          ],
          error: null,
        };
      },
      profiles: {
        data: [
          {
            id: `${effectiveMissionaryId}-login`,
            display_name: "Correct Worker",
            full_name: null,
            first_name: null,
            last_name: null,
            email: "correct@example.com",
          },
        ],
        error: null,
      },
      ...baseContributionTables(),
    });

    const detail = await loadContributionDetailFromSupabase({
      supabaseAdmin,
      tenantId,
      contributionId: donationId,
    });

    expect(queriedMissionaryIds).toEqual([[effectiveMissionaryId]]);
    expect(detail.original.missionaryId).toBe(originalMissionaryId);
    expect(detail.effective.missionaryId).toBe(effectiveMissionaryId);
    const line1 = detail.designations.lines[0];
    assert.isDefined(line1);
    expect(line1.missionaryId).toBe(effectiveMissionaryId);
    expect(detail.shared.designationSummary.missionaryName).toBe(
      "Correct Worker",
    );
  });
});

function createCorrectionInsertStub() {
  const payload = z.object({
    status: z.string(),
    applied_at: z.string().nullable(),
  });

  const inserts: z.infer<typeof payload>[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);

    if (
      pathname !== "/rest/v1/contribution_corrections" ||
      init?.method !== "POST"
    ) {
      throw new Error(`Unexpected correction request: ${pathname}`);
    }

    inserts.push(await parsePostgrestJsonBody(init, payload));

    return Response.json({ id: "correction-1" });
  });

  return { client, inserts };
}

function correctionRecordInput(
  overrides: Partial<ContributionCorrectionRecordInput> = {},
): ContributionCorrectionRecordInput {
  return {
    tenantId: "tenant-1",
    contributionId: "donation-1",
    actorProfileId: "profile-1",
    sourceSurface: "contribution_hub",
    correctionType: "refund",
    reason: "Donor requested a refund",
    ...overrides,
  };
}

describe("the detail's history on the caller's session", () => {
  it("merges the gift's staff commands from audit_logs with the operation audit events, newest first", async () => {
    const tenantId = "00000000-0000-4000-8000-000000000001";
    const donationId = "00000000-0000-4000-8000-000000000002";
    const stagedGiftId = "00000000-0000-4000-8000-000000000003";
    const postedGiftId = "00000000-0000-4000-8000-000000000004";
    const auditReads: SupabaseQueryState[] = [];

    const sessionClient = createSupabaseStub({
      donations: {
        data: {
          id: donationId,
          tenant_id: tenantId,
          amount: 5000,
          currency: "usd",
          status: "completed",
          donation_type: "one_time",
          payment_method: "card",
          is_recurring: false,
          refund_amount: 0,
          created_at: "2026-05-01T00:00:00.000Z",
          updated_at: "2026-05-01T00:00:00.000Z",
        },
        error: null,
      },
      contribution_adjustments: emptyRows,
      ...baseContributionTables(),
      staged_gifts: {
        data: {
          id: stagedGiftId,
          donation_id: donationId,
          status: "posted",
          updated_at: "2026-05-04T00:00:00.000Z",
        },
        error: null,
      },
      posted_gifts: { data: { id: postedGiftId }, error: null },
      staged_gift_allocations: emptyRows,
      contribution_operation_audit_events: {
        data: [
          {
            id: "operation-1",
            operation: "resend_receipt",
            source_surface: "contribution_hub",
            reason: null,
            created_at: "2026-05-02T00:00:00.000Z",
          },
        ],
        error: null,
      },
      audit_logs: (query) => {
        auditReads.push(query);

        return {
          data: [
            {
              id: "log-relink",
              action: "staged_gift_donor_relinked",
              details: { source_surface: "donor_crm_record" },
              created_at: "2026-05-03T00:00:00.000Z",
            },
            {
              id: "log-posted",
              action: "staged_gift_posted",
              details: { staged_gift_id: stagedGiftId },
              created_at: "2026-05-05T00:00:00.000Z",
            },
            {
              id: "log-resend",
              action: "receipt_resend_requested",
              details: { source_surface: "contribution_hub" },
              created_at: "2026-05-06T00:00:00.000Z",
            },
          ],
          error: null,
        };
      },
    });

    const detail = await loadContributionDetailFromSupabase({
      sessionClient,
      tenantId,
      contributionId: donationId,
      withHolds: false,
    });

    expect(auditReads).toHaveLength(1);
    const auditRead = auditReads[0];
    assert.isDefined(auditRead);
    expect(auditRead.eqFilters.get("tenant_id")).toBe(tenantId);
    const auditRead1 = auditReads[0];
    assert.isDefined(auditRead1);
    expect(new Set(auditRead1.inFilters.get("resource_id"))).toEqual(
      new Set([stagedGiftId, postedGiftId]),
    );
    const auditRead2 = auditReads[0];
    assert.isDefined(auditRead2);
    expect(new Set(auditRead2.inFilters.get("action"))).toEqual(
      new Set([
        "staged_gift_posted",
        "staged_gift_donor_relinked",
        "receipt_resend_requested",
      ]),
    );
    expect(
      detail.auditEvents.map(({ id, actionType, sourceSurface }) => [
        id,
        actionType,
        sourceSurface,
      ]),
    ).toEqual([
      ["log-resend", "resend_receipt", "contribution_hub"],
      ["log-posted", "approve_staged_gift", "api"],
      ["log-relink", "donor_relink", "donor_crm_record"],
      ["operation-1", "resend_receipt", "contribution_hub"],
    ]);
  });

  it("an admin read of the detail does not read audit_logs", async () => {
    const supabaseAdmin = createSupabaseStub({
      donations: {
        data: {
          id: "00000000-0000-4000-8000-000000000002",
          tenant_id: "00000000-0000-4000-8000-000000000001",
          amount: 5000,
          currency: "usd",
          status: "completed",
          created_at: "2026-05-01T00:00:00.000Z",
          updated_at: "2026-05-01T00:00:00.000Z",
        },
        error: null,
      },
      contribution_adjustments: emptyRows,
      ...baseContributionTables(),
    });

    await expect(
      loadContributionDetailFromSupabase({
        supabaseAdmin,
        tenantId: "00000000-0000-4000-8000-000000000001",
        contributionId: "00000000-0000-4000-8000-000000000002",
      }),
    ).resolves.toMatchObject({ auditEvents: [] });
  });
});

describe("createContributionCorrectionRecord", () => {
  it("stamps applied_at for applied corrections (including the default status)", async () => {
    const explicit = createCorrectionInsertStub();
    await createContributionCorrectionRecord({
      supabaseAdmin: explicit.client,
      correction: correctionRecordInput({ status: "applied" }),
    });

    const defaulted = createCorrectionInsertStub();
    await createContributionCorrectionRecord({
      supabaseAdmin: defaulted.client,
      correction: correctionRecordInput(),
    });

    const explicitInsert = explicit.inserts[0];
    assert.isDefined(explicitInsert);
    expect(explicitInsert).toMatchObject({ status: "applied" });
    expect(explicitInsert.applied_at).toBeTypeOf("string");

    const defaultedInsert = defaulted.inserts[0];
    assert.isDefined(defaultedInsert);
    expect(defaultedInsert).toMatchObject({ status: "applied" });
    expect(defaultedInsert.applied_at).toBeTypeOf("string");
  });

  it.each(["pending", "failed"] as const)(
    "records %s corrections without an applied_at timestamp",
    async (status) => {
      const stub = createCorrectionInsertStub();

      await createContributionCorrectionRecord({
        supabaseAdmin: stub.client,
        correction: correctionRecordInput({ status }),
      });

      // A correction that has not (or never) applied must not carry an
      // applied timestamp implying finality (#265).
      expect(stub.inserts[0]).toMatchObject({
        status,
        applied_at: null,
      });
    },
  );
});
