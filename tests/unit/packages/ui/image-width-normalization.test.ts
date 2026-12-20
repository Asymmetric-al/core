import { describe, expect, it } from "vitest";

import { normalizeImageWidth } from "../../../../packages/ui/components/shadcn/rich-text-editor/image-resize";

describe("normalizeImageWidth", () => {
  it("turns a positive pixel count into a pixel width", () => {
    expect(normalizeImageWidth(240)).toBe("240px");
    expect(normalizeImageWidth(12.5)).toBe("12.5px");
  });

  it("falls back to full width for a count that is not a positive finite number", () => {
    expect(normalizeImageWidth(0)).toBe("100%");
    expect(normalizeImageWidth(-20)).toBe("100%");
    expect(normalizeImageWidth(Number.NaN)).toBe("100%");
    expect(normalizeImageWidth(Number.POSITIVE_INFINITY)).toBe("100%");
  });

  it("keeps safe text widths, capping percentages at full width", () => {
    expect(normalizeImageWidth("50%")).toBe("50%");
    expect(normalizeImageWidth("150%")).toBe("100%");
    expect(normalizeImageWidth(" 300PX ")).toBe("300px");
    expect(normalizeImageWidth("12")).toBe("12px");
    expect(normalizeImageWidth(".5")).toBe(".5px");
  });

  it("falls back to full width for unsafe or empty text", () => {
    expect(normalizeImageWidth("")).toBe("100%");
    expect(normalizeImageWidth("auto")).toBe("100%");
    expect(normalizeImageWidth("0px")).toBe("100%");
    expect(normalizeImageWidth("100%;background:red")).toBe("100%");
  });

  it("falls back to full width without a width", () => {
    expect(normalizeImageWidth(null)).toBe("100%");
    expect(normalizeImageWidth(undefined)).toBe("100%");
  });
});
