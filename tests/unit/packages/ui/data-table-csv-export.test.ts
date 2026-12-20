import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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

// Serialization goes through the shared `csvSafeCell` (@asym/lib/csv): every
// field is always double-quoted per RFC 4180, and a formula trigger (=, +, -,
// @, TAB, CR, LF) at the start, after any spaces or no-break spaces, is
// neutralized with a single-quote prefix.
describe("exportToCSV — formula injection neutralization", () => {
  it("prefixes a cell value starting with '=' with a single quote", () => {
    const csv = exportRows(
      [{ id: "formula", header: "Formula" }],
      [{ formula: "=1+1" }],
    );
    // header row then data row; the cell should be neutralized to '=1+1

    expect(csv).toBe('"Formula"\n"\'=1+1"');
  });

  it("prefixes values starting with '+', '-', '@', and tab", () => {
    const csv = exportRows(
      [
        { id: "plus", header: "Plus" },
        { id: "minus", header: "Minus" },
        { id: "at", header: "At" },
        { id: "tab", header: "Tab" },
      ],
      [{ plus: "+1", minus: "-1", at: "@x", tab: "\tindented" }],
    );

    const dataLine = csv.split("\n")[1];
    expect(dataLine).toBe('"\'+1","\'-1","\'@x","\'\tindented"');
  });

  it("prefixes values starting with carriage return or line feed", () => {
    const csv = exportRows(
      [
        { id: "cr", header: "CR" },
        { id: "lf", header: "LF" },
      ],
      [{ cr: "\r=1+1", lf: "\n=1+1" }],
    );

    expect(csv).toBe('"CR","LF"\n"\'\r=1+1","\'\n=1+1"');
  });

  it("quotes a formula+delimiter cell after neutralization", () => {
    const csv = exportRows([{ id: "val", header: "Val" }], [{ val: "=a,b" }]);
    expect(csv).toBe(`"Val"\n"'=a,b"`);
  });

  it("quotes but does not formula-prefix a benign cell value", () => {
    const csv = exportRows(
      [{ id: "name", header: "Name" }],
      [{ name: "Acme Inc" }],
    );

    expect(csv).toBe('"Name"\n"Acme Inc"');
  });

  it("neutralizes a header that starts with '='", () => {
    const csv = exportRows(
      [{ id: "col", header: "=SUM(A1:A10)" }],
      [{ col: "safe" }],
    );

    const headerLine = csv.split("\n")[0];
    expect(headerLine).toBe('"\'=SUM(A1:A10)"');
  });
});
