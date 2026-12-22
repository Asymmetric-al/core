import { describe, expect, it } from "vitest";

import { contentMatchesType } from "../../../../../packages/api/src/files/content-type";

const text = (value: string) => new TextEncoder().encode(value);
const none = new Uint8Array();
const pdf = { head: text("%PDF-1.7\n1 0 obj"), tail: text("%%EOF\n") };

const png = {
  head: Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0),
  tail: none,
};

const jpeg = { head: Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 16), tail: none };
const html = { head: text("<!doctype html><script>"), tail: text("</script>") };

describe("the type a file's bytes prove", () => {
  it.each([
    ["a PDF", pdf, "application/pdf"],
    ["a PNG", png, "image/png"],
    ["a JPEG", jpeg, "image/jpeg"],
  ] as const)("accepts %s under its own type only", (_label, edges, type) => {
    const accepted = (
      ["application/pdf", "image/png", "image/jpeg"] as const
    ).filter((candidate) => contentMatchesType(edges, candidate));

    expect(accepted).toEqual([type]);
  });

  it.each([
    ["a web page", html],
    ["nothing", { head: none, tail: none }],
    ["a PDF that was cut off", { ...pdf, tail: text("endobj") }],
    [
      "a page that mentions a PDF header",
      { head: text("<html>%PDF-1.7"), tail: pdf.tail },
    ],
  ])("refuses %s as a PDF", (_label, edges) => {
    expect(contentMatchesType(edges, "application/pdf")).toBe(false);
  });
});
