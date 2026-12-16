import { describe, expect, it } from "vitest";

import {
  fromStripeMinorUnits,
  toStripeMinorUnits,
  parseMoneyToMinorUnits,
  formatMoney,
  minorUnitExponent,
} from "@asym/api/money";

describe("lossless canonical/provider money boundary", () => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "identifies nonfinite numeric input %s before checking the decimal text",
    (value) => {
      expect(() => parseMoneyToMinorUnits(value, "USD")).toThrow(
        "Money must be finite.",
      );
    },
  );

  it.each(["", " ", ".", ".5", "0.", "--1.2", "1e3", "abc", "NaN", "Infinity"])(
    "rejects input without a complete plain decimal (%j)",
    (value) => {
      expect(() => parseMoneyToMinorUnits(value, "USD")).toThrow(
        "Money must be a plain decimal amount.",
      );
    },
  );

  it.each([
    ["+000.00", 0],
    [" -002.1200 ", -212],
    ["-0.01", -1],
    ["005", 500],
  ] as const)("keeps every digit of %s", (text, units) => {
    expect(parseMoneyToMinorUnits(text, "USD")).toBe(units);
  });

  it.each(["ISK", "UGX"])(
    "adapts %s whole canonical units to provider hundredths",
    (code) => {
      expect(toStripeMinorUnits(500, code, "charge")).toBe(50_000);
      expect(fromStripeMinorUnits(50_000, code, "charge")).toBe(500);
      expect(() => fromStripeMinorUnits(50_001, code, "charge")).toThrow(
        "Amount violates provider minor-unit constraints.",
      );
    },
  );

  it.each(["HUF", "TWD"])(
    "keeps %s charge precision while validating payout whole units",
    (code) => {
      expect(toStripeMinorUnits(1234, code, "charge")).toBe(1234);
      expect(() => toStripeMinorUnits(1234, code, "payout")).toThrow(
        "Amount violates provider minor-unit constraints.",
      );
      expect(toStripeMinorUnits(1200, code, "payout")).toBe(1200);
    },
  );

  it("keeps BHD canonical precision separate from provider last-digit restrictions", () => {
    expect(parseMoneyToMinorUnits("1.234", "BHD")).toBe(1234);
    expect(formatMoney(1234, "BHD", "en-US")).toBe("BHD\u00A01.234");
    expect(() => toStripeMinorUnits(1234, "BHD", "charge")).toThrow(
      "Amount violates provider minor-unit constraints.",
    );
    expect(() => fromStripeMinorUnits(1234, "BHD", "charge")).toThrow(
      "Amount violates provider minor-unit constraints.",
    );
    expect(toStripeMinorUnits(1230, "BHD", "charge")).toBe(1230);
  });

  it("represents MGA's ISO hundredths separately from provider whole units", () => {
    expect(minorUnitExponent("MGA")).toBe(2);
    expect(toStripeMinorUnits(50_000, "MGA", "charge")).toBe(500);
    expect(fromStripeMinorUnits(500, "MGA", "charge")).toBe(50_000);
    expect(() => toStripeMinorUnits(50_001, "MGA", "charge")).toThrow(
      "Provider representation would lose minor units.",
    );
  });

  it("preserves exact formatted units at safe integer extremes", () => {
    expect(formatMoney(9_007_199_254_740_991, "USD", "en-US")).toBe(
      "$90,071,992,547,409.91",
    );
    expect(formatMoney(-9_007_199_254_740_991, "USD", "en-US")).toBe(
      "-$90,071,992,547,409.91",
    );
    expect(() =>
      toStripeMinorUnits(9_007_199_254_740_991, "ISK", "charge"),
    ).toThrow("Money must use safe integer minor units.");
  });

  it.each(["constructor", "__proto__"])(
    "rejects inherited object keys %s",
    (code) => {
      expect(() => minorUnitExponent(code)).toThrow(
        `Unknown monetary currency: ${code}`,
      );
    },
  );
});
