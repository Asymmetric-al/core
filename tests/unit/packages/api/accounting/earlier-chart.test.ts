import { describe, expect, it } from "vitest";

import { accountingChartSchema } from "../../../../../packages/api/src/admin/accounting/chart-answer";
import { accountingChartRow } from "../../../../../packages/api/src/admin/accounting/chart-rows";

describe("charts from before bank reconciliation", () => {
  it("reads accounts that predate bank links", () => {
    const chart = accountingChartRow.parse({
      outcome: "found",
      legal_entity_id: "entity",
      state: "native",
      today: "2026-04-04",
      roles: [],
      accounts: [
        {
          account_id: "account",
          account_role: "bank",
          number: "1000",
          name: "Bank",
          revision: 1,
          retired_at: null,
          role_is_fixed: true,
        },
      ],
      funds: [],
      designations: [],
      designated_cents: "0",
      policy: null,
    });

    expect(chart.accounts[0]).toMatchObject({
      kindIsFixed: true,
      fixedByBankAccount: null,
    });

    const previous = {
      ...chart,
      accounts: chart.accounts.map(
        ({ fixedByBankAccount: _bank, ...account }) => account,
      ),
    };

    expect(accountingChartSchema.parse(previous)).toEqual(chart);
  });
});
