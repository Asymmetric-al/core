import { csvSafeCell } from "@asym/lib/csv";
import { describe, expect, it } from "vitest";

import { exportRows } from "./data-table-export-rows";

describe("exportToCSV — DataTable client export hardening", () => {
  it("neutralizes formula injection in donor-controlled cell values", () => {
    const payload = '=HYPERLINK("http://evil.example","x")';

    const csv = exportRows(
      [{ id: "name", header: "Name" }],
      [{ name: payload }],
    );

    const [header, dataRow] = csv.split("\n");

    expect(header).toBe(csvSafeCell("Name"));
    // The client path neutralizes identically to the shared serializer.
    expect(dataRow).toBe(csvSafeCell(payload));
    // And the neutralization is actually present: an apostrophe before the `=`.
    expect(dataRow).toContain(`"'=HYPERLINK(`);
  });

  it("quotes benign values without adding a formula prefix", () => {
    const csv = exportRows(
      [{ id: "name", header: "Name" }],
      [{ name: "Ada Lovelace" }],
    );

    expect(csv.split("\n")[1]).toBe(`"Ada Lovelace"`);
  });
});
