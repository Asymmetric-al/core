import {
  buildTenantPrefix,
  withTenantAddress,
} from "@asym/auth/tenant-address";
import { withAppBasePath } from "@asym/database/app-base-path";
import { CSV_RECORD_SEPARATOR, CSV_UTF8_BOM, csvSafeCell } from "@asym/lib/csv";
import { writeWorkbook } from "@asym/lib/xlsx";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import type { FieldPolicySet } from "../../field-policies/reader";
import type { ImportReview } from "../../identity/tenant-guard";
import { resolveProjection } from "../../projection";
import { admits } from "../../projection/policy";
import { coreSurfaceOrigin } from "../../shared/core-surface-origin";
import type {
  AccessSubject,
  BudgetAnswer,
  ExportUse,
} from "./data-tools-access";
import { protectionAmong } from "./hold-rule";
import type { Found } from "./import-commands";
import type { ImportOwners } from "./import-owners";
import { LISTED_UNDER } from "./import-queries";
import { ROW_OUTCOMES } from "./import-records";
import type { RowOutcome } from "./import-records";
import {
  FILE_REASONS,
  OUTCOME_TITLES,
  RESULTS_FILE_WORDS,
} from "./import-words";
import { refusal } from "./outcome-codes";
import { isListed, readLinks, reviewPages } from "./record-sight";
import { RESULTS_RECORD } from "./results-record";
import { createReviewRecords } from "./review-records";
import type { ReviewRow, RowsWanted } from "./review-records";
import { downloadLimit } from "./row-download";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { identifier } from "./telemetry";
import type { ImportsOperationContext } from "./with-imports-operation";

const FORMS = ["xlsx", "csv"] as const;

export const resultsSchema = z.strictObject({
  importId: z.guid(),
  planRevision: z.int32().positive(),
  results: z.enum(ROW_OUTCOMES).optional(),
  form: z.enum(FORMS),
});

type ActiveAssignment = NonNullable<
  ImportsOperationContext["auth"]["assignment"]
>;

type ResultsWanted = z.output<typeof resultsSchema>;

interface Person {
  readonly id: string;
  readonly label: string;
}

interface ResultRow {
  readonly row: number;
  readonly outcome: RowOutcome;
  readonly code: ReviewRow["outcome_code"];
  readonly person: Person | undefined;
}

interface ResultsPage {
  readonly outcome: "found";
  readonly read: number;
  readonly rows: readonly ResultRow[];
}

type Results = AsyncGenerator<ResultsPage | Refused, void>;

export interface ResultsExport {
  readonly assignment: ActiveAssignment;
  readonly audit: ImportsOperationContext["audit"];
  readonly policies: () => Promise<FieldPolicySet>;
}

interface ResultsPorts extends ResultsExport {
  readonly review: ImportReview;
  readonly owners: ImportOwners;
  readonly viewer: AccessSubject;
  readonly check: () => Promise<Refused | undefined>;
  readonly charge: (use: ExportUse) => Promise<BudgetAnswer | undefined>;
  readonly signal?: AbortSignal | undefined;
}

const PERSON_OF: Readonly<
  Record<RowOutcome, "added_record_id" | "record_id" | null>
> = {
  added: "added_record_id",
  not_added: null,
  filled_in: "record_id",
  not_filled_in: "record_id",
  kept: "record_id",
};

async function resultRows(
  { owners, viewer }: Pick<ResultsPorts, "owners" | "viewer">,
  outcome: RowOutcome,
  listed: readonly ReviewRow[],
): Promise<readonly ResultRow[]> {
  const key = PERSON_OF[outcome];

  const shownAs = (
    { row, outcome_code: code }: ReviewRow,
    person?: Person,
  ): ResultRow => ({ row, outcome, code, person });

  if (key === null) {
    return listed.map((row) => shownAs(row));
  }

  const ids = new Set(listed.flatMap((row) => row[key] ?? []));

  const { isProtected, sights } = await protectionAmong(owners, viewer, [
    ...ids,
  ]);

  return listed.flatMap((row) => {
    const id = row[key];
    const sight = id === null ? undefined : sights.get(id);

    return id === null ||
      isProtected(id) ||
      sight?.sight !== "seen" ||
      sight.restricted !== false
      ? []
      : [shownAs(row, { id, label: sight.label })];
  });
}

