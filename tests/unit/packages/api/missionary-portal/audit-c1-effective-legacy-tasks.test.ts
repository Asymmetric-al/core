import { z } from "zod";
import { staffGiverRows } from "../../../../../packages/api/tests/fixtures/staff-giver-readers";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it } from "vitest";
import type { JsonObject } from "../../../../../packages/database/types/json";
import type { LegacyGiftMoney } from "../../../../../packages/api/src/shared/effective-legacy-gifts";
import { jsonObjectSchema } from "../../../../../packages/database/types/json";

import { mapContributionAdjustmentRow } from "../../../../../packages/api/src/admin/contribution-shared/effective-values";
import { buildAdminCrmReport } from "../../../../../packages/api/src/admin/crm/reports/service";
import {
  projectMetricsMoney,
  readMissionaryGiftHistory,
} from "../../../../../packages/api/src/missionaries/metrics";
import { getMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/service";
import {
  holdsLegacyGift,
  toWorkerLegacyGift,
} from "../../../../../packages/api/src/shared/effective-legacy-gifts";
import {
  StrictTableQuery,
  strictTableClient,
} from "../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  standardWorker,
  WORKER_NAMES_SELECT,
  workerNamesResponse,
} from "../../../../../packages/api/tests/fixtures/worker-names";
import {
  buildNeedsYou,
  recentGifts,
} from "../../../../../packages/missionary/components/home/home-model";

function homeSnapshot(
  snapshot: Awaited<ReturnType<typeof getMissionaryPortalSnapshot>>,
) {
  return {
    ...snapshot,
    publicPage: {
      ...snapshot.publicPage,
      socialLinks: jsonObjectSchema.parse(snapshot.publicPage.socialLinks),
    },
  };
}

const TENANT = "11111111-1111-4111-8111-111111111111";
const WORKER = "22222222-2222-4222-8222-222222222222";
const PROFILE = "33333333-3333-4333-8333-333333333333";
const ASSIGNMENT = "44444444-4444-4444-8444-444444444444";

type Row = JsonObject & { donation_id?: string | null };

type Gift = Row & LegacyGiftMoney;

