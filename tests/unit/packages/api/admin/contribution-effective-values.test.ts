import { describe, expect, it, test } from "vitest";

import { deriveEffectiveContribution } from "../../../../../packages/api/src/admin/contribution-shared/effective-values";

import type { ContributionAdjustmentEffectiveValues } from "../../../../../packages/api/src/admin/contribution-shared/effective-values";

const original = {
  amountCents: 25_000,
  fundId: "fund-1",
  missionaryId: null,
  paymentStatus: "completed",
};

function adjustment(
  overrides: Partial<{
    id: string;
    adjustmentType: string;
    status: "applied" | "reversed";
    effectiveValues: ContributionAdjustmentEffectiveValues;
    createdAt: string;
  }> = {},
) {
  return {
    id: "adj-1",
    adjustmentType: "amount_correction",
    status: "applied" as const,
    effectiveValues: {},
    reason: "data entry error",
    actorProfileId: "profile-1",
    sourceSurface: "contribution_hub",
    createdAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("admin/contribution-shared/effective-values", () => {
  it("derives effective values from the original donation plus applied adjustments", () => {
    const result = deriveEffectiveContribution({
      original,
      adjustments: [
        adjustment({
          id: "adj-1",
          effectiveValues: { amountCents: 20_000 },
          createdAt: "2026-06-01T00:00:00.000Z",
        }),
        adjustment({
          id: "adj-2",
          adjustmentType: "fund_correction",
          effectiveValues: { fundId: "fund-2" },
          createdAt: "2026-06-02T00:00:00.000Z",
        }),
      ],
    });

    expect(result.effective).toEqual({
      amountCents: 20_000,
      fundId: "fund-2",
      missionaryId: null,
      paymentStatus: "completed",
    });
    expect(result.changedFields.sort()).toEqual(["amountCents", "fundId"]);
    expect(result.materiallyDiffers).toBe(true);
  });

  it("ignores reversed adjustments and preserves the original untouched", () => {
    const result = deriveEffectiveContribution({
      original,
      adjustments: [
        adjustment({
          status: "reversed",
          effectiveValues: { amountCents: 1 },
        }),
      ],
    });

    expect(result.effective.amountCents).toBe(25_000);
    expect(result.materiallyDiffers).toBe(false);
    expect(original.amountCents).toBe(25_000);
  });

  it("applies adjustments in chronological order so the latest value wins", () => {
    const result = deriveEffectiveContribution({
      original,
      adjustments: [
        adjustment({
          id: "adj-late",
          effectiveValues: { amountCents: 18_000 },
          createdAt: "2026-06-05T00:00:00.000Z",
        }),
        adjustment({
          id: "adj-early",
          effectiveValues: { amountCents: 22_000 },
          createdAt: "2026-06-01T00:00:00.000Z",
        }),
      ],
    });

    expect(result.effective.amountCents).toBe(18_000);
  });

  it.each([
    [
      "a microsecond apart",
      "2026-06-01T00:00:00.000002Z",
      "2026-06-01T00:00:00.000001Z",
    ],
    [
      "across offsets",
      "2026-06-01T00:00:00.123456Z",
      "2026-06-01T07:00:00.123+07:00",
    ],
    [
      "short sub-millisecond fractions",
      "2026-06-01T07:00:00.00001+07:00",
      "2026-06-01T00:00:00.000009Z",
    ],
    [
      "tenths and hundredths",
      "2026-06-01T00:00:00.1Z",
      "2026-05-31T19:00:00.09-05:00",
    ],
    [
      "an omitted fraction",
      "2026-06-01T00:00:00.000001Z",
      "2026-06-01T00:00:00Z",
    ],
    [
      "a valid instant after an unreadable timestamp",
      "1969-01-01T00:00:00Z",
      "unreadable",
    ],
  ])("uses creation time in both orders for %s", (_case, later, earlier) => {
    const newer = adjustment({
      id: "a",
      createdAt: later,
      effectiveValues: { amountCents: 200 },
    });

    const older = adjustment({
      id: "b",
      createdAt: earlier,
      effectiveValues: { amountCents: 100 },
    });

    for (const adjustments of [
      [newer, older],
      [older, newer],
    ]) {
      expect(
        deriveEffectiveContribution({ original, adjustments }).effective
          .amountCents,
      ).toBe(200);
    }
  });

  it.each([
    [
      "one instant",
      "2026-06-01T00:00:00.123456Z",
      "2026-06-01T00:00:00.123456Z",
    ],
    [
      "equivalent fractions and offsets",
      "2026-06-01T00:00:00.0001Z",
      "2026-06-01T07:00:00.000100+07:00",
    ],
    ["two unreadable timestamps", "unreadable-a", "unreadable-b"],
  ])("uses the greater id in both orders for %s", (_case, left, right) => {
    const greater = adjustment({
      id: "b",
      createdAt: left,
      effectiveValues: { amountCents: 200 },
    });

    const lesser = adjustment({
      id: "a",
      createdAt: right,
      effectiveValues: { amountCents: 100 },
    });

    for (const adjustments of [
      [greater, lesser],
      [lesser, greater],
    ]) {
      expect(
        deriveEffectiveContribution({ original, adjustments }).effective
          .amountCents,
      ).toBe(200);
    }
  });

  it("returns no changes for a donation without adjustments", () => {
    const result = deriveEffectiveContribution({
      original,
      adjustments: [],
    });

    expect(result.effective).toEqual(original);
    expect(result.changedFields).toEqual([]);
    expect(result.materiallyDiffers).toBe(false);
  });
});

const staged = {
  id: "allocation",
  line_number: 1,
  amount: 25_000,
  fund_id: "fund-1",
  missionary_id: null,
  memo: null,
};

const line = {
  line_number: 1,
  donation_id: "donation",
  amount: 25_000,
  fund_id: "fund-1",
  missionary_id: "worker",
  worker_public_name: "Project",
  fund_name: null,
  is_fee_cover: false,
};

test("matches a staged worker fund to its resolved missionary but detects a real transfer", () => {
  const compare = (fund: string) =>
    deriveEffectiveContribution({
      original,
      adjustments: [],
      originalAllocations: [staged],
      postedLines: [{ ...line, fund_id: fund }],
    });

  expect(compare("fund-1").changedFields).toEqual([]);
  expect(compare("fund-2").changedFields).toContain("designationLines");
});

test.each([0, 1, 2])(
  "projects a header target only for a single designation (%i designated lines)",
  (count) => {
    const postedLines =
      count === 0
        ? [{ ...line, is_fee_cover: true }]
        : Array.from({ length: count }, (_, index) => ({
            ...line,
            line_number: index + 1,
            amount: 25_000 / count,
          }));

    const result = deriveEffectiveContribution({
      original,
      adjustments: [],
      originalAllocations: postedLines.map((posted) => ({
        ...staged,
        line_number: posted.line_number,
        amount: posted.amount,
      })),
      postedLines,
    });

    expect(result.effective).toMatchObject({
      fundId: count === 1 ? "fund-1" : null,
      missionaryId: count === 1 ? "worker" : null,
    });
    expect(result.changedFields).toEqual([]);
  },
);