async function* readResults(
  ports: ResultsPorts,
  { import: { id: importId, revision, tenantId } }: Found,
  planRevision: number,
  outcome: RowOutcome,
): Results {
  const { check, owners, review, signal, viewer } = ports;
  const records = createReviewRecords(review, tenantId);

  const readRows = async (wanted: RowsWanted) => {
    signal?.throwIfAborted();

    return (await check()) ?? (await records.readRows(wanted));
  };

  const pages = reviewPages({ readRows }, owners, viewer, {
    importId,
    planRevision,
    ...LISTED_UNDER[outcome],
    afterRow: 0,
  });

  for await (const page of pages) {
    if (page.outcome === "refused") {
      yield page;

      return;
    }

    if (page.revision !== revision) {
      yield refuse("changed_elsewhere");

      return;
    }

    const listed = page.rows.filter((row) => isListed(row, page.sights));

    yield {
      outcome: "found",
      read: page.rows.length,
      rows: await resultRows(ports, outcome, listed),
    };
  }
}

async function countResults(
  lists: readonly { readonly results: Results; readonly rows: number }[],
) {
  const kept = new Set<number>();
  let people = 0;

  for (const { results, rows: expected } of lists) {
    let read = 0;

    for await (const page of results) {
      if (page.outcome === "refused") {
        return page;
      }

      read += page.read;

      for (const { row, person } of page.rows) {
        kept.add(row);
        people += person === undefined ? 0 : 1;
      }

      const over = downloadLimit(kept.size);

      if (over) {
        return over;
      }
    }

    if (read !== expected) {
      return refuse("rows_no_longer_kept");
    }
  }

  return { outcome: "counted", kept, people } as const;
}

const COLUMNS = [
  { field: "file_row", header: RESULTS_FILE_WORDS.row, width: 10 },
  { field: "row_result", header: RESULTS_FILE_WORDS.result, width: 30 },
  { field: "row_details", header: RESULTS_FILE_WORDS.details, width: 60 },
  { field: "person_name", header: RESULTS_FILE_WORDS.person, width: 30 },
  { field: "person_link", header: RESULTS_FILE_WORDS.link, width: 60 },
] as const;

type Column = (typeof COLUMNS)[number];

function detailsOf({ code, outcome }: ResultRow): string {
  if (code === null) {
    return "";
  }

  return outcome === "not_added" || outcome === "not_filled_in"
    ? FILE_REASONS[code]
    : RESULTS_FILE_WORDS.notComplete;
}

function exportPolicy(
  assignment: ActiveAssignment,
  policies: FieldPolicySet,
  importId: string,
  importRevision: number,
  offered: readonly Column[],
) {
  const { surface, recordType } = RESULTS_RECORD;
  const { assignmentId, revision, tenantId, userId } = assignment;
  const fields = offered.map(({ field }) => field);

  const context = {
    contextRef: assignmentId,
    contextRevision: revision,
    purpose: "imports.results.export",
    operation: "bulk_export",
    surface,
    recordType,
  } as const;

  const ceiling = {
    ...context,
    readableFields: fields,
    exportableFields: fields,
  };

  const columns = offered.filter(({ field }) =>
    admits(policies, field, { binding: context, ceiling }),
  );

  const current = {
    contextRevision: revision,
    sourceRevision: String(importRevision),
  };

  const none = { kind: "not_applicable" } as const;

  const cellsOf = (values: Readonly<Record<Column["field"], string>>) => {
    const recordId = `${importId}:${values.file_row}`;

    const binding = {
      ...context,
      ...current,
      principalId: userId,
      tenantId,
      recordId,
      sourceRef: `${tenantId}:${recordId}`,
    } as const;

    const resolved = resolveProjection({
      surface,
      recordType,
      policies,
      row: { id: recordId, tenant_id: tenantId, ...values },
      auth: {
        kind: "human",
        binding,
        current,
        assignment: {
          id: assignmentId,
          revision,
          currentRevision: revision,
          principalId: userId,
          tenantId,
        },
        ceiling,
        legalEntities: { revision, currentRevision: revision, ids: [] },
      },
      scope: {
        binding,
        legalEntity: none,
        ownership: none,
        relationship: none,
        anonymity: none,
        flags: none,
        state: none,
        predicates: [],
      },
    });

    if (resolved.kind !== "allowed") {
      throw refusal("access_refused");
    }

    const { projection } = resolved;

    return columns.map(({ field }) => projection[field] ?? "");
  };

  return { columns, cellsOf };
}

function personAddresses(
  { owners, viewer, assignment }: ResultsPorts,
  origin = coreSurfaceOrigin("admin"),
) {
  const { personLinks } = owners;

  if (origin === null || personLinks === undefined) {
    return null;
  }

  const prefix = buildTenantPrefix(
    assignment.tenantId,
    assignment.staffRole ?? null,
  );

  return async (
    rows: readonly ResultRow[],
  ): Promise<ReadonlyMap<string, string>> => {
    const ids = [...new Set(rows.flatMap(({ person }) => person?.id ?? []))];

    const links =
      ids.length === 0
        ? []
        : await readLinks(
            ids,
            async (asked) => await personLinks(viewer, asked),
          );

    return new Map(
      links.flatMap((link, index) => {
        const id = ids[index];

        return id === undefined || link.sight === "hidden"
          ? []
          : [
              [
                id,
                `${origin}${withAppBasePath(withTenantAddress(prefix, link.path))}`,
              ] as const,
            ];
      }),
    );
  };
}

