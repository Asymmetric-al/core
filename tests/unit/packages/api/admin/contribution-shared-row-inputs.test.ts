import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  applyEffectiveContributionToDonation,
  assembleSharedContributionEffectiveState,
  buildSharedContributionDesignationSets,
  collectSharedContributionLookupIds,
  loadSharedContributionRowInputs,
  toContributionCents,
} from "../../../../../packages/api/src/admin/contribution-shared/row-inputs";
import { buildContributionGridRow } from "../../../../../packages/api/src/admin/contributions/model";
import { shownGiver } from "./contribution-giver-fixture";
import { buildCrmGiftHistoryRow } from "../../../../../packages/api/src/admin/crm/detail/gift-history";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictReadFetch } from "./organization-funds-fixture";
import type { JsonObject } from "@asym/database/types";

import type {
  DesignationAllocationInput,
  DesignationFundInput,
} from "../../../../../packages/api/src/admin/contribution-shared/designation-set";

const donation = {
  id: "donation-1",
  donor_id: "donor-1",
  missionary_id: "missionary-1",
  fund_id: "fund-1",
  amount: 25_000,
  currency: "usd",
  status: "completed",
  gift_date: "2026-04-08",
  refund_amount: 0,
  refunded_at: null,
  created_at: "2026-04-08T10:00:00.000Z",
  updated_at: "2026-04-08T12:00:00.000Z",
};

const donor = {
  id: "donor-1",
  name: "Alice Johnson",
  email: "alice@example.com",
};

const funds = new Map<string, DesignationFundInput>([
  [
    "fund-1",
    {
      id: "fund-1",
      name: "Clean Water Initiative",
      missionary_id: null,
      goal_amount: 100_000,
      start_date: null,
      end_date: null,
    },
  ],
  [
    "fund-2",
    {
      id: "fund-2",
      name: "Martinez Family Support",
      missionary_id: "missionary-1",
      goal_amount: null,
      start_date: null,
      end_date: null,
    },
  ],
]);

const missionaries = new Map<string, string | null>([
  ["missionary-1", "John Martinez"],
]);

const appliedAmountAdjustment = {
  id: "adjustment-1",
  donation_id: "donation-1",
  adjustment_type: "amount_correction",
  status: "applied",
  effective_values: { amountCents: 30_000, fundId: "fund-2" },
  reason: "Donor intended a larger split gift.",
  actor_profile_id: "profile-1",
  source_surface: "contributions_hub",
  created_at: "2026-04-10T09:00:00.000Z",
};

