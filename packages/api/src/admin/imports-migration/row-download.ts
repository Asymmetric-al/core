import { doubtOf } from "@asym/lib/import/cells";
import { writeWorkbook } from "@asym/lib/xlsx";
import { z } from "zod";

import type { ImportReview } from "../../identity/tenant-guard";
import { didNotComeIn } from "./import-records";
import type { Found } from "./import-commands";
import {
  columnName,
  EXPIRED_ROW_WORDS,
  FILE_REASONS,
  GROUP_WORDS,
  HELD_REVIEW_WORDS,
  leftOutOfDownload,
  OPEN_ROW_REASONS,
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

const reasonOfResult = (row: ReviewRow) => {
  if (row.group === "left_out" || row.group === "held") {
    return reasonOfGroup(row);
  }

  if (row.outcome_code !== null) {
    return FILE_REASONS[row.outcome_code];
  }

  return row.unsure ? OPEN_ROW_REASONS.unsure : OPEN_ROW_REASONS.stopped;
};

function reasonFor(
  row: ReviewRow,
  headings: ReadonlyMap<number, string>,
  missing: readonly number[],
  hasEnded: boolean,
) {
  const headingOf = (column: number) => {
    const heading = headings.get(column);

    return heading === undefined || heading.length > LONGEST_HEADING_IN_REASON
      ? columnName(column)
      : heading;
  };

  const { group, problems } = row;
  const groupReason = hasEnded ? reasonOfResult(row) : reasonOfGroup(row);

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

type Selected = Pick<RowsWanted, "group" | "outcome">;

interface Selection {
  readonly parts: readonly {
    readonly wanted: Selected;
    readonly rows: number;
  }[];
  readonly held: number;
}

function selectionIn(
  { import: record, mapping, outcomes, rows_kept: isKept }: Found,
  only: z.output<typeof downloadSchema>["group"],
  planRevision: number,
): Selection | Refused {
  const { plan } = record;

  if (
    record.kind !== "people_import" ||
    plan === undefined ||
    plan.revision !== planRevision
  ) {
    return refuse("changed_elsewhere");
  }

  if (only === "did_not_come_in") {
    if (record.endedAt === undefined) {
      return refuse("changed_elsewhere");
    }

    return mapping === null || !isKept
      ? refuse("rows_no_longer_kept")
      : {
          parts: [
            {
              wanted: { outcome: "did_not_come_in" },
              rows: didNotComeIn(outcomes).rows,
            },
          ],
          held: outcomes?.held ?? 0,
        };
  }

  if (mapping === null) {
    return refuse("changed_elsewhere");
  }

  const chosen = groups.filter((group) => !only || only === group);

  return {
    parts: chosen.map((group) => ({
      wanted: { group },
      rows: plan.groups[group],
    })),
    held: chosen.includes("held") ? plan.groups.held : 0,
  };
}

const cellsOf = (row: ReviewRow) => row.file_cells ?? row.cells;

export function downloadPages(
  review: ImportReview,
  { id: importId, tenantId, revision, broughtIn }: Found["import"],
  planRevision: number,
  check: () => Promise<Refused | undefined>,
  signal?: AbortSignal,
) {
  const records = createReviewRecords(review, tenantId);

  const readRows = async (wanted: RowsWanted) => {
    signal?.throwIfAborted();
    const refused = await check();

    if (refused) {
      return refused;
    }

    const page = await records.readRows(wanted);

    if (page.outcome === "refused") {
      return page;
    }

    return page.revision === revision && page.brought_in_count === broughtIn
      ? page
      : refuse("changed_elsewhere");
  };

  const verify = async () => {
    const answer = await readRows({
      importId,
      planRevision,
      afterRow: 0,
      limit: 1,
    });

    return answer.outcome === "refused" ? answer : undefined;
  };

  return { readRows, verify };
}

async function columnsBeyond(
  records: ReturnType<typeof downloadPages>,
  wanted: Pick<RowsWanted, "importId" | "planRevision">,
  selected: readonly Selected[],
  headings: ReadonlyMap<number, string>,
) {
  const beyond = new Set<number>();

  for (const chosen of selected) {
    let afterRow = 0;

    for (;;) {
      const page = await records.readRows({
        ...wanted,
        ...chosen,
        problem: "extra_cell",
        afterRow,
        limit: ROWS_AT_ONCE,
      });

      if (page.outcome === "refused") {
        return page;
      }

      if (page.complete === false) {
        return refuse("rows_no_longer_kept");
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
  group: z.enum([...groups, "did_not_come_in"]).optional(),
});

export function downloadLimit(count: number) {
  return count > 1_000_000 ? refuse("download_over_limit") : undefined;
}

function stopDownload({ code }: Refused): never {
  if (code === "access_refused") {
    throw new Error("access_refused");
  }

  throw new Error("changed_elsewhere");
}

export async function streamFileRows(
  review: ImportReview,
  opened: Found,
  request: z.output<typeof downloadSchema>,
  hidden: ReadonlySet<number>,
  audit: ImportsOperationContext["audit"],
  check: () => Promise<Refused | undefined>,
  signal?: AbortSignal,
) {
  const { import: record, mapping } = opened;
  const { id: importId } = record;
  const { planRevision, group: only } = request;
  const selection = selectionIn(opened, only, planRevision);

  if ("outcome" in selection) {
    return selection;
  }

  if (mapping === null) {
    return refuse("changed_elsewhere");
  }

  const { parts, held: heldCount } = selection;
  const rowCount = parts.reduce((sum, part) => sum + part.rows, 0);

  if (rowCount === 0) {
    return refuse("changed_elsewhere");
  }

  const over = downloadLimit(rowCount);

  if (over) {
    return over;
  }

  const records = downloadPages(review, record, planRevision, check, signal);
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
    parts.flatMap(({ wanted }) => (wanted.group === "held" ? [] : [wanted])),
    headings,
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
    for (const { wanted, rows: expected } of parts) {
      let remaining = expected;
      let afterRow = 0;

      while (remaining > 0) {
        const page = await records.readRows({
          importId,
          planRevision,
          ...wanted,
          afterRow,
          limit: ROWS_AT_ONCE,
        });

        if (page.outcome === "refused") {
          stopDownload(page);
        }

        if (!page.rows.length || page.rows.length > remaining) {
          throw new Error("changed_elsewhere");
        }

        for (const item of page.rows) {
          if (
            (wanted.group !== undefined && item.group !== wanted.group) ||
            item.row <= afterRow
          ) {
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
            reasonFor(item, headings, missing, only === "did_not_come_in"),
          ];
          remaining -= 1;
        }
      }

      const added = await records.readRows({
        importId,
        planRevision,
        ...wanted,
        afterRow,
        limit: 1,
      });

      if (added.outcome === "refused") {
        stopDownload(added);
      }

      if (added.rows.length > 0) {
        throw new Error("changed_elsewhere");
      }
    }

    const changed = await records.verify();

    if (changed) {
      stopDownload(changed);
    }
  }

  const refused = await records.verify();

  if (refused) {
    return refused;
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
      heldCount,
      planRevision,
    },
  });

  return { outcome: "download", stream } as const;
}
