import { describe, expect, it } from "vitest";

import {
  buildContributionDesignationSet,
  deriveFundType,
  summarizeContributionDesignationSet,
} from "../../../../../packages/api/src/admin/contribution-shared/designation-set";
import { resolveSharedDesignationLabel } from "../../../../../packages/api/src/admin/contribution-shared/fund-display";
import { contributionDesignationSetSchema } from "../../../../../packages/api/src/admin/contribution-shared/row-schema";
import type { DesignationFundInput } from "../../../../../packages/api/src/admin/contribution-shared/designation-set";

const donation = {
  id: "donation-1",
  amount: 30_000,
  currency: "usd",
  fund_id: "fund-1",
  missionary_id: "missionary-1",
};

const funds = new Map([
  [
    "fund-1",
    {
      id: "fund-1",
      name: "Clean Water Initiative",
      missionary_id: null,
      goal_amount: 50_000,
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
      goal_amount: 0,
      start_date: null,
      end_date: null,
    },
  ],
  [
    "fund-3",
    {
      id: "fund-3",
      name: "Spring Campaign",
      missionary_id: null,
      goal_amount: 100_000,
      start_date: "2026-03-01",
      end_date: "2026-05-31",
    },
  ],
]);

const missionaries = new Map([["missionary-1", "John Martinez"]]);