describe("admin/contribution-shared/row-inputs", () => {
  it("normalizes BIGINT amounts that arrive as strings", () => {
    expect(toContributionCents("25000")).toBe(25_000);
    expect(toContributionCents(25_000.4)).toBe(25_000);
    expect(toContributionCents(null)).toBe(0);
    expect(toContributionCents("not-a-number")).toBe(0);
  });

  it("merges corrections and pending requests into one correction list", () => {
    const { correctionsByDonationId } =
      assembleSharedContributionEffectiveState({
        donations: [donation],
        corrections: [{ donation_id: "donation-1", status: "applied" }],
        correctionRequests: [{ donation_id: "donation-1", status: "pending" }],
        adjustments: [],
      });

    expect(correctionsByDonationId.get("donation-1")).toEqual([
      { status: "applied" },
      { status: "pending" },
    ]);
  });

  it("derives effective values from applied adjustments only", () => {
    const { effectiveByDonationId } = assembleSharedContributionEffectiveState({
      donations: [donation],
      corrections: [],
      correctionRequests: [],
      adjustments: [
        appliedAmountAdjustment,
        {
          ...appliedAmountAdjustment,
          id: "adjustment-2",
          status: "reversed",
          effective_values: { amountCents: 1 },
          created_at: "2026-04-11T09:00:00.000Z",
        },
      ],
    });

    const effective = effectiveByDonationId.get("donation-1")?.effective;
    expect(effective).toEqual({
      amountCents: 30_000,
      fundId: "fund-2",
      missionaryId: "missionary-1",
      paymentStatus: "completed",
    });
  });

  it("applies effective values onto the donation row for grid derivation", () => {
    const { effectiveByDonationId } = assembleSharedContributionEffectiveState({
      donations: [donation],
      corrections: [],
      correctionRequests: [],
      adjustments: [appliedAmountAdjustment],
    });

    const effectiveDonation = applyEffectiveContributionToDonation(
      donation,
      effectiveByDonationId,
    );

    expect(effectiveDonation.amount).toBe(30_000);
    expect(effectiveDonation.fund_id).toBe("fund-2");

    const untouched = applyEffectiveContributionToDonation(
      { ...donation, id: "donation-unknown" },
      effectiveByDonationId,
    );

    expect(untouched.amount).toBe(25_000);
  });

  it("collects lookup ids from donations, staged gifts, allocations, effective values, and extras", () => {
    const { effectiveByDonationId } = assembleSharedContributionEffectiveState({
      donations: [donation],
      corrections: [],
      correctionRequests: [],
      adjustments: [appliedAmountAdjustment],
    });

    const { fundIds, missionaryIds } = collectSharedContributionLookupIds({
      donations: [donation],
      stagedGifts: [
        {
          id: "staged-1",
          donation_id: "donation-1",
          fund_id: "fund-3",
          missionary_id: null,
        },
      ],
      allocations: [
        {
          id: "alloc-1",
          staged_gift_id: "staged-1",
          amount: 10_000,
          fund_id: "fund-4",
          missionary_id: "missionary-2",
          memo: null,
        },
      ],
      effectiveByDonationId,
      extraFundIds: ["fund-5", null],
      extraMissionaryIds: ["missionary-3", undefined],
    });

    expect(fundIds.sort()).toEqual([
      "fund-1",
      "fund-2",
      "fund-3",
      "fund-4",
      "fund-5",
    ]);
    expect(missionaryIds.sort()).toEqual([
      "missionary-1",
      "missionary-2",
      "missionary-3",
    ]);
  });

  it("builds designation sets that reconcile to the effective gift amount", () => {
    const { effectiveByDonationId } = assembleSharedContributionEffectiveState({
      donations: [donation],
      corrections: [],
      correctionRequests: [],
      adjustments: [appliedAmountAdjustment],
    });

    const allocationsByStagedGiftId = new Map<
      string,
      DesignationAllocationInput[]
    >([
      [
        "staged-1",
        [
          {
            id: "alloc-1",
            amount: 10_000,
            fund_id: "fund-1",
            missionary_id: null,
            memo: null,
          },
          {
            id: "alloc-2",
            amount: 20_000,
            fund_id: "fund-2",
            missionary_id: "missionary-1",
            memo: null,
          },
        ],
      ],
    ]);

    const sets = buildSharedContributionDesignationSets({
      donations: [donation],
      stagedGifts: [{ id: "staged-1", donation_id: "donation-1" }],
      allocationsByStagedGiftId,
      effectiveByDonationId,
      funds,
      missionaries,
    });

    const set = sets.get("donation-1");
    expect(set?.lines).toHaveLength(2);
    expect(set?.totalAmountCents).toBe(30_000);
    expect(set?.reconcilesToGiftAmount).toBe(true);
  });

  it("falls back to a single effective-amount line when no allocations exist", () => {
    const { effectiveByDonationId } = assembleSharedContributionEffectiveState({
      donations: [donation],
      corrections: [],
      correctionRequests: [],
      adjustments: [appliedAmountAdjustment],
    });

    const sets = buildSharedContributionDesignationSets({
      donations: [donation],
      stagedGifts: [],
      allocationsByStagedGiftId: new Map(),
      effectiveByDonationId,
      funds,
      missionaries,
    });

    const set = sets.get("donation-1");
    expect(set?.lines).toHaveLength(1);
    expect(set?.lines[0]?.fundId).toBe("fund-2");
    expect(set?.lines[0]?.amountCents).toBe(30_000);
    expect(set?.reconcilesToGiftAmount).toBe(true);
  });

  it("prefers replacement designation lines from applied allocation adjustments", () => {
    const { effectiveByDonationId } = assembleSharedContributionEffectiveState({
      donations: [donation],
      corrections: [],
      correctionRequests: [],
      adjustments: [
        {
          ...appliedAmountAdjustment,
          effective_values: {
            amountCents: 30_000,
            designationLines: [
              {
                id: "line-1",
                amountCents: 30_000,
                fundId: "fund-2",
                missionaryId: "missionary-1",
                memo: "Reassigned by correction",
              },
            ],
          },
        },
      ],
    });

    const sets = buildSharedContributionDesignationSets({
      donations: [donation],
      stagedGifts: [{ id: "staged-1", donation_id: "donation-1" }],
      allocationsByStagedGiftId: new Map([
        [
          "staged-1",
          [
            {
              id: "alloc-1",
              amount: 25_000,
              fund_id: "fund-1",
              missionary_id: null,
              memo: null,
            },
          ],
        ],
      ]),
      effectiveByDonationId,
      funds,
      missionaries,
    });

    const set = sets.get("donation-1");
    expect(set?.lines).toHaveLength(1);
    expect(set?.lines[0]?.id).toBe("line-1");
    expect(set?.lines[0]?.memo).toBe("Reassigned by correction");
    expect(set?.reconcilesToGiftAmount).toBe(true);
  });

  it("moves a legacy gift's only staged allocation to an applied fund or worker correction, and keeps a split as staged", () => {
    const legacy = { ...donation, fund_id: "fund-1", missionary_id: null };
    const workerGift = { ...legacy, id: "donation-2" };
    const splitGift = { ...legacy, id: "donation-3" };

    const { effectiveByDonationId } = assembleSharedContributionEffectiveState({
      donations: [legacy, workerGift, splitGift],
      corrections: [],
      correctionRequests: [],
      adjustments: [
        {
          ...appliedAmountAdjustment,
          effective_values: { fundId: "fund-2" },
        },
        {
          ...appliedAmountAdjustment,
          id: "adjustment-2",
          donation_id: "donation-2",
          effective_values: { missionaryId: "missionary-1" },
        },
        {
          ...appliedAmountAdjustment,
          id: "adjustment-3",
          donation_id: "donation-3",
          effective_values: { fundId: "fund-2" },
        },
      ],
    });

    const only = (id: string): DesignationAllocationInput => ({
      id,
      amount: 25_000,
      fund_id: "fund-1",
      missionary_id: null,
      memo: null,
    });

    const sets = buildSharedContributionDesignationSets({
      donations: [legacy, workerGift, splitGift],
      stagedGifts: [
        { id: "staged-1", donation_id: "donation-1" },
        { id: "staged-2", donation_id: "donation-2" },
        { id: "staged-3", donation_id: "donation-3" },
      ],
      allocationsByStagedGiftId: new Map([
        ["staged-1", [only("alloc-1")]],
        ["staged-2", [only("alloc-2")]],
        [
          "staged-3",
          [
            { ...only("alloc-3"), amount: 10_000 },
            { ...only("alloc-4"), amount: 15_000 },
          ],
        ],
      ]),
      effectiveByDonationId,
      funds,
      missionaries,
    });

    expect(
      sets
        .get("donation-1")
        ?.lines.map((line) => [
          line.id,
          line.fundId,
          line.missionaryId,
          line.amountCents,
        ]),
    ).toEqual([["alloc-1", "fund-2", "missionary-1", 25_000]]);
    expect(
      sets
        .get("donation-2")
        ?.lines.map((line) => [line.id, line.fundId, line.missionaryId]),
    ).toEqual([["alloc-2", "fund-1", "missionary-1"]]);
    expect(
      sets.get("donation-3")?.lines.map((line) => [line.id, line.fundId]),
    ).toEqual([
      ["alloc-3", "fund-1"],
      ["alloc-4", "fund-1"],
    ]);
  });

  it("keeps the Contributions Hub service-client queries and worker names, read through the worker's account link (AL-2678 WP5), tenant-scoped", async () => {
    type ChainCall = [method: string, args: unknown[]];

    const chainsByTable = new Map<string, ChainCall[][]>();

    const resultsByTable = new Map<string, unknown[]>([
      ["missionaries", [{ id: "missionary-9", party_id: "party-9" }]],
      ["account_links", [{ party_id: "party-9", user_id: "login-9" }]],
      [
        "profiles",
        [
          {
            id: "login-9",
            display_name: "Hub worker",
            full_name: null,
            first_name: null,
            last_name: null,
            email: null,
          },
        ],
      ],
      [
        "funds",
        [
          {
            id: "fund-1",
            name: "Martinez Family Support",
            missionary_id: "missionary-9",
            goal_amount: null,
            start_date: null,
            end_date: null,
          },
        ],
      ],
    ]);

    const supabaseStub = createFakeSupabaseClient(async (input) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      const table = z.string().parse(pathname.split("/").at(-1));
      const calls: ChainCall[] = [];

      for (const [key, value] of searchParams) {
        if (key === "select") {
          calls.push(["select", [value]]);
        }

        if (value.startsWith("eq.")) {
          calls.push(["eq", [key, value.slice(3)]]);
        }

        if (value.startsWith("in.(")) {
          calls.push(["in", [key, value.slice(4, -1).split(",")]]);
        }
      }

      const existing = chainsByTable.get(table) ?? [];
      existing.push(calls);
      chainsByTable.set(table, existing);

      return Response.json(resultsByTable.get(table) ?? []);
    });

    const hub = await loadSharedContributionRowInputs(supabaseStub, {
      tenantId: "tenant-1",
      donations: [donation],
      stagedGifts: [{ id: "staged-1", donation_id: "donation-1" }],
    });

    expect(hub.missionaryLabelsById.get("missionary-9")).toBe("Hub worker");

    const expectTenantScoped = (table: string) => {
      const chains = chainsByTable.get(table);
      expect(chains, `expected a query against ${table}`).toBeDefined();

      for (const calls of chains ?? []) {
        expect(
          calls.some(
            ([method, args]) =>
              method === "eq" &&
              args[0] === "tenant_id" &&
              args[1] === "tenant-1",
          ),
          `expected the ${table} query to filter on tenant_id`,
        ).toBe(true);
      }
    };

    expectTenantScoped("contribution_corrections");
    expectTenantScoped("contribution_correction_requests");

    const correctionRequestChains =
      chainsByTable.get("contribution_correction_requests") ?? [];

    for (const calls of correctionRequestChains) {
      expect(
        calls.some(
          ([method, args]) =>
            method === "eq" && args[0] === "status" && args[1] === "pending",
        ),
        "expected correction requests to filter pending status only",
      ).toBe(true);
    }

    expectTenantScoped("contribution_adjustments");
    expectTenantScoped("staged_gift_allocations");
    expectTenantScoped("funds");
    expectTenantScoped("missionaries");
    expectTenantScoped("account_links");
    expect(
      (chainsByTable.get("missionaries") ?? []).flatMap((calls) =>
        calls
          .filter(([method]) => method === "select")
          .map(([, args]) => args[0]),
      ),
    ).toEqual(["id,party_id"]);

    // Missionaries owned by looked-up funds are labeled too: designation
    // lines fall back to fund.missionary_id, so the missionary query must
    // include ids discovered through the funds fetch.
    const missionaryChains = chainsByTable.get("missionaries") ?? [];

    const missionaryInIds = missionaryChains.flatMap((calls) =>
      calls
        .filter(([method]) => method === "in")
        .flatMap(([, args]) => z.array(z.string()).parse(args[1])),
    );

    expect(missionaryInIds).toContain("missionary-9");
  });

  it("labels reserved fee-cover funds as Fee cover and behaves cleanly when no fee-cover fund exists", async () => {
    const createLoaderStub = (
      fundRows: JsonObject[],
      allocationRows: JsonObject[],
    ) => {
      const selectedByTable = new Map<string, string[]>();

      const rows = new Map([
        ["funds", fundRows],
        ["staged_gift_allocations", allocationRows],
      ]);

      const client = createFakeSupabaseClient(async (input) => {
        const { pathname, searchParams } = postgrestRequestUrl(input);
        const table = z.string().parse(pathname.split("/").at(-1));
        const cols = z.string().parse(searchParams.get("select"));
        selectedByTable.set(table, [
          ...(selectedByTable.get(table) ?? []),
          cols,
        ]);

        return Response.json(rows.get(table) ?? []);
      });

      return { selectedByTable, client };
    };

    const withFeeCover = createLoaderStub(
      [
        {
          id: "fund-1",
          name: "Clean Water Initiative",
          missionary_id: null,
          goal_amount: 100_000,
          start_date: null,
          end_date: null,
          system_purpose: null,
        },
        {
          id: "fund-fee-cover",
          name: null,
          missionary_id: null,
          goal_amount: null,
          start_date: null,
          end_date: null,
          system_purpose: "fee_cover",
        },
      ],
      [
        {
          id: "alloc-1",
          staged_gift_id: "staged-1",
          amount: 24_000,
          fund_id: "fund-1",
          missionary_id: null,
          memo: null,
        },
        {
          id: "alloc-2",
          staged_gift_id: "staged-1",
          amount: 1000,
          fund_id: "fund-fee-cover",
          missionary_id: null,
          memo: null,
        },
      ],
    );

    const loaded = await loadSharedContributionRowInputs(withFeeCover.client, {
      tenantId: "tenant-1",
      donations: [donation],
      stagedGifts: [{ id: "staged-1", donation_id: "donation-1" }],
    });

    expect(withFeeCover.selectedByTable.get("funds")?.[0]).toContain(
      "system_purpose",
    );
    expect(loaded.fundNamesById.get("fund-fee-cover")).toBe("Fee cover");
    expect(
      loaded.designationSetByDonationId.get("donation-1")?.lines[1]?.fundName,
    ).toBe("Fee cover");

    const withoutFeeCover = createLoaderStub(
      [
        {
          id: "fund-1",
          name: "Clean Water Initiative",
          missionary_id: null,
          goal_amount: 100_000,
          start_date: null,
          end_date: null,
          system_purpose: null,
        },
      ],
      [],
    );

    const unseededLoaded = await loadSharedContributionRowInputs(
      withoutFeeCover.client,
      {
        tenantId: "tenant-1",
        donations: [donation],
        stagedGifts: [],
      },
    );

    expect(unseededLoaded.fundNamesById.get("fund-1")).toBe(
      "Clean Water Initiative",
    );
    expect(
      unseededLoaded.designationSetByDonationId.get("donation-1")?.lines[0]
        ?.fundName,
    ).toBe("Clean Water Initiative");
  });
});