function createFakeClient(
  tables: Record<string, Row[]> & { donations: Gift[] },
) {
  const strict = strictTableClient(tables);

  const answer = (name: string, rows: readonly Row[]) =>
    new StrictTableQuery(name, rows, { functionCall: true });

  const fixture = {
    rpc(name: string, args?: { p_donation_ids?: string[] }) {
      if (name === "missionary_own_workspace_record") {
        return strict.from("missionaries");
      }

      if (name === "missionary_own_partners") {
        return strict.from("donors");
      }

      if (
        name === "missionary_posted_effective_lines" ||
        name === "posted_gift_effective_lines_for_staff"
      ) {
        return answer(name, []);
      }

      if (name === "missionary_own_tasks") {
        return strict.from("missionary_tasks");
      }

      if (name === "missionary_own_legacy_adjustments") {
        const ids = Array.isArray(args?.p_donation_ids)
          ? args.p_donation_ids
          : [];

        return answer(
          name,
          (tables.contribution_adjustments ?? []).filter(
            (row) =>
              row.status === "applied" && ids.includes(String(row.donation_id)),
          ),
        );
      }

      if (name === "missionary_own_legacy_gifts") {
        const correctionsOf = (row: Row) =>
          (tables.contribution_adjustments ?? [])
            .filter(
              (adjustment) =>
                adjustment.status === "applied" &&
                adjustment.donation_id === row.id,
            )
            .map(mapContributionAdjustmentRow);

        return answer(
          name,
          (tables.donations ?? [])
            .filter(
              (row) =>
                row.intake_format === "legacy_header" &&
                holdsLegacyGift(row, correctionsOf(row), WORKER),
            )
            .map((row) => toWorkerLegacyGift(row, correctionsOf(row), WORKER))
            .filter((row) => row !== null),
        );
      }

      if (name === "staff_contribution_list") {
        return answer(name, staffGiverRows(name, tables, args) ?? []);
      }

      throw new Error(`Unexpected RPC ${name}`);
    },
    from: (table: string) => strict.from(table),
  };

  return createFakeSupabaseClient(async (request, init) => {
    const url = postgrestRequestUrl(request);
    const name = defined(url.pathname.split("/").at(-1));
    const params = url.searchParams;

    if (
      name === "missionaries" &&
      params.get("select") === WORKER_NAMES_SELECT
    ) {
      return workerNamesResponse(url, [
        standardWorker(WORKER, TENANT, "Sam Ortiz"),
      ]);
    }

    const idFilter = params.get("id");
    const after = idFilter?.startsWith("gt.") ? idFilter.slice(3) : null;

    const args =
      name === "missionary_own_legacy_adjustments" ||
      name === "staff_contribution_list"
        ? z
            .object({ p_donation_ids: z.array(z.string()).optional() })
            .parse(await new Response(init?.body).json())
        : undefined;

    const query = url.pathname.includes("/rpc/")
      ? fixture.rpc(name, args)
      : fixture.from(name);

    for (const [column, filter] of params) {
      if (column === "select") {
        query.select(filter);
      } else if (column === "order") {
        for (const clause of filter.split(",")) {
          const [key, direction, nulls] = clause.split(".");

          query.order(defined(key), {
            ascending: direction !== "desc",
            ...(nulls !== undefined && { nullsFirst: nulls === "nullsfirst" }),
          });
        }
      } else if (column === "limit" || (column === "id" && after !== null)) {
        if (after === null) {
          const offset = Number(params.get("offset"));

          query.range(offset, offset + Number(filter) - 1);
        }
      } else if (filter.startsWith("eq.")) {
        query.eq(column, filter.slice(3));
      } else if (filter.startsWith("neq.")) {
        query.neq(column, filter.slice(4));
      } else if (filter.startsWith("gte.")) {
        query.gte(column, filter.slice(4));
      } else if (filter.startsWith("gt.")) {
        query.gt(column, filter.slice(3));
      } else if (filter.startsWith("in.(")) {
        query.in(column, filter.slice(4, -1).split(","));
      } else if (column !== "offset") {
        throw new Error(`Unexpected filter ${column}=${filter}`);
      }
    }

    if (
      new Headers(init?.headers).get("accept") ===
      "application/vnd.pgrst.object+json"
    ) {
      query.single();
    }

    const { data, error } = await query;

    if (error) {
      return Response.json(error, { status: 406 });
    }

    return Response.json(
      after !== null && Array.isArray(data)
        ? z
            .array(z.looseObject({ id: z.string() }))
            .parse(data)
            .filter((row) => row.id > after)
            .slice(0, Number(params.get("limit")))
        : data,
    );
  });
}