describe("admin/contribution-shared/designation-set", () => {
  it("builds equal designation lines for a split gift that reconcile to the gift amount", () => {
    const set = buildContributionDesignationSet({
      donation,
      effectiveAmountCents: 30_000,
      allocations: [
        {
          id: "alloc-1",
          amount: 10_000,
          fund_id: "fund-1",
          missionary_id: null,
          memo: "water project",
        },
        {
          id: "alloc-2",
          amount: 15_000,
          fund_id: "fund-2",
          missionary_id: "missionary-1",
          memo: null,
        },
        {
          id: "alloc-3",
          amount: 5000,
          fund_id: "fund-3",
          missionary_id: null,
          memo: null,
        },
      ],
      funds,
      missionaries,
    });

    expect(set.lines).toHaveLength(3);
    expect(set.totalAmountCents).toBe(30_000);
    expect(set.reconcilesToGiftAmount).toBe(true);
    expect(set.issues).toEqual([]);

    const [project, missionary, campaign] = set.lines;
    expect(project).toMatchObject({
      id: "alloc-1",
      amountCents: 10_000,
      currencyCode: "USD",
      fundId: "fund-1",
      fundName: "Clean Water Initiative",
      fundType: "project",
      memo: "water project",
      restriction: null,
    });
    expect(missionary).toMatchObject({
      fundId: "fund-2",
      fundName: "Martinez Family Support",
      fundType: "missionary",
      missionaryId: "missionary-1",
      missionaryName: "John Martinez",
    });
    expect(campaign).toMatchObject({
      fundId: "fund-3",
      fundType: "campaign",
    });

    // No line is primary — the set carries no ordering flags or primary markers.
    for (const line of set.lines) {
      expect(line).not.toHaveProperty("isPrimary");
      expect(line).not.toHaveProperty("primary");
    }
  });

  it("falls back to one line with no fund when no allocations exist", () => {
    const set = buildContributionDesignationSet({
      donation: { ...donation, fund_id: null, missionary_id: null },
      effectiveAmountCents: 30_000,
      allocations: [],
      funds,
      missionaries,
    });

    expect(set.lines).toHaveLength(1);
    expect(set.lines[0]).toMatchObject({
      amountCents: 30_000,
      fundId: null,
      fundName: "No fund",
      fundType: "general",
    });
    expect(set.reconcilesToGiftAmount).toBe(true);
  });

  it("says a line with neither fund nor worker has no fund, and flags the issue", () => {
    const set = buildContributionDesignationSet({
      donation,
      effectiveAmountCents: 30_000,
      allocations: [
        {
          id: "alloc-1",
          amount: 30_000,
          fund_id: null,
          missionary_id: null,
          memo: "where most needed",
        },
      ],
      funds,
      missionaries,
    });

    expect(set.lines[0]).toMatchObject({
      fundId: null,
      fundName: "No fund",
      fundType: "general",
      memo: "where most needed",
    });
    expect(set.issues).toEqual([
      "Designation line alloc-1 has no fund and no worker.",
    ]);
  });

  it("says a line to a worker has no fund and records no issue, because a gift to a worker never has one", () => {
    const allocated = buildContributionDesignationSet({
      donation: { ...donation, fund_id: null, missionary_id: null },
      effectiveAmountCents: 30_000,
      allocations: [
        {
          id: "alloc-worker",
          amount: 30_000,
          fund_id: null,
          missionary_id: "missionary-1",
          memo: null,
        },
      ],
      funds,
      missionaries,
    });

    const headerOnly = buildContributionDesignationSet({
      donation: { ...donation, fund_id: null },
      effectiveAmountCents: 30_000,
      allocations: [],
      funds,
      missionaries,
    });

    for (const set of [allocated, headerOnly]) {
      expect(set.lines).toHaveLength(1);
      expect(set.lines[0]).toMatchObject({
        fundId: null,
        fundName: "No fund",
        missionaryId: "missionary-1",
        missionaryName: "John Martinez",
      });
      expect(set.issues).toEqual([]);
      expect(
        resolveSharedDesignationLabel(summarizeContributionDesignationSet(set)),
      ).toBe("John Martinez");
    }
  });

  it("never gives a line without a fund the name of a real fund called General Fund", () => {
    const set = buildContributionDesignationSet({
      donation: { ...donation, fund_id: null, missionary_id: null },
      effectiveAmountCents: 30_000,
      allocations: [
        {
          id: "alloc-general",
          amount: 10_000,
          fund_id: "fund-general",
          missionary_id: null,
          memo: null,
        },
        {
          id: "alloc-worker",
          amount: 15_000,
          fund_id: null,
          missionary_id: "missionary-1",
          memo: null,
        },
        {
          id: "alloc-lost",
          amount: 5000,
          fund_id: "fund-lost",
          missionary_id: null,
          memo: null,
        },
      ],
      funds: new Map<string, DesignationFundInput>([
        ...funds,
        [
          "fund-general",
          {
            id: "fund-general",
            name: "General Fund",
            missionary_id: null,
            goal_amount: null,
            start_date: null,
            end_date: null,
          },
        ],
      ]),
      missionaries,
    });

    expect(set.lines.map((line) => line.fundName)).toEqual([
      "General Fund",
      "No fund",
      "Unnamed fund",
    ]);
    expect(set.issues).toEqual([
      "Designation line alloc-lost references a fund that could not be found.",
    ]);
  });

  it.each([
    ["organization", "purpose_restricted", "purpose_restricted"],
    ["organization", "unrestricted", "unrestricted"],
    ["missionary", "unrestricted", undefined],
    ["project", "unrestricted", undefined],
    ["campaign", "unrestricted", undefined],
    ["other", "unrestricted", undefined],
    ["system", "unrestricted", undefined],
    ["organization", "a_later_class", undefined],
    ["organization", null, undefined],
  ])(
    "carries the restriction class of an organization fund only: %s fund stored as %s",
    (fundKind, stored, expected) => {
      const set = buildContributionDesignationSet({
        donation: { ...donation, fund_id: "fund-kind", missionary_id: null },
        effectiveAmountCents: 30_000,
        allocations: [],
        funds: new Map([
          [
            "fund-kind",
            {
              id: "fund-kind",
              name: "Building Fund",
              missionary_id: null,
              goal_amount: null,
              start_date: null,
              end_date: null,
              fund_kind: fundKind,
              restriction_class: stored,
            },
          ],
        ]),
        missionaries,
      });

      expect(set.lines[0]?.restrictionClass).toBe(expected);
      expect("restrictionClass" in (set.lines[0] ?? {})).toBe(
        expected !== undefined,
      );
      expect(contributionDesignationSetSchema.parse(set)).toEqual(set);
    },
  );

  it("flags a reconciliation issue when lines do not sum to the effective amount", () => {
    const set = buildContributionDesignationSet({
      donation,
      effectiveAmountCents: 30_000,
      allocations: [
        {
          id: "alloc-1",
          amount: 12_000,
          fund_id: "fund-1",
          missionary_id: null,
          memo: null,
        },
      ],
      funds,
      missionaries,
    });

    expect(set.reconcilesToGiftAmount).toBe(false);
    expect(set.issues.some((issue) => /reconcile/i.test(issue))).toBe(true);
  });

  it("does not reconcile a designation set one cent over the effective gift amount", () => {
    const set = buildContributionDesignationSet({
      donation,
      effectiveAmountCents: 30_000,
      allocations: [
        {
          id: "alloc-1",
          amount: 30_000,
          fund_id: "fund-1",
          missionary_id: null,
          memo: null,
        },
        {
          id: "alloc-2",
          amount: 1,
          fund_id: "fund-1",
          missionary_id: null,
          memo: null,
        },
      ],
      funds,
      missionaries,
    });

    expect(
      set,
      "an over-allocated gift keeps the exact line total and fails reconciliation",
    ).toMatchObject({
      totalAmountCents: 30_001,
      reconcilesToGiftAmount: false,
    });
  });

  it("summarizes single-line and split sets with one shared derivation", () => {
    const single = buildContributionDesignationSet({
      donation,
      effectiveAmountCents: 30_000,
      allocations: [],
      funds,
      missionaries,
    });

    expect(summarizeContributionDesignationSet(single)).toEqual({
      fundId: "fund-1",
      fundName: "Clean Water Initiative",
      missionaryId: "missionary-1",
      missionaryName: "John Martinez",
      lineCount: 1,
    });

    const split = buildContributionDesignationSet({
      donation,
      effectiveAmountCents: 30_000,
      allocations: [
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
      funds,
      missionaries,
    });

    expect(summarizeContributionDesignationSet(split)).toEqual({
      fundId: null,
      fundName: "2 designations",
      missionaryId: null,
      missionaryName: null,
      lineCount: 2,
    });
  });

  it("derives missionary identity from a missionary fund when the allocation omits it", () => {
    const set = buildContributionDesignationSet({
      donation,
      effectiveAmountCents: 30_000,
      allocations: [
        {
          id: "alloc-1",
          amount: 30_000,
          fund_id: "fund-2",
          missionary_id: null,
          memo: null,
        },
      ],
      funds,
      missionaries,
    });

    expect(set.lines[0]).toMatchObject({
      fundId: "fund-2",
      fundType: "missionary",
      missionaryId: "missionary-1",
      missionaryName: "John Martinez",
    });
  });

  it("labels reserved fee-cover fund lines as Processing Fee Fund even when fund name is blank", () => {
    const fundsWithFeeCover = new Map<string, DesignationFundInput>([
      ...funds,
      [
        "fund-fee-cover",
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
    ]);

    const set = buildContributionDesignationSet({
      donation,
      effectiveAmountCents: 31_000,
      allocations: [
        {
          id: "alloc-gift",
          amount: 30_000,
          fund_id: "fund-1",
          missionary_id: null,
          memo: null,
        },
        {
          id: "alloc-fee",
          amount: 1000,
          fund_id: "fund-fee-cover",
          missionary_id: null,
          memo: null,
        },
      ],
      funds: fundsWithFeeCover,
      missionaries,
    });

    expect(set.lines).toHaveLength(2);
    expect(set.lines[0]).toMatchObject({
      fundId: "fund-1",
      fundName: "Clean Water Initiative",
    });
    expect(set.lines[1]).toMatchObject({
      fundId: "fund-fee-cover",
      fundName: "Processing Fee Fund",
      fundType: "general",
    });
    expect(set.reconcilesToGiftAmount).toBe(true);
    expect(set.issues).toEqual([]);
  });

  describe("a fee-cover line whose fund row the staff session cannot read (funds policy hides system_purpose funds)", () => {
    const feeCoverFund: DesignationFundInput = {
      id: "fund-fee-cover",
      name: "Processing Fee Fund",
      missionary_id: null,
      goal_amount: null,
      start_date: null,
      end_date: null,
      system_purpose: "fee_cover",
      fund_kind: "system",
    };

    const heldLines = (isFeeCover: boolean | null) => [
      {
        id: "alloc-gift",
        amount: 30_000,
        fund_id: "fund-1",
        missionary_id: null,
        memo: null,
        is_fee_cover: false,
      },
      {
        id: "alloc-fee",
        amount: 1000,
        fund_id: "fund-fee-cover",
        missionary_id: null,
        memo: null,
        is_fee_cover: isFeeCover,
      },
    ];

    const build = (
      isFeeCover: boolean | null,
      fundRows: Map<string, DesignationFundInput>,
    ) =>
      buildContributionDesignationSet({
        donation,
        effectiveAmountCents: 31_000,
        allocations: heldLines(isFeeCover),
        funds: fundRows,
        missionaries,
      });

    it("reads Processing Fee Fund, keeps its fund id and raises no unknown-fund issue when the allocation is fee cover and the fund row is missing", () => {
      const set = build(true, funds);

      expect(set.lines[1]).toMatchObject({
        fundId: "fund-fee-cover",
        fundName: "Processing Fee Fund",
      });
      expect(set.issues).toEqual([]);
      expect(set.reconcilesToGiftAmount).toBe(true);
    });

    it("gives the fee-cover line every field a read with the fund row present gives", () => {
      const withRow = build(
        true,
        new Map([...funds, ["fund-fee-cover", feeCoverFund]]),
      );

      const withoutRow = build(true, funds);

      expect(withoutRow).toEqual(withRow);
      expect(withoutRow.lines[1]).toMatchObject({
        fundType: "general",
        missionaryId: null,
      });
    });

    it("keeps the unknown-fund issue for a line that is not fee cover whose fund row is missing", () => {
      const set = build(false, funds);

      expect(set.lines[1]).toMatchObject({
        fundId: "fund-fee-cover",
        fundName: "Unnamed fund",
      });
      expect(set.issues).toEqual([
        "Designation line alloc-fee references a fund that could not be found.",
      ]);
    });

    it("treats a legacy allocation whose is_fee_cover is null as before: the unknown-fund issue stays", () => {
      const set = build(null, funds);

      expect(set.lines[1]).toMatchObject({ fundName: "Unnamed fund" });
      expect(set.issues).toHaveLength(1);
    });

    it("leaves a fee-cover line whose fund row is present unchanged", () => {
      const fundRows = new Map([...funds, ["fund-fee-cover", feeCoverFund]]);

      const flagged = build(true, fundRows);
      const legacy = build(null, fundRows);

      expect(flagged).toEqual(legacy);
      expect(flagged.lines[1]).toMatchObject({
        fundId: "fund-fee-cover",
        fundName: "Processing Fee Fund",
        fundType: "general",
      });
      expect(flagged.issues).toEqual([]);
    });
  });

  it("deriveFundType reads explicit fund_kind ahead of legacy column heuristics (WP8d PR 1)", () => {
    expect(
      deriveFundType({
        id: "org-1",
        name: "General Ministry Fund",
        missionary_id: null,
        goal_amount: 50_000,
        start_date: "2026-01-01",
        end_date: "2026-12-31",
        fund_kind: "organization",
      }),
    ).toBe("general");
    expect(
      deriveFundType({
        id: "proj-1",
        name: "Zero-Goal Project",
        missionary_id: null,
        goal_amount: 0,
        start_date: "2026-01-01",
        end_date: null,
        fund_kind: "project",
      }),
    ).toBe("project");
    expect(
      deriveFundType({
        id: "camp-1",
        name: "Seasonless Campaign",
        missionary_id: null,
        goal_amount: 0,
        start_date: null,
        end_date: null,
        fund_kind: "campaign",
      }),
    ).toBe("campaign");
    expect(
      deriveFundType({
        id: "miss-1",
        name: "Worker Support",
        missionary_id: null,
        goal_amount: 0,
        start_date: null,
        end_date: null,
        fund_kind: "missionary",
      }),
    ).toBe("missionary");
    expect(
      deriveFundType({
        id: "other-1",
        name: "Legacy Zero-Goal Fund",
        missionary_id: null,
        goal_amount: 0,
        start_date: null,
        end_date: null,
        fund_kind: "other",
      }),
    ).toBe("general");
    expect(
      deriveFundType({
        id: "other-2",
        name: "Explicit Other Fund",
        missionary_id: null,
        goal_amount: 50_000,
        start_date: "2026-01-01",
        end_date: null,
        fund_kind: "other",
      }),
    ).toBe("general");
    expect(
      deriveFundType({
        id: "sys-1",
        name: "Processing Fee Fund",
        missionary_id: null,
        goal_amount: 0,
        start_date: null,
        end_date: null,
        system_purpose: "fee_cover",
        fund_kind: "system",
      }),
    ).toBe("general");
  });
});