describe("a held gift's fee-cover line read on the staff session, which cannot read system_purpose funds", () => {
  const sessionWithoutSystemFunds = (allocationRows: JsonObject[]) => {
    const selectedByTable = new Map<string, string[]>();

    const tables = {
      contribution_corrections: [
        { tenant_id: "tenant-2", donation_id: "donation-1", status: "applied" },
      ],
      contribution_correction_requests: [
        { tenant_id: "tenant-2", donation_id: "donation-1", status: "pending" },
      ],
      contribution_adjustments: [
        {
          tenant_id: "tenant-2",
          id: "adjustment-foreign",
          donation_id: "donation-1",
          status: "applied",
          effective_values: { amountCents: 99_000 },
          created_at: "2026-04-10T09:00:00.000Z",
        },
      ],
      staged_gift_allocations: [
        ...allocationRows.map((row, index) => ({
          ...row,
          tenant_id: "tenant-1",
          created_at: `2026-04-08T10:00:0${index}.000Z`,
        })),
        {
          id: "alloc-foreign",
          tenant_id: "tenant-2",
          staged_gift_id: "staged-1",
          amount: 5000,
          fund_id: "fund-foreign",
          missionary_id: null,
          memo: null,
          is_fee_cover: false,
          created_at: "2026-04-08T09:00:00.000Z",
        },
        {
          id: "alloc-unrelated",
          tenant_id: "tenant-1",
          staged_gift_id: "staged-unrelated",
          amount: 7000,
          fund_id: "fund-1",
          missionary_id: null,
          memo: null,
          is_fee_cover: false,
          created_at: "2026-04-08T09:30:00.000Z",
        },
      ],
      posted_gifts: [],
      funds: [
        {
          tenant_id: "tenant-1",
          id: "fund-1",
          name: "Clean Water Initiative",
          missionary_id: null,
          goal_amount: 100_000,
          start_date: null,
          end_date: null,
          system_purpose: null,
          fund_kind: "project",
        },
        {
          tenant_id: "tenant-2",
          id: "fund-fee-cover",
          name: "Another organization's fund",
          missionary_id: null,
          goal_amount: null,
          start_date: null,
          end_date: null,
          system_purpose: null,
          fund_kind: "project",
        },
      ],
    };

    const client = createFakeSupabaseClient(
      strictReadFetch(tables, (table, cols) => {
        selectedByTable.set(table, [
          ...(selectedByTable.get(table) ?? []),
          cols,
        ]);
      }),
    );

    return { selectedByTable, client };
  };

  const allocation = (isFeeCover: boolean | null) => [
    {
      id: "alloc-gift",
      staged_gift_id: "staged-1",
      amount: 24_000,
      fund_id: "fund-1",
      missionary_id: null,
      memo: null,
      is_fee_cover: isFeeCover === null ? null : false,
    },
    {
      id: "alloc-fee",
      staged_gift_id: "staged-1",
      amount: 1000,
      fund_id: "fund-fee-cover",
      missionary_id: null,
      memo: null,
      is_fee_cover: isFeeCover,
    },
  ];

  const load = async (isFeeCover: boolean | null) => {
    const session = sessionWithoutSystemFunds(allocation(isFeeCover));

    const loaded = await loadSharedContributionRowInputs(session.client, {
      tenantId: "tenant-1",
      donations: [{ ...donation, fund_id: null, missionary_id: null }],
      stagedGifts: [{ id: "staged-1", donation_id: "donation-1" }],
    });

    const set = loaded.designationSetByDonationId.get("donation-1");

    assert.isDefined(set);

    return {
      session,
      loaded,
      set,
    };
  };

  it("selects is_fee_cover with the designation lines", async () => {
    const { session } = await load(true);

    expect(
      session.selectedByTable.get("staged_gift_allocations")?.[0]?.split(","),
    ).toContain("is_fee_cover");
  });

  it("reads only this organization's lines of this staged gift, so another organization's line on the same staged gift id, an unrelated staged gift's line and another organization's fund of the same id never reach the designation set", async () => {
    const { set, loaded } = await load(true);

    expect(set.lines.map((line) => line.id)).toEqual([
      "alloc-gift",
      "alloc-fee",
    ]);
    expect([...loaded.allocationsByStagedGiftId.keys()]).toEqual(["staged-1"]);
    expect(
      loaded.allocationsByStagedGiftId.get("staged-1")?.map((line) => line.id),
    ).toEqual(["alloc-gift", "alloc-fee"]);
    expect(loaded.fundNamesById.has("fund-fee-cover")).toBe(false);
    expect(JSON.stringify(set)).not.toContain("Another organization's fund");
    expect(set.reconcilesToGiftAmount).toBe(true);
  });

  it("reads a fee-cover line whose fund row is missing as Fee cover, keeps its fund id and its allocation's own fields, and raises no designation issue", async () => {
    const { set, loaded } = await load(true);

    expect(set.lines[1]).toEqual({
      id: "alloc-fee",
      amountCents: 1000,
      currencyCode: "USD",
      fundId: "fund-fee-cover",
      fundName: "Fee cover",
      fundType: "general",
      missionaryId: null,
      missionaryName: null,
      memo: null,
      restriction: null,
      correctionState: "none",
    });
    expect(set.issues).toEqual([]);
    expect(set.reconcilesToGiftAmount).toBe(true);
    expect(
      loaded.allocationsByStagedGiftId.get("staged-1")?.[1]?.is_fee_cover,
    ).toBe(true);
  });

  it("keeps the unknown-fund issue for a line that is not fee cover, and for a legacy line whose is_fee_cover is null", async () => {
    for (const flag of [false, null]) {
      const { set } = await load(flag);

      expect(set.lines[1]?.fundName).toBe("Unnamed fund");
      expect(set.issues).toEqual([
        "Designation line alloc-fee references a fund that could not be found.",
      ]);
    }
  });
});

