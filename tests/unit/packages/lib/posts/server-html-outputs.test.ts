import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { sanitizeRichTextHtml } from "../../../../../packages/lib/html/sanitize";
import {
  legacyPostText,
  normalizeStoredPostContent,
  withholdPostImages,
} from "../../../../../packages/lib/posts/link-policy";

type Recorded = {
  input: string;
  withheld: string;
  normalized: string;
  text: string;
  sanitized: string;
};

const RECORDED = JSON.parse(
  readFileSync(
    new URL(
      "../../../../fixtures/posts/server-html-outputs.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as Recorded[];

describe("AL-2671 hotfix: the server's post HTML answers exactly as release 9 recorded it, on the existing fixtures and a hostile set", () => {
  it("runs on the server path, with no browser document", () => {
    expect(typeof document).toBe("undefined");
    expect(RECORDED.length).toBe(100);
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
