import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { assert } from "vitest";

import { exportToCSV } from "../../../../packages/ui/components/shadcn/data-table/utils/export";
import {
  dataTableFeatures,
  useTable,
} from "../../../../packages/ui/components/shadcn/data-table/tanstack";

export function exportRows(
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