describe("a posted gift's fee-cover line read on the staff session, which cannot read system_purpose funds", () => {
  it("reads the posted fee-cover line as Fee cover with its own fund id and raises no designation issue, by the same shared rule as a held gift's line", () => {
    const postedLine = (
      lineNumber: number,
      fundId: string,
      fundName: string,
      amount: number,
      isFeeCover: boolean,
    ) => ({
      donation_id: "donation-1",
      line_number: lineNumber,
      fund_id: fundId,
      fund_name: fundName,
      missionary_id: null,
      worker_public_name: null,
      is_fee_cover: isFeeCover,
      amount,
    });

    const postedRowsByDonationId = new Map([
      [
        "donation-1",
        {
          donationId: "donation-1",
          correctionState: "none" as const,
          lineCount: 2,
          lines: [
            postedLine(1, "fund-1", "Clean Water Initiative", 24_000, false),
            postedLine(2, "fund-fee-cover", "Fee cover", 1000, true),
          ],
        },
      ],
    ]);

    const donations = [
      {
        ...donation,
        fund_id: null,
        missionary_id: null,
        intake_format: "line_based",
      },
    ];

    const { effectiveByDonationId } = assembleSharedContributionEffectiveState({
      donations,
      corrections: [],
      correctionRequests: [],
      adjustments: [],
      postedRowsByDonationId,
    });

    const set = buildSharedContributionDesignationSets({
      donations,
      stagedGifts: [],
      allocationsByStagedGiftId: new Map(),
      effectiveByDonationId,
      funds,
      missionaries: new Map(),
      postedRowsByDonationId,
    }).get("donation-1");

    assert.isDefined(set);

    expect(set.lines[1]).toMatchObject({
      fundId: "fund-fee-cover",
      fundName: "Fee cover",
      fundType: "general",
      amountCents: 1000,
    });
    expect(set.issues).toEqual([]);
    expect(set.reconcilesToGiftAmount).toBe(true);
  });
});

