import { getDemoDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/demo-snapshot";
import type { DonorPortalDonation } from "@asym/database/hooks";
import { afterAll, assert, beforeAll, describe, expect, it } from "vitest";

import { monthlyGivingSeries } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";
import {
  givenThisYear,
  supportedMissionaries,
} from "../../../../apps/donor/features/donor/components/overview/overview-model";

// Gift dates come from a SQL DATE ("2026-02-01"). Parsed as UTC midnight, a
// first-of-the-month gift lands in the previous month west of UTC, and a
// 1 January gift in the previous year.
const portal = getDemoDonorPortalSnapshot(
  "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a",
);

function gift(
  date: string,
  amount: number,
  missionary: DonorPortalDonation["missionary"] = null,
): DonorPortalDonation {
  const [paid] = portal.donations;

  if (!paid) {
    throw new Error("Missing demo donation");
  }

  return {
    ...paid,
    id: date,
    date,
    amount,
    amountCents: amount * 100,
    status: "Paid",
    statementYear: Number(date.slice(0, 4)),
    missionary,
  };
}

const originalTz = process.env.TZ;

beforeAll(() => {
  process.env.TZ = "America/Los_Angeles";
});

afterAll(() => {
  if (originalTz === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = originalTz;
  }
});

describe("date-only gift dates west of UTC", () => {
  it("charts a first-of-the-month gift in its own month and year", () => {
    const series = monthlyGivingSeries(
      [
        { date: "2026-01-01", amount: 50, status: "Paid" },
        { date: "2026-02-01", amount: 30, status: "Paid" },
      ],
      "2026",
    );

    expect(series[0]).toEqual({ month: "Jan", amount: 50 });
    expect(series[1]).toEqual({ month: "Feb", amount: 30 });
  });

  it("counts a 1 January gift in this year's total", () => {
    const total = givenThisYear(
      {
        ...portal,
        donations: [gift("2026-01-01", 50)],
      },
      new Date(2026, 5, 15),
    );

    assert.isNotNull(total);
    expect(total.totals).toEqual([
      { currency: "USD", paidUnits: 5000, processingUnits: 0 },
    ]);
  });

  it("lists a missionary whose only gift this year was on 1 January", () => {
    const missionary = { id: "m-1", name: "Ana Diaz", avatarUrl: null };

    const people = supportedMissionaries(
      {
        ...portal,
        recurringGifts: [],
        donations: [
          gift("2026-01-01", 50, missionary),
          gift("2025-12-31", 20, {
            id: "m-2",
            name: "Ben Ode",
            avatarUrl: null,
          }),
        ],
      },
      new Date(2026, 5, 15),
    );

    expect(people).toEqual([missionary]);
  });
});