describe("Audit 3 H5: Missionary Home, Analytics, and Staff Reports agree on corrected and refunded legacy giving", () => {
  it("matches corrected gift, partial refund, and full refund across Home, Analytics, and Reports while preserving donor anonymity", async () => {
    const legacyDonations: Gift[] = [
      {
        id: "gift-corrected",
        tenant_id: TENANT,
        donor_id: "donor-named",
        fund_id: "fund-1",
        missionary_id: WORKER,
        amount: 10_050,
        refund_amount: 0,
        currency: "usd",
        status: "completed",
        donation_type: "one_time",
        is_recurring: false,
        is_anonymous: false,
        intake_format: "legacy_header",
        gift_date: "2026-08-10T00:00:00.000Z",
        created_at: "2026-08-10T00:00:00.000Z",
      },
      {
        id: "gift-partial-refund",
        tenant_id: TENANT,
        donor_id: "donor-anon",
        fund_id: "fund-1",
        missionary_id: WORKER,
        amount: 10_000,
        refund_amount: 3250,
        currency: "usd",
        status: "completed",
        donation_type: "one_time",
        is_recurring: false,
        is_anonymous: true,
        intake_format: "legacy_header",
        gift_date: "2026-08-11T00:00:00.000Z",
        created_at: "2026-08-11T00:00:00.000Z",
      },
      {
        id: "gift-full-refund",
        tenant_id: TENANT,
        donor_id: "donor-named",
        fund_id: "fund-1",
        missionary_id: WORKER,
        amount: 8000,
        refund_amount: 8000,
        currency: "usd",
        status: "completed",
        donation_type: "one_time",
        is_recurring: false,
        is_anonymous: false,
        intake_format: "legacy_header",
        gift_date: "2026-08-12T00:00:00.000Z",
        created_at: "2026-08-12T00:00:00.000Z",
      },
    ];

    const adjustments: Row[] = [
      {
        id: "adj-1",
        tenant_id: TENANT,
        donation_id: "gift-corrected",
        status: "applied",
        effective_values: { amountCents: 15_075 },
        created_at: "2026-08-13T00:00:00.000Z",
      },
    ];

    const client = createFakeClient({
      profiles: [
        {
          id: PROFILE,
          email: "worker@example.test",
          first_name: "Sam",
          last_name: "Ortiz",
          full_name: "Sam Ortiz",
          display_name: "Sam Ortiz",
          phone: null,
        },
      ],
      missionaries: [
        {
          id: WORKER,
          tenant_id: TENANT,
          worker_public_profile: null,
          mission_field: "Tokyo",
          funding_goal: 500_000,
          current_funding: 200_000,
          location: "Tokyo",
          phone: null,
          timezone: "Asia/Tokyo",
          region: "Asia",
          social_links: {},
        },
      ],
      donors: [
        {
          id: "donor-named",
          tenant_id: TENANT,
          ministry_assignment_id: WORKER,
          name: "Ada Lovelace",
          email: "ada@example.test",
          status: "active",
          giving_preferences: { defaultAnonymousToRecipient: false },
          named_to_worker: true,
          donor_is_restricted_party: false,
        },
        {
          id: "donor-anon",
          tenant_id: TENANT,
          ministry_assignment_id: WORKER,
          name: "Hidden Giver",
          email: "hidden@example.test",
          status: "active",
          giving_preferences: { defaultAnonymousToRecipient: true },
          named_to_worker: false,
          donor_is_restricted_party: false,
        },
      ],
      funds: [{ id: "fund-1", tenant_id: TENANT, name: "Sam Support" }],
      donations: legacyDonations,
      contribution_adjustments: adjustments,
      donor_pledges: [],
      posts: [],
      missionary_tasks: [],
    });

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: client,
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
    });

    const homeGifts = recentGifts(homeSnapshot(snapshot), 10);

    expect(homeGifts.map((g) => [g.id, g.amountCents, g.name])).toEqual([
      ["gift-partial-refund", 6750, "Anonymous partner"],
      ["gift-corrected", 15_075, "Ada Lovelace"],
    ]);
    expect(homeGifts.find((g) => g.id === "gift-full-refund")).toBeUndefined();
    expect(snapshot.support.giftCount).toBe(2);

    const historyRes = await readMissionaryGiftHistory(
      client,
      WORKER,
      "2026-01-01T00:00:00.000Z",
      { tenantId: TENANT, useMissionaryReader: true },
    );

    expect(historyRes.error).toBeNull();
    const analytics = projectMetricsMoney(historyRes.data ?? []);

    const analyticsSettled = analytics.donations.filter(
      (g) => g.status === "completed",
    );

    expect(analyticsSettled.map((g) => [g.id, g.amount])).toEqual([
      ["gift-corrected", 15_075],
      ["gift-partial-refund", 6750],
    ]);
    expect(
      analytics.donations.find((g) => g.id === "gift-full-refund")?.status,
    ).toBe("refunded");

    const report = await buildAdminCrmReport({
      sessionClient: client,
      tenantId: TENANT,
      params: {
        slice: "missionaries",
        filters: { search: null, dateFrom: null, dateTo: null },
      },
    });

    const workerRow = report.rows.find((row) => row.id === WORKER);
    expect(workerRow?.amountCents).toBe(15_075 + 6750);
    expect(workerRow?.giftCount).toBe(2);
  });
});

