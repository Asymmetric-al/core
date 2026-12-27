import { describe, expect, it, vi } from "vitest";

import { formatMoney } from "@asym/api/money";

describe("formatMoney", () => {
  it("reuses formatters across amounts and normalized currencies in a mixed statement", () => {
    expect(formatMoney(101, " usd ", "en-US")).toBe("$1.01");
    expect(formatMoney(91, "JPY", "en-US")).toBe("¥91");
    expect(formatMoney(3, "BHD", "en-US")).toBe("BHD\u00A00.003");
    expect(formatMoney(101, "USD", "de-DE")).toBe("1,01\u00A0$");

    using constructors = vi.spyOn(Intl, "NumberFormat");
    expect(formatMoney(-507, "USD", "en-US")).toBe("-$5.07");
    expect(formatMoney(128, "jpy", "en-US")).toBe("¥128");
    expect(formatMoney(1234, "bhd", "en-US")).toBe("BHD\u00A01.234");
    expect(formatMoney(1234, "USD", "de-DE")).toBe("12,34\u00A0$");
    expect(constructors).not.toHaveBeenCalled();
  });

  it.each([
    ["ar-EG", "USD", 2, Number.MAX_SAFE_INTEGER, "90071992547409.91"],
    [
      "ar-EG-u-nu-latn",
      "USD",
      2,
      Number.MIN_SAFE_INTEGER,
      "-90071992547409.91",
    ],
    ["ar-EG", "EUR", 2, -1, "-0.01"],
    ["fr-FR", "MGA", 2, 1, "0.01"],
    ["ja-JP", "JPY", 0, Number.MIN_SAFE_INTEGER, "-9007199254740991"],
    ["de-DE", "BHD", 3, Number.MAX_SAFE_INTEGER, "9007199254740.991"],
    ["es-CL", "CLF", 4, Number.MIN_SAFE_INTEGER, "-900719925474.0991"],
  ] as const)(
    "matches native %s formatting for %s at %i decimal places",
    (locale, currency, exponent, units, decimal) => {
      const reference = new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        minimumFractionDigits: exponent,
        maximumFractionDigits: exponent,
      });

      expect(formatMoney(-0, currency, locale)).toBe(reference.format("0"));
      expect(formatMoney(units, currency, locale)).toBe(
        reference.format(decimal),
      );
    },
  );

  it("revalidates every amount, currency and locale and never caches failures", () => {
    expect(formatMoney(1, "EUR", "en-US")).toBe("€0.01");
    expect(() =>
      formatMoney(Number.MIN_SAFE_INTEGER - 1, "EUR", "en-US"),
    ).toThrow("Money must use safe integer minor units.");
    expect(() => formatMoney(1, "ZZZ", "en-US")).toThrow(
      "Unknown monetary currency: ZZZ",
    );
    expect(() => formatMoney(1, "EUR", "   ")).toThrow(
      "Money formatting requires an explicit locale.",
    );

    using constructors = vi.spyOn(Intl, "NumberFormat");
    expect(() => formatMoney(1, "EUR", " en-US ")).toThrow(RangeError);
    expect(() => formatMoney(2, "EUR", " en-US ")).toThrow(RangeError);
    expect(constructors).toHaveBeenCalledTimes(2);
  });

  it("evicts old entries after eight other formats and reuses their replacements", () => {
    expect(formatMoney(1, "GBP", "en-GB")).toBe("£0.01");

    for (const code of [
      "USD",
      "EUR",
      "JPY",
      "BHD",
      "CLF",
      "CAD",
      "MGA",
      "KRW",
    ]) {
      formatMoney(1, code, "en-GB");
    }

    using constructors = vi.spyOn(Intl, "NumberFormat");
    expect(formatMoney(25, "GBP", "en-GB")).toBe("£0.25");
    expect(formatMoney(56, "GBP", "en-GB")).toBe("£0.56");
    expect(constructors).toHaveBeenCalledOnce();
  });

  it.each(["und", `en-US-x${"-abcdefgh".repeat(12)}`])(
    "leaves fallback and private locale resolution to Intl on every call for %s",
    (locale) => {
      const reference = new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "USD",
      });

      using constructors = vi.spyOn(Intl, "NumberFormat");
      expect(formatMoney(101, "USD", locale)).toBe(reference.format("1.01"));
      expect(formatMoney(-2, "USD", locale)).toBe(reference.format("-0.02"));
      expect(constructors).toHaveBeenCalledTimes(2);
    },
  );
});
