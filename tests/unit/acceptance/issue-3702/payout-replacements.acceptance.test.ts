import { expect, test } from "vitest";

import { replacePayoutValues } from "./payout-replacements";

test("moves a cent between Fund amounts without changing an admission time or identifiers", () => {
  const unchanged = {
    admitted_at: "2026-12-30T20:46:06.300021+00:00",
    posted_at: "2026-12-30T20:46:06.200012+00:00",
    id: "00003000-2000-4000-8000-000000002000",
    component_id: "txn_3000",
    ordinal: 2000,
    other: { amount: 13_000, debit_amount: 20_000 },
    digest: "6000200030004000",
  };

  const plan = (water: number, meals: number) =>
    JSON.stringify({
      ...unchanged,
      debit_amount: water,
      credit_amount: meals,
      effect_content: `{"lines": [{"amount": ${water}}, {"amount": -${meals}}]}`,
    });

  expect(
    replacePayoutValues(plan(3000, 2000), [
      { fromCents: 3000, toCents: 2999 },
      { fromCents: 2000, toCents: 2001 },
    ]),
  ).toBe(plan(2999, 2001));
});

test("requires a matching amount even when the digits appear in a timestamp", () => {
  const text = JSON.stringify({
    admitted_at: "2026-12-30T20:46:06.300021+00:00",
  });

  expect(() =>
    replacePayoutValues(text, [{ fromCents: 3000, toCents: 2999 }]),
  ).toThrow("Expected a payout amount of 3000");
});

test("still replaces explicit Fund identifiers and provider dates in embedded content", () => {
  const before = "00003000-2000-4000-8000-000000002000";
  const after = "00003000-2000-4000-8000-000000003000";

  const plan = (fund: string, day: string) =>
    JSON.stringify({
      fund_id: fund,
      intent_content: JSON.stringify({ fund_id: fund, date: day }),
    });

  expect(
    replacePayoutValues(plan(before, "2026-03-01"), [
      [before, after],
      ["2026-03-01", "2026-03-02"],
    ]),
  ).toBe(plan(after, "2026-03-02"));
});
