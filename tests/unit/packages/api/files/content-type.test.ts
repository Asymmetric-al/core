import { describe, expect, it } from "vitest";

import {
  contentMatchesType,
  isPlainText,
} from "../../../../../packages/api/src/files/content-type";

const text = (value: string) => new TextEncoder().encode(value);
const none = new Uint8Array();

const pdf = {
  head: text("%PDF-1.7\n1 0 obj"),
  tail: text("%%EOF\n"),
  plainText: false,
};

const png = {
  head: Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0),
  tail: none,
  plainText: false,
};

const jpeg = {
  head: Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 16),
  tail: none,
  plainText: false,
};

const html = {
  head: text("<!doctype html><script>"),
  tail: text("</script>"),
  plainText: true,
};

const csv = {
  head: text("Date,Amount\n2027-01-02,12.50\n"),
  tail: none,
  plainText: true,
};

describe("the type a file's bytes prove", () => {
  it.each([
    ["a PDF", pdf, "application/pdf"],
    ["a PNG", png, "image/png"],
    ["a JPEG", jpeg, "image/jpeg"],
    ["a CSV", csv, "text/csv"],
  ] as const)("accepts %s under its own type only", (_label, edges, type) => {
    const accepted = (
      ["application/pdf", "image/png", "image/jpeg", "text/csv"] as const
    ).filter((candidate) => contentMatchesType(edges, candidate));

    expect(accepted).toEqual([type]);
  });

  it.each([
    ["a web page", html],
    ["nothing", { head: none, tail: none, plainText: true }],
    ["a PDF that was cut off", { ...pdf, tail: text("endobj") }],
    [
      "a page that mentions a PDF header",
      { ...pdf, head: text("<html>%PDF-1.7") },
    ],
  ])("refuses %s as a PDF", (_label, edges) => {
    expect(contentMatchesType(edges, "application/pdf")).toBe(false);
  });

  it("refuses a PDF sent as a CSV, even one made of text alone", () => {
    expect(contentMatchesType({ ...pdf, plainText: true }, "text/csv")).toBe(
      false,
    );
  });

  it.each([
    ["lines, tabs and other alphabets", text("Été\tλ\r\n1,2"), true],
    ["nothing", none, true],
    ["a zero byte", Uint8Array.of(0x31, 0, 0x32), false],
    ["an escape sequence", Uint8Array.of(0x1b, 0x5b), false],
  ])("reads %s as plain text or not", (_label, bytes, expected) => {
    expect(isPlainText(bytes)).toBe(expected);
  });
});
