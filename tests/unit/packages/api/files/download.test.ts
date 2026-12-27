import { describe, expect, it } from "vitest";

import { fileDownloadResponse } from "../../../../../packages/api/src/files/download";

const BYTES = new TextEncoder().encode("%PDF-1.7 bytes");

function respond(fileName: string) {
  return fileDownloadResponse({
    body: new Blob([BYTES]).stream(),
    fileName,
    contentType: "application/pdf",
    byteSize: BYTES.byteLength,
  });
}

function savedName(fileName: string) {
  const header = respond(fileName).headers.get("content-disposition") ?? "";
  const encoded = /^attachment; .*filename\*=UTF-8''([^;\s]+)$/.exec(header);

  return decodeURIComponent(encoded?.[1] ?? "");
}

describe("a file is served as a download", () => {
  it("never opens as a page of Core, is never cached and keeps its bytes", async () => {
    const response = respond("Handbook 2026.pdf");

    expect(Object.fromEntries(response.headers)).toMatchObject({
      "cache-control": "private, no-store",
      "content-length": String(BYTES.byteLength),
      "content-security-policy": "default-src 'none'; sandbox",
      "content-type": "application/pdf",
      "cross-origin-resource-policy": "same-origin",
      "x-content-type-options": "nosniff",
    });
    expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES);
  });

  it.each([
    ["Handbook 2026.pdf", "Handbook 2026.pdf"],
    ["HANDBOOK.PDF", "HANDBOOK.pdf"],
    ["Règlement été.pdf", "Règlement été.pdf"],
    ["invoice.html", "invoice.html.pdf"],
    ["payload.pdf.exe", "payload.pdf.exe.pdf"],
    ["../../etc/passwd", "passwd.pdf"],
    [String.raw`C:\temp\form.pdf`, "form.pdf"],
    [".pdf", "file.pdf"],
    ["a\u202Efdp.exe", "afdp.exe.pdf"],
    ['say "hi"; x=1.pdf', "say hi; x=1.pdf"],
  ])("saves %j as %j", (given, saved) => {
    expect(savedName(given)).toBe(saved);
  });

  it("saves a CSV as a CSV", () => {
    const response = fileDownloadResponse({
      body: new Blob([BYTES]).stream(),
      fileName: "Statement.CSV",
      contentType: "text/csv",
      byteSize: BYTES.byteLength,
    });

    expect(response.headers.get("content-type")).toBe("text/csv");
    expect(response.headers.get("content-disposition")).toContain(
      'filename="Statement.csv"',
    );
  });

  it("keeps the plain name free of quotes, line breaks and other alphabets", () => {
    const header =
      respond('été "x"\r\nSet-Cookie: a=b.pdf').headers.get(
        "content-disposition",
      ) ?? "";

    expect(/filename="([^"]*)"/.exec(header)?.[1]).toMatch(/^[ -~]+\.pdf$/);
    expect(header).not.toMatch(/[\r\n]/);
  });
});
