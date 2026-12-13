import { describe, expect, it } from "vitest";

import { visibleLength } from "../../../../../packages/api/src/admin/funds/contract";

const ZERO_WIDTH = new Set([0x20_0b, 0x20_0c, 0x20_0d, 0x20_60, 0xfe_ff]);

describe("a fund name's visible length", () => {
  it("counts every code point alone as one, except the five zero-width characters, which count as none", () => {
    const wrong: string[] = [];

    for (let c = 0x00_00; c <= 0x10_ff_ff; c++) {
      if (c >= 0xd8_00 && c <= 0xdf_ff) {
        continue;
      }

      const expected = ZERO_WIDTH.has(c) ? 0 : 1;

      if (visibleLength(String.fromCodePoint(c)) !== expected) {
        wrong.push(c.toString(16));
      }
    }

    expect(wrong).toEqual([]);
  });

  it("drops each zero-width character wherever it stands, the joiner inside an emoji sequence too", () => {
    expect("\u200B\u200C\u200D\u2060\uFEFF").toBe(
      String.fromCodePoint(...ZERO_WIDTH),
    );
    expect("a\u200Db").toBe(String.fromCodePoint(0x61, 0x20_0d, 0x62));
    expect("\u{1F469}\u200D\u{1F4BB}").toBe(
      String.fromCodePoint(0x1_f4_69, 0x20_0d, 0x1_f4_bb),
    );
    expect(visibleLength("\u200B\u200C\u200D\u2060\uFEFF")).toBe(0);
    expect(visibleLength("a\u200Db")).toBe(2);
    expect(visibleLength("\u{1F469}\u200D\u{1F4BB}")).toBe(2);
    expect(visibleLength("e\u0301")).toBe(2);
  });
});