const CHUNK_LENGTH = 65_536;

async function* csvLines(
  header: readonly string[],
  rows: AsyncIterable<readonly string[]>,
) {
  const lineOf = (cells: readonly string[]) =>
    cells.map(csvSafeCell).join(",") + CSV_RECORD_SEPARATOR;

  let pending = CSV_UTF8_BOM + lineOf(header);

  for await (const row of rows) {
    pending += lineOf(row);

    if (pending.length >= CHUNK_LENGTH) {
      yield pending;
      pending = "";
    }
  }

  yield pending;
}

function writeCsv(
  header: readonly string[],
  rows: AsyncIterable<readonly string[]>,
): ReadableStream<Uint8Array<ArrayBuffer>> {
  const encoder = new TextEncoder();
  const lines = csvLines(header, rows);

  return new ReadableStream(
    {
      async pull(controller) {
        const next = await lines.next();

        if (next.done === true) {
          controller.close();
        } else {
          controller.enqueue(encoder.encode(next.value));
        }
      },
      async cancel() {
        await lines.return();
      },
    },
    { highWaterMark: 0 },
  );
}

const write = (
  form: ResultsWanted["form"],
  columns: readonly Column[],
  rows: AsyncIterable<readonly string[]>,
) =>
  form === "csv"
    ? writeCsv(
        columns.map(({ header }) => header),
        rows,
      )
    : writeWorkbook([{ name: RESULTS_FILE_WORDS.sheet, columns, rows }]);

const NOT_CHARGED = {
  step_up: "identity_check_needed",
  denied: "export_limit_reached",
} as const satisfies Partial<Record<BudgetAnswer, Refused["code"]>>;

export async function streamResults(
  ports: ResultsPorts,
  found: Found,
  { planRevision, results: only, form }: ResultsWanted,
) {
  const { import: record, outcomes, people_saved, rows_kept } = found;
  const { assignment, audit, charge, policies, viewer } = ports;

  if (
    record.kind !== "people_import" ||
    record.endedAt === undefined ||
    record.plan?.revision !== planRevision
  ) {
    return refuse("changed_elsewhere");
  }

  if (!rows_kept) {
    return refuse("rows_no_longer_kept");
  }

  if (!people_saved) {
    return refuse("no_results_to_download");
  }

  const addressesOf = personAddresses(ports);

  const { columns, cellsOf } = exportPolicy(
    assignment,
    await policies(),
    record.id,
    record.revision,
    COLUMNS.filter(
      ({ field }) => field !== "person_link" || addressesOf !== null,
    ),
  );

  if (columns.length === 0) {
    return refuse("unexpected_failure");
  }

  const chosen = ROW_OUTCOMES.filter(
    (outcome) => only === undefined || only === outcome,
  );

  const readList = (outcome: RowOutcome) =>
    readResults(ports, found, planRevision, outcome);

  const counted = await countResults(
    chosen.map((outcome) => ({
      results: readList(outcome),
      rows: outcomes?.[outcome] ?? 0,
    })),
  );

  if (counted.outcome === "refused") {
    return counted;
  }

  const { kept, people } = counted;
  const rowCount = kept.size;

  if (rowCount === 0) {
    return refuse("no_results_to_download");
  }

  async function* rows() {
    for (const outcome of chosen) {
      for await (const page of readList(outcome)) {
        if (page.outcome === "refused") {
          throw refusal(page.code);
        }

        const addresses = await addressesOf?.(page.rows);

        for (const item of page.rows) {
          if (!kept.delete(item.row)) {
            throw refusal("changed_elsewhere");
          }

          const { person } = item;

          yield cellsOf({
            file_row: String(item.row),
            row_result: OUTCOME_TITLES[outcome],
            row_details: detailsOf(item),
            person_name: person?.label ?? "",
            person_link:
              person === undefined ? "" : (addresses?.get(person.id) ?? ""),
          });
        }
      }
    }

    if (kept.size > 0) {
      throw refusal("changed_elsewhere");
    }
  }

  const stream = write(form, columns, rows());
  const importId = identifier(record.id);
  const operationId = identifier(randomUUID());

  const answer = await charge({
    ...viewer,
    about: { importId, operationId },
    people,
  });

  if (answer !== "within") {
    return refuse(
      answer === undefined ? "temporarily_unavailable" : NOT_CHARGED[answer],
    );
  }

  await audit.record({
    action: "import_results_downloaded",
    resource: "import",
    resourceId: importId,
    facts: { rowCount, planRevision, requestId: operationId },
  });

  return { outcome: "download", stream, form } as const;
}