describe("CRM and Hub display parity through the shared assembly path (#256)", () => {
  it("derives identical shared fields for a corrected split gift on both surfaces", () => {
    const stagedGift = {
      id: "staged-1",
      donation_id: "donation-1",
      fund_id: null,
      missionary_id: null,
      status: "posted",
      receipt_status: "sent",
      crm_post_status: "posted",
    };

    const allocationsByStagedGiftId = new Map<
      string,
      DesignationAllocationInput[]
    >([
      [
        "staged-1",
        [
          {
            id: "alloc-1",
            amount: 10_000,
            fund_id: "fund-1",
            missionary_id: null,
            memo: null,
          },
          {
            id: "alloc-2",
            amount: 20_000,
            fund_id: "fund-2",
            missionary_id: "missionary-1",
            memo: null,
          },
        ],
      ],
    ]);

    // One shared assembly, exactly like loadSharedContributionRowInputs.
    const { correctionsByDonationId, effectiveByDonationId } =
      assembleSharedContributionEffectiveState({
        donations: [donation],
        corrections: [{ donation_id: "donation-1", status: "applied" }],
        correctionRequests: [{ donation_id: "donation-1", status: "pending" }],
        adjustments: [appliedAmountAdjustment],
      });

    const designationSetByDonationId = buildSharedContributionDesignationSets({
      donations: [donation],
      stagedGifts: [stagedGift],
      allocationsByStagedGiftId,
      effectiveByDonationId,
      funds,
      missionaries,
    });

    const fundNamesById = new Map(
      [...funds.values()].map((fund) => [fund.id, fund.name]),
    );

    // Contributions Hub assembly (mirrors listAdminContributions).
    const hubDonation = applyEffectiveContributionToDonation(
      {
        ...donation,
        donation_type: "one_time",
        payment_method: "card",
        is_recurring: false,
        recurring_interval: null,
        notes: null,
        stripe_payment_intent_id: "pi_1",
        campaign_id: null,
        pledge_id: null,
        processed_at: null,
        completed_at: null,
        failed_at: null,
        error_code: null,
        error_message: null,
        stripe_charge_id: null,
        source: "online",
      },
      effectiveByDonationId,
    );

    const hubRow = buildContributionGridRow({
      giver: shownGiver(),
      donation: hubDonation,
      donor: {
        ...donor,
        phone: null,
        type: null,
        location: null,
        organization: null,
        notes: null,
      },
      profile: null,
      fund: hubDonation.fund_id
        ? {
            id: hubDonation.fund_id,
            name: fundNamesById.get(hubDonation.fund_id) ?? null,
          }
        : null,
      missionary: hubDonation.missionary_id
        ? {
            id: hubDonation.missionary_id,
            display_name: missionaries.get(hubDonation.missionary_id) ?? null,
          }
        : null,
      stagedGift: {
        id: stagedGift.id,
        status: stagedGift.status,
        review_reason: null,
        receipt_status: stagedGift.receipt_status,
        crm_post_status: stagedGift.crm_post_status,
      },
      corrections: correctionsByDonationId.get("donation-1"),
      designationSet: designationSetByDonationId.get("donation-1"),
    });

    // CRM gift history assembly (mirrors getAdminCrmDonorDetail).
    const effectiveEntry = effectiveByDonationId.get("donation-1");

    assert.isDefined(effectiveEntry);

    const effective = effectiveEntry.effective;

    const crmRow = buildCrmGiftHistoryRow({
      designationSet: designationSetByDonationId.get("donation-1"),
      donation: {
        id: donation.id,
        donor_id: donation.donor_id,
        missionary_id: effective.missionaryId,
        fund_id: effective.fundId,
        amount: effective.amountCents,
        currency: donation.currency,
        status: effective.paymentStatus,
        gift_date: donation.gift_date,
        refund_amount: donation.refund_amount,
        refunded_at: donation.refunded_at,
        created_at: donation.created_at,
        updated_at: donation.updated_at,
        is_recurring: false,
        recurring_interval: null,
        pledge_id: null,
      },
      donor,
      fund: effective.fundId
        ? {
            id: effective.fundId,
            name: fundNamesById.get(effective.fundId) ?? null,
          }
        : null,
      missionary: effective.missionaryId
        ? {
            id: effective.missionaryId,
            display_name: missionaries.get(effective.missionaryId) ?? null,
          }
        : null,
      stagedGift: {
        id: stagedGift.id,
        status: stagedGift.status,
        receipt_status: stagedGift.receipt_status,
        crm_post_status: stagedGift.crm_post_status,
        twenty_record_id: null,
      },
      corrections: correctionsByDonationId.get("donation-1"),
      provider: { stripePaymentIntentId: "pi_1", stripeChargeId: null },
    });

    // The acceptance criterion: same gift, same shared field values.
    expect(crmRow.shared).toEqual(hubRow.shared);

    // The corrected effective truth shows on both surfaces.
    expect(hubRow.shared.amountCents).toBe(30_000);
    expect(hubRow.shared.correctionState).toBe("pending");
    expect(hubRow.shared.paymentStatus).toBe("completed");
    expect(hubRow.shared.designationSummary).toEqual({
      fundId: null,
      fundName: "2 designations",
      missionaryId: null,
      missionaryName: null,
      lineCount: 2,
    });
  });
});

