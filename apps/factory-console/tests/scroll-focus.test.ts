import { describe, expect, it } from "vitest";

import { overflows } from "../src/components/scroll-focus";

const fits = {
  scrollWidth: 320,
  clientWidth: 320,
  scrollHeight: 160,
  clientHeight: 160,
};

describe("scroll region focus", () => {
  it("is not a tab stop while its content fits", () => {
    expect(overflows(fits)).toBe(false);
  });

  it("is a tab stop once its content overflows vertically", () => {
    expect(overflows({ ...fits, scrollHeight: 161 })).toBe(true);
  });

  it("is a tab stop once its content overflows horizontally", () => {
    expect(overflows({ ...fits, scrollWidth: 321 })).toBe(true);
  });
});
