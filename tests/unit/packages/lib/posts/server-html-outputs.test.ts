import { describe, expect, it } from "vitest";

import { sanitizeRichTextHtml } from "../../../../../packages/lib/html/sanitize";
import {
  legacyPostText,
  normalizeStoredPostContent,
  withholdPostImages,
} from "../../../../../packages/lib/posts/link-policy";
import RECORDED from "../../../../fixtures/posts/server-html-outputs.json";

describe("AL-2671 hotfix: the server's post HTML answers exactly as release 9 recorded it, on the existing fixtures, a hostile set and the review's ten hostile inputs (issue 2874 item 32, point 5)", () => {
  it("runs on the server path, with no browser document", () => {
    expect(globalThis.document).toBeUndefined();
    expect(RECORDED).toHaveLength(118);
  });

  it.each(RECORDED.map((record, index) => [index, record] as const))(
    "record %i: withheld, normalized, text and sanitized byte for byte",
    (_index, record) => {
      expect({
        withheld: withholdPostImages(record.input),
        normalized: normalizeStoredPostContent(record.input),
        text: legacyPostText(record.input),
        sanitized: sanitizeRichTextHtml(record.input),
      }).toEqual({
        withheld: record.withheld,
        normalized: record.normalized,
        text: record.text,
        sanitized: record.sanitized,
      });
    },
  );
});
