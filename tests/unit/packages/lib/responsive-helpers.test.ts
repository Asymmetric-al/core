import { describe, expect, it } from "vitest";

import {
  BREAKPOINTS,
  getBreakpoint,
} from "../../../../packages/lib/responsive";

describe("responsive helpers", () => {
  it("getBreakpoint returns the largest matching bucket or xs", () => {
    expect(getBreakpoint(400)).toBe("xs");
    expect(BREAKPOINTS.sm).toBe(640);
    expect(getBreakpoint(640)).toBe("sm");
    expect(getBreakpoint(1024)).toBe("lg");
    expect(getBreakpoint(2000)).toBe("2xl");
  });
});