describe("a gift's purpose read through the shared row inputs (FR-69)", () => {
  const purposeFund = (id: string, tenantId: string, name: string) => ({
    tenant_id: tenantId,
    id,
    name,
    missionary_id: null,
    goal_amount: null,
    start_date: null,
    end_date: null,
    system_purpose: null,
    fund_kind: "organization",
    restriction_class: "purpose_restricted",
  });

  const allocationRow = (
    id: string,
    target: { fund_id?: string; missionary_id?: string },
    amount: number,
    tenantId = "tenant-1",
  ) => ({
    id,
    tenant_id: tenantId,
    staged_gift_id: "staged-1",
    amount,
    fund_id: target.fund_id ?? null,
    missionary_id: target.missionary_id ?? null,
    memo: null,
    is_fee_cover: false,
    created_at: "2026-04-08T09:00:00.000Z",
  });

  const load = async (posted: boolean) => {
    const selected: string[] = [];

    const client = createFakeSupabaseClient(
      strictReadFetch(
        {
          contribution_corrections: [],
          contribution_correction_requests: [],
          contribution_adjustments: [],
          staged_gift_allocations: [
            allocationRow("alloc-fund", { fund_id: "fund-building" }, 15_000),
            allocationRow(
              "alloc-worker",
              { missionary_id: "missionary-1" },
              10_000,
            ),
            allocationRow(
              "alloc-foreign",
              { fund_id: "fund-building" },
              9000,
              "tenant-2",
            ),
          ],
          posted_gifts: posted
            ? [{ tenant_id: "tenant-1", donation_id: "donation-1", id: "pg-1" }]
            : [],
          funds: [
            purposeFund("fund-building", "tenant-1", "Building Fund"),
            purposeFund("fund-foreign", "tenant-2", "Another organization's"),
          ],
        },
        (table, columns) => {
          if (table === "funds") {
            selected.push(columns);
          }
        },
      ),
    );

    const postedLine = {
      memo: null,
      is_fee_cover: false,
      worker_public_name: null,
      missionary_id: null,
      fund_id: null,
      fund_name: null,
    };

    const loaded = await loadSharedContributionRowInputs(client, {
      tenantId: "tenant-1",
      donations: [
        {
          ...donation,
          fund_id: null,
          missionary_id: null,
          intake_format: "line_based",
        },
      ],
      stagedGifts: [
        {
          id: "staged-1",
          donation_id: "donation-1",
          status: posted ? "posted" : "ready_to_post",
        },
      ],
      readMissionaryLabels: async () =>
        new Map([["missionary-1", "Kofi Mensah"]]),
      postedClient: {
        rpc: async () => ({
          data: [
            {
              donation_id: "donation-1",
              correction_state: "none",
              line_count: 2,
              lines: [
                {
                  ...postedLine,
                  line_number: 1,
                  fund_id: "fund-building",
                  fund_name: "Building Fund",
                  amount: 15_000,
                },
                {
                  ...postedLine,
                  line_number: 2,
                  missionary_id: "missionary-1",
                  worker_public_name: "Kofi Mensah",
                  amount: 10_000,
                },
              ],
            },
          ],
          error: null,
        }),
      },
    });

    const set = loaded.designationSetByDonationId.get("donation-1");

    assert.isDefined(set);

    return { set, selected };
  };

  it.each([
    ["before it is posted", false],
    ["after it is posted", true],
  ])(
    "says the worker line has no fund and records no issue %s",
    async (_when, posted) => {
      const { set } = await load(posted);

      expect(
        set.lines.map((line) => [line.fundName, line.missionaryName]),
      ).toEqual([
        ["Building Fund", null],
        ["No fund", "Kofi Mensah"],
      ]);
      expect(set.issues).toEqual([]);
    },
  );

  it.each([
    ["before it is posted", false],
    ["after it is posted", true],
  ])(
    "reads the fund's restriction class for its own line only %s",
    async (_when, posted) => {
      const { set, selected } = await load(posted);

      expect(set.lines.map((line) => line.restrictionClass)).toEqual([
        "purpose_restricted",
        undefined,
      ]);
      expect(selected).toHaveLength(1);
      expect(selected[0]?.split(",").map((column) => column.trim())).toContain(
        "restriction_class",
      );
    },
  );
});