describe("Audit C1 F2: a corrected currency reaches Missionary Home and Analytics as staff Reports count it", () => {
  it("shows a gift whose amount and currency were corrected with the corrected amount in the corrected currency everywhere, and leaves a gift with no correction as it was", async () => {
    const legacyGift = (id: string, donorId: string, day: string) => ({
      id,
      tenant_id: TENANT,
      donor_id: donorId,
      fund_id: "fund-1",
      missionary_id: WORKER,
      amount: id === "gift-recurrency" ? 10_000 : 5000,
      refund_amount: 0,
      currency: "usd",
      status: "completed",
      donation_type: "one_time",
      is_recurring: false,
      is_anonymous: false,
      intake_format: "legacy_header",
      gift_date: `2026-08-${day}T00:00:00.000Z`,
      created_at: `2026-08-${day}T00:00:00.000Z`,
    });

    const partner = (id: string, name: string) => ({
      id,
      tenant_id: TENANT,
      ministry_assignment_id: WORKER,
      name,
      email: `${id}@example.test`,
      status: "active",
      giving_preferences: { defaultAnonymousToRecipient: false },
      named_to_worker: true,
      donor_is_restricted_party: false,
    });

    const client = createFakeClient({
      profiles: [
        {
          id: PROFILE,
          email: "worker@example.test",
          first_name: "Sam",
          last_name: "Ortiz",
          full_name: "Sam Ortiz",
          display_name: "Sam Ortiz",
          phone: null,
        },
      ],
      missionaries: [
        {
          id: WORKER,
          tenant_id: TENANT,
          worker_public_profile: null,
          mission_field: "Tokyo",
          funding_goal: 500_000,
          current_funding: 200_000,
          location: "Tokyo",
          phone: null,
          timezone: "Asia/Tokyo",
          region: "Asia",
          social_links: {},
        },
      ],
      donors: [
        partner("donor-corrected", "Corrected Giver"),
        partner("donor-plain", "Plain Giver"),
      ],
      funds: [{ id: "fund-1", tenant_id: TENANT, name: "Sam Support" }],
      donations: [
        legacyGift("gift-recurrency", "donor-corrected", "10"),
        legacyGift("gift-plain", "donor-plain", "11"),
      ],
      contribution_adjustments: [
        {
          id: "adj-currency",
          tenant_id: TENANT,
          donation_id: "gift-recurrency",
          status: "applied",
          effective_values: { amountCents: 8000, currency: "eur" },
          created_at: "2026-08-12T00:00:00.000Z",
        },
      ],
      donor_pledges: [],
      posts: [],
      missionary_tasks: [],
    });

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: client,
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
    });

    const home = new Map(
      recentGifts(homeSnapshot(snapshot), 10).map((gift) => [
        gift.id,
        [gift.amountCents, gift.currency?.toUpperCase() ?? null],
      ]),
    );

    const historyRes = await readMissionaryGiftHistory(
      client,
      WORKER,
      "2026-01-01T00:00:00.000Z",
      { tenantId: TENANT, useMissionaryReader: true },
    );

    expect(historyRes.error).toBeNull();

    const analytics = new Map(
      projectMetricsMoney(historyRes.data ?? []).donations.map((gift) => [
        gift.id,
        [gift.amount, gift.currency],
      ]),
    );

    const report = await buildAdminCrmReport({
      sessionClient: client,
      tenantId: TENANT,
      params: {
        slice: "donors",
        filters: { search: null, dateFrom: null, dateTo: null },
      },
    });

    const reports = new Map(
      report.rows.map((row) => [
        row.id,
        [row.amountCents, row.metadata?.currency ?? null],
      ]),
    );

    expect(reports.get("donor-corrected")).toEqual([8000, "EUR"]);
    expect(home.get("gift-recurrency")).toEqual([8000, "EUR"]);
    expect(analytics.get("gift-recurrency")).toEqual([8000, "EUR"]);

    expect(reports.get("donor-plain")).toEqual([5000, "USD"]);
    expect(home.get("gift-plain")).toEqual([5000, "USD"]);
    expect(analytics.get("gift-plain")).toEqual([5000, "USD"]);

    const stored = {
      amount: 5000,
      currency: "Usd",
      status: "completed",
      missionary_id: WORKER,
    };

    expect(toWorkerLegacyGift(stored, [], WORKER)?.currency).toBe("Usd");
    expect(
      toWorkerLegacyGift(
        stored,
        [
          mapContributionAdjustmentRow({
            id: "adj-amount",
            donation_id: "gift-stored",
            status: "applied",
            effective_values: { amountCents: 4000 },
            created_at: "2026-08-12T00:00:00.000Z",
          }),
        ],
        WORKER,
      ),
    ).toMatchObject({ amount: 4000, currency: "Usd" });
  });
});

