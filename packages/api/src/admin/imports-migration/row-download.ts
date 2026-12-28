import { writeWorkbook } from "@asym/lib/xlsx";
import { z } from "zod";

import type { ImportReview } from "../../identity/tenant-guard";
import type { ImportMapping, ImportRecord } from "./import-records";
import { createReviewRecords, ROWS_AT_ONCE } from "./review-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { identifier } from "./telemetry";
import type { ImportsOperationContext } from "./with-imports-operation";

const groups = ["needs_fixing", "left_out", "held"] as const;

const reasons = {
  needs_fixing: "Needs fixing",
  left_out: "Left out",
  held: "Held for review",
};

export const downloadSchema = z.strictObject({
  importId: z.guid(),
  planRevision: z.int32().positive(),
  group: z.enum(groups).optional(),
});

export function downloadLimit(count: number) {
  return count > 1_000_000 ? refuse("download_over_limit") : undefined;
}

export async function streamFileRows(
  review: ImportReview,
  record: ImportRecord,
  mapping: ImportMapping | null,
  request: z.output<typeof downloadSchema>,
  audit: ImportsOperationContext["audit"],
  check: () => Promise<Refused | undefined>,
  signal?: AbortSignal,
) {
  const { plan, id: importId, revision } = record;
  const { planRevision, group: only } = request;

  if (
    record.kind !== "people_import" ||
    !plan ||
    plan.revision !== planRevision ||
    !mapping
  ) {
    return refuse("changed_elsewhere");
  }

  const selected = groups.filter((group) => !only || only === group);
  const rowCount = selected.reduce((sum, group) => sum + plan.groups[group], 0);
  const over = downloadLimit(rowCount);

  if (over) {
    return over;
  }

  const records = createReviewRecords(review, record.tenantId);
  const columns = mapping.columns;

  async function* rows() {
    for (const group of selected) {
      let remaining = plan?.groups[group] ?? 0;
      let afterRow = 0;

      while (remaining > 0) {
        signal?.throwIfAborted();

        if (await check()) {
          throw new Error("access_refused");
        }

        const page = await records.readRows({
          importId,
          planRevision,
          group,
          afterRow,
          limit: ROWS_AT_ONCE,
        });

        if (
          page.outcome === "refused" ||
          page.revision !== revision ||
          !page.rows.length ||
          page.rows.length > remaining
        ) {
          throw new Error("changed_elsewhere");
        }

        for (const item of page.rows) {
          if (item.group !== group || item.row <= afterRow) {
            throw new Error("changed_elsewhere");
          }

          afterRow = item.row;

          const values = new Map(
            (item.file_cells ?? item.cells).map((cell) => [
              cell.column,
              cell.value,
            ]),
          );

          yield [
            ...columns.map(({ column, refused, found }) =>
              refused || found?.doubt ? "" : (values.get(column) ?? ""),
            ),
            reasons[group],
          ];
          remaining -= 1;
        }
      }
    }
  }

  const stream = writeWorkbook([
    {
      name: "Import rows",
      columns: [
        ...columns.map(({ header }) => ({ header })),
        { header: "Reason" },
      ],
      rows: rows(),
    },
  ]);

  await audit.record({
    action: "import_rows_downloaded",
    resource: "import",
    resourceId: identifier(importId),
    facts: {
      rowCount,
      heldCount: selected.includes("held") ? plan.groups.held : 0,
      planRevision,
    },
  });

  return { outcome: "download", stream } as const;
}
