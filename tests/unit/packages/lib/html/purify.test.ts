import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import purify, { purifyFor } from "../../../../../packages/lib/html/purify";

describe("AL-2671 issue 2874 item 32, point 4: the server sanitizer fails closed", () => {
  it("loads on a window DOMPurify supports, and sanitizes", () => {
    expect(purify.isSupported).toBe(true);
    expect(purify.sanitize("<img src=x onerror=alert(1)>")).toBe(
      '<img src="x">',
    );
  });

  it("refuses a window DOMPurify reports unsupported, where sanitize would return its input unchanged", () => {
    const unsupported = {} as Parameters<typeof purifyFor>[0];
    expect(() => purifyFor(unsupported)).toThrow(
      /DOMPurify does not support this window/,
    );
  });

  it("accepts a whole window", () => {
    expect(
      purifyFor(new JSDOM("<!DOCTYPE html>").window).sanitize(
        "<b>ok</b><script>x</script>",
      ),
    ).toBe("<b>ok</b>");
  });
});