describe("Audit 3 M11: Missionary Home overdue task count and oldest task include open tasks past 100 closed tasks", () => {
  it("reports overdue tasks sitting behind 105 closed tasks on the board", async () => {
    const closedTasks: Row[] = Array.from({ length: 105 }, (_, i) => ({
      id: `task-closed-${i}`,
      tenant_id: TENANT,
      donor_id: null,
      title: `Closed task ${i}`,
      description: null,
      task_type: "to_do",
      status: i % 2 === 0 ? "completed" : "deferred",
      priority: "low",
      sort_key: i,
      due_date: "2026-01-01T00:00:00.000Z",
      completed_at: "2026-01-02T00:00:00.000Z",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
    }));

    const overdueTasks: Row[] = [
      {
        id: "task-overdue-newer",
        tenant_id: TENANT,
        donor_id: null,
        title: "Email partner update",
        description: null,
        task_type: "email",
        status: "not_started",
        priority: "medium",
        sort_key: 200,
        due_date: "2026-08-18T00:00:00.000Z",
        completed_at: null,
        created_at: "2026-08-01T00:00:00.000Z",
        updated_at: "2026-08-01T00:00:00.000Z",
      },
      {
        id: "task-overdue-oldest",
        tenant_id: TENANT,
        donor_id: null,
        title: "Call oldest overdue partner",
        description: null,
        task_type: "call",
        status: "in_progress",
        priority: "high",
        sort_key: 201,
        due_date: "2026-08-05T00:00:00.000Z",
        completed_at: null,
        created_at: "2026-08-01T00:00:00.000Z",
        updated_at: "2026-08-01T00:00:00.000Z",
      },
    ];

    const client = createFakeClient({
      profiles: [
        {
          id: PROFILE,
          email: "worker@example.test",
          first_name: "Sam",
          last_name: "Ortiz",
          full_name: "Sam Ortiz",
          display_name: "Sam Ortiz",
          phone: null,
        },
      ],
      missionaries: [
        {
          id: WORKER,
          tenant_id: TENANT,
          worker_public_profile: null,
          mission_field: "Tokyo",
          funding_goal: 500_000,
          current_funding: 200_000,
          location: "Tokyo",
          phone: null,
          timezone: "Asia/Tokyo",
          region: "Asia",
          social_links: {},
        },
      ],
      donors: [],
      donations: [],
      donor_pledges: [],
      posts: [],
      missionary_tasks: [...closedTasks, ...overdueTasks],
    });

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: client,
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
    });

    const needsYou = buildNeedsYou({
      snapshot: homeSnapshot(snapshot),
      followRequestCount: 0,
      now: new Date(2026, 7, 20),
    });

    const overdueItem = needsYou.find((item) => item.kind === "overdue-tasks");
    expect(overdueItem).toMatchObject({
      title: "2 overdue tasks",
      detail: "Oldest: Call oldest overdue partner",
    });
  });
});
