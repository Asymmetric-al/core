import { describe, expect, it } from "vitest";

import { formatCurrency } from "../../../../apps/missionary/app/donors/donors-model";

describe("Partners page money display", () => {
  it("always shows cents for exact amounts", () => {
    expect(formatCurrency(11_000, "USD")).toBe("$110.00");
    expect(formatCurrency(20_400, "USD")).toBe("$204.00");
    expect(formatCurrency(75_500, "USD")).toBe("$755.00");
    expect(formatCurrency(70_667, "USD")).toBe("$706.67");
    expect(formatCurrency(1_916_667, "USD")).toBe("$19,166.67");
    expect(formatCurrency(12_550, "USD")).toBe("$125.50");
    expect(formatCurrency(5, "USD")).toBe("$0.05");
    expect(formatCurrency(0, "USD")).toBe("$0.00");
  });

  it("uses the known currency exponent without losing original minor units", () => {
    expect(formatCurrency(1000, "JPY")).toBe("¥1,000");
    expect(formatCurrency(1234, "BHD")).toBe("BHD\u00A01.234");
    expect(formatCurrency(Number.MAX_SAFE_INTEGER, "USD")).toBe(
      "$90,071,992,547,409.91",
    );
  });

  it("keeps unknown amounts and currency unavailable", () => {
    expect(formatCurrency(null, "USD")).toBe("Unavailable");
    expect(formatCurrency(undefined, "USD")).toBe("Unavailable");
    expect(formatCurrency(1000, null)).toBe("Unavailable");
    expect(formatCurrency(1000, "NOT-CURRENCY")).toBe("Unavailable");
  });
});
