import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { csvSafeCell } from "@asym/lib/csv";
import { assert, describe, expect, it } from "vitest";

import { exportToCSV } from "../../../../packages/ui/components/shadcn/data-table/utils/export";

import {
  dataTableFeatures,
  useTable,
} from "../../../../packages/ui/components/shadcn/data-table/tanstack";

function exportRows(
  columns: { id: string; header: string }[],
  data: Record<string, string>[],
) {
  const results: string[] = [];

  function ExportTable() {
    const table = useTable({
      features: dataTableFeatures,
      data,
      columns: columns.map(({ id, header }) => ({ accessorKey: id, header })),
    });

    results.push(exportToCSV(table));

    return null;
  }

  renderToStaticMarkup(createElement(ExportTable));
  const [csv] = results;
  assert.isDefined(csv);

  return csv;
}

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
