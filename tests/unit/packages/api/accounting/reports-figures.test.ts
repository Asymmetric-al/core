import { describe, expect, it } from "vitest";

import {
  activitiesByFund,
  financialPosition,
} from "../../../../../packages/api/src/admin/accounting/reports-figures";
import {
  GENERAL,
  REPORT,
  WORKER,
} from "../../../apps/admin/app/accounting-reports-fixture";

describe("accounting reports across funds", () => {
  it.each([
    { name: "Activities by Fund", calculate: activitiesByFund },
    { name: "Financial Position", calculate: financialPosition },
  ])("$name does not revisit held figures for empty funds", ({ calculate }) => {
    let visits = 0;

    const figures = REPORT.figures.map((held) => ({
      ...held,
      get fundId() {
        visits += 1;

        return held.fundId;
      },
    }));

    const shown = calculate({ ...REPORT, figures });
    const initialVisits = visits;
    visits = 0;

    const empty = Array.from({ length: 100 }, (_, index) => ({
      fundId: `empty-${index}`,
      name: null,
      closed: false,
    }));

    const expanded = calculate({
      ...REPORT,
      funds: [...REPORT.funds, ...empty],
      figures,
    });

    expect(expanded).toStrictEqual(shown);
    expect(visits).toBeLessThanOrEqual(initialVisits);
  });

  it("counts interleaved repeats in fund order and keeps the period of each drill-down", () => {
    const programs = REPORT.figures.filter(
      (held) => held.expenseFunction === "program",
    );

    const shown = activitiesByFund({
      ...REPORT,
      funds: REPORT.funds.toReversed(),
      figures: [...programs, ...programs],
    });

    expect(
      shown.map(({ fund, change, end }) => [
        fund.fundId,
        change.cents,
        end.cents,
      ]),
    ).toStrictEqual([
      [WORKER, -30_000, -30_000],
      [GENERAL, 0, -20_000],
    ]);
    expect(shown[0]?.expenses).toStrictEqual({
      cents: 30_000,
      behind: {
        fundId: WORKER,
        accountRoles: ["expense"],
        firstDay: "2026-01-01",
      },
    });
    expect(shown[1]?.end.behind).toStrictEqual({
      fundId: GENERAL,
      accountRoles: [
        "net_assets_without_donor_restrictions",
        "net_assets_with_donor_restrictions",
        "contribution_income",
        "refund",
        "release_from_restriction",
        "expense",
      ],
    });
  });
});
