import { doubtOf } from "@asym/lib/import/cells";
import { writeWorkbook } from "@asym/lib/xlsx";
import { z } from "zod";

import type { ImportReview } from "../../identity/tenant-guard";
import type { ImportMapping, ImportRecord } from "./import-records";
import {
  columnName,
  EXPIRED_ROW_WORDS,
  GROUP_WORDS,
  HELD_REVIEW_WORDS,
  leftOutOfDownload,
  problemWords,
} from "./import-words";
import { createReviewRecords, ROWS_AT_ONCE } from "./review-records";
import type { ReviewRow, RowsWanted } from "./review-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { identifier } from "./telemetry";
import type { ImportsOperationContext } from "./with-imports-operation";

const groups = ["needs_fixing", "left_out", "held"] as const;

const LONGEST_CELL = 32_767;
const COLUMNS_BESIDE_REASON = 16_383;
const LONGEST_HEADING_IN_REASON = 255;

const fitsCell = (value: string) =>
  value.length <= LONGEST_CELL && !/\p{Surrogate}/u.test(value);

const reasonOfGroup = ({
  expired,
  group,
  left_out_in_review: isReviewed,
}: ReviewRow) => {
  if (expired) {
    return EXPIRED_ROW_WORDS;
  }

  return isReviewed ? HELD_REVIEW_WORDS.leftOut : GROUP_WORDS[group];
};

function reasonFor(
  row: ReviewRow,
  headings: ReadonlyMap<number, string>,
  missing: readonly number[],
) {
  const headingOf = (column: number) => {
    const heading = headings.get(column);

    return heading === undefined || heading.length > LONGEST_HEADING_IN_REASON
      ? columnName(column)
      : heading;
  };

  const { group, problems } = row;
  const groupReason = reasonOfGroup(row);

  const reasons = new Set(
    missing.map((column) => leftOutOfDownload(headingOf(column))),
  );

  if (group !== "needs_fixing" || problems.length === 0) {
    reasons.add(groupReason);
  } else {
    for (const problem of [...problems].sort((a, b) => a.column - b.column)) {
      const heading = headingOf(problem.column);
      reasons.add(`${heading}: ${problemWords(problem, heading).happened}`);
    }
  }

  let written = "";

  for (const reason of reasons) {
    const next = written === "" ? reason : `${written} ${reason}`;

    if (next.length > LONGEST_CELL) {
      break;
    }

    written = next;
  }

  return written === "" ? groupReason : written;
}

const cellsOf = (row: ReviewRow) => row.file_cells ?? row.cells;

async function columnsBeyond(
  records: ReturnType<typeof createReviewRecords>,
  wanted: Pick<RowsWanted, "importId" | "planRevision">,
  selected: readonly (typeof groups)[number][],
  headings: ReadonlyMap<number, string>,
  check: () => Promise<Refused | undefined>,
  signal?: AbortSignal,
) {
  const beyond = new Set<number>();

  for (const group of selected) {
    let afterRow = 0;

    for (;;) {
      signal?.throwIfAborted();

      const refused = await check();

      if (refused) {
        return refused;
      }

      const page = await records.readRows({
        ...wanted,
        group,
        problem: "extra_cell",
        afterRow,
        limit: ROWS_AT_ONCE,
      });

      if (page.outcome === "refused") {
        return page;
      }

      for (const row of page.rows) {
        for (const { column } of cellsOf(row)) {
          if (!headings.has(column)) {
            beyond.add(column);
          }
        }
      }

      const last = page.rows.at(-1);

      if (last === undefined || page.rows.length < ROWS_AT_ONCE) {
        break;
      }

      if (last.row <= afterRow) {
        return refuse("changed_elsewhere");
      }

      afterRow = last.row;
    }
  }

  return [...beyond].sort((a, b) => a - b);
}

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
  hidden: ReadonlySet<number>,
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
  const { columns } = mapping;

  const headings = new Map(
    columns.map(({ column, header }) => [
      column,
      hidden.has(column) || !fitsCell(header) ? columnName(column) : header,
    ]),
  );

  const withheld = new Set(
    columns.flatMap(({ column, refused, found, rules }) =>
      hidden.has(column) || refused || (found && doubtOf(found, rules))
        ? [column]
        : [],
    ),
  );

  const more = await columnsBeyond(
    records,
    { importId, planRevision },
    selected.filter((group) => group !== "held"),
    headings,
    check,
    signal,
  );

  if ("outcome" in more) {
    return more;
  }

  const written = [...columns.map(({ column }) => column), ...more].slice(
    0,
    COLUMNS_BESIDE_REASON,
  );

  const isWritten = new Set(written);

  const fits = (column: number, value: string) =>
    isWritten.has(column) && fitsCell(value);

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

          const cells = cellsOf(item).filter(
            ({ column }) => !withheld.has(column),
          );

          const values = new Map(
            cells.flatMap(({ column, value }) =>
              fits(column, value) ? [[column, value] as const] : [],
            ),
          );

          const missing = cells.flatMap(({ column, value }) =>
            value === "" || fits(column, value) ? [] : [column],
          );

          yield [
            ...written.map((column) => values.get(column) ?? ""),
            reasonFor(item, headings, missing),
          ];
          remaining -= 1;
        }
      }

      const added = await records.readRows({
        importId,
        planRevision,
        group,
        afterRow,
        limit: 1,
      });

      if (added.outcome === "refused" || added.rows.length > 0) {
        throw new Error("changed_elsewhere");
      }
    }
  }

  const stream = writeWorkbook([
    {
      name: "Import rows",
      columns: [
        ...written.map((column) => ({
          header: headings.get(column) ?? columnName(column),
        })),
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
