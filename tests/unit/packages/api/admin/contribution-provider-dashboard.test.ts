import { describe, expect, it } from "vitest";
import { stripeDashboardUrls } from "../../../../../packages/api/src/admin/contribution-operations/provider-dashboard";

describe("frozen gift dashboard links", () => {
  const gift = {
    account: "acct_Gift1",
    livemode: false,
    paymentIntentId: "pi_1",
    chargeId: "ch_1",
  };

  it.each([true, false])(
    "uses the gift account and mode (live %s)",
    (livemode) => {
      const base =
        "https://dashboard.stripe.com/acct_Gift1" + (livemode ? "" : "/test");

      expect(stripeDashboardUrls({ ...gift, livemode })).toEqual({
        paymentIntent: base + "/payments/pi_1",
        charge: base + "/charges/ch_1",
      });
    },
  );

  it.each([
    { account: null },
    { account: "acct_A/../acct_B" },
    { livemode: null },
  ])("omits links without a usable binding", (change) => {
    expect(stripeDashboardUrls({ ...gift, ...change })).toEqual({
      paymentIntent: null,
      charge: null,
    });
  });

  it("rejects a malformed object ID without suppressing a valid sibling", () => {
    expect(
      stripeDashboardUrls({ ...gift, paymentIntentId: "pi_/../else" }),
    ).toEqual({
      paymentIntent: null,
      charge: "https://dashboard.stripe.com/acct_Gift1/test/charges/ch_1",
    });
  });
});
