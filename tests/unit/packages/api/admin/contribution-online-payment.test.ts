import { describe, expect, it } from "vitest";

import { onlinePaymentSchema } from "../../../../../packages/api/src/admin/contribution-operations/online-payment";

const payment = {
  currency: "usd",
  paidCents: 10_000,
  refundedCents: 2000,
  lostCents: 1000,
  maximumCents: 7000,
};

describe("online payment limit", () => {
  it.each([
    ["a full breakdown", payment],
    [
      "a hidden breakdown",
      { ...payment, refundedCents: null, lostCents: null },
    ],
    [
      "a payment returned more than once over",
      { ...payment, refundedCents: 10_000, lostCents: 10_000, maximumCents: 0 },
    ],
  ])("reads %s", (_name, value) => {
    expect(onlinePaymentSchema.parse(value)).toEqual(value);
  });

  it.each([
    ["only the refund hidden", { refundedCents: null }],
    ["only the dispute loss hidden", { lostCents: null }],
    ["a limit the breakdown does not give", { maximumCents: 7001 }],
    [
      "a hidden breakdown with a limit above the payment",
      { refundedCents: null, lostCents: null, maximumCents: 10_001 },
    ],
  ])("refuses %s", (_name, fields) => {
    expect(
      onlinePaymentSchema.safeParse({ ...payment, ...fields }).success,
    ).toBe(false);
  });
});
