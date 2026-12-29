import type { Json } from "@asym/database/types";
import { doubtOf, holdsIdentifier } from "@asym/lib/import/cells";
import { importProfiles } from "@asym/lib/import/profiles";
import { z } from "zod";

import type { ImportReview } from "../../identity/tenant-guard";
import { answered, PROBLEM_CODES, savedSchema } from "./import-records";
import type { ImportMapping, ImportRecord, Saved } from "./import-records";
import { createReviewRecords, ROWS_AT_ONCE } from "./review-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";

const number = z.int32().positive();

const maxSourceBytes =
  importProfiles.current("staff-import").bounds.maxCellBytes;

const original = z
  .string()
  .refine((value) => Buffer.byteLength(value) <= maxSourceBytes)
  .refine(
    (value) =>
      !/[\0\p{Surrogate}]/u.test(value) && holdsIdentifier(value) === undefined,
  );

const text = original.max(32_767);

const target = {
  operationId: z.guid(),
  importId: z.guid(),
  planRevision: number,
  expectedRevision: number,
};

export const editRowsSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...target,
    action: z.literal("fix"),
    row: number,
    column: number,
    seen: original,
    value: text,
  }),
  z.strictObject({
    ...target,
    action: z.literal("replace"),
    column: number,
    find: text.refine((value) => value.length > 0),
    replacement: text,
    matchCase: z.boolean(),
    whole: z.boolean(),
    preview: z.boolean(),
  }),
  z.strictObject({ ...target, action: z.literal("exclude"), row: number }),
  z.strictObject({
    ...target,
    action: z.literal("excludeGroup"),
    problem: z.enum(PROBLEM_CODES),
    column: number,
  }),
  z.strictObject({ ...target, action: z.literal("restore"), row: number }),
  z.strictObject({
    ...target,
    action: z.literal("undo"),
    undoOperationId: z.guid(),
  }),
]);

type Request = z.output<typeof editRowsSchema>;

type Replace = Extract<Request, { action: "replace" }>;

export type EditResult =
  | (Saved & {
      readonly changed: number;
      readonly overBudget?: boolean;
      readonly operationRevision?: number;
    })
  | (Refused & { readonly present?: { readonly changedAt: string } });

const stale = (record: ImportRecord): EditResult => ({
  ...refuse("changed_elsewhere"),
  ...(record.updatedAt && { present: { changedAt: record.updatedAt } }),
});

const allowed = (mapping: ImportMapping | null, column: number) =>
  mapping?.columns.some(
    (item) =>
      item.column === column &&
      item.field !== null &&
      item.refused === undefined &&
      (item.found === undefined ||
        doubtOf(item.found, item.rules) === undefined),
  ) === true;

const maximumBytes = 8_388_608;

function substitute(
  seen: string,
  pattern: RegExp,
  { replacement, whole }: Replace,
) {
  let after = 0;
  const parts: string[] = [];
  let length = seen.length;

  for (const match of seen.matchAll(pattern)) {
    const part = match[0];

    if (whole && part.length !== seen.length) {
      return seen;
    }

    length += replacement.length - part.length;

    if (length > 32_767 && replacement.length > part.length) {
      return null;
    }

    parts.push(seen.slice(after, match.index), replacement);
    after = match.index + part.length;
  }

  parts.push(seen.slice(after));

  return parts.join("");
}

type CheckPrepare = () => Promise<Refused | undefined>;

async function replacements(
  review: ImportReview,
  record: ImportRecord,
  request: Replace,
  checkPrepare: CheckPrepare,
  signal?: AbortSignal,
) {
  const { find, matchCase, column, importId, planRevision } = request;
  const literal = find.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(literal, matchCase ? "gu" : "giu");
  const records = createReviewRecords(review, record.tenantId);
  const cells: Json[] = [];
  let afterRow = 0;
  let bytes = 2;
  let changed = 0;

  for (;;) {
    signal?.throwIfAborted();

    const refused = await checkPrepare();

    if (refused) {
      return refused;
    }

    const page = await records.readRows({
      importId,
      planRevision,
      group: "needs_fixing",
      afterRow,
      limit: ROWS_AT_ONCE,
    });

    if (page.outcome === "refused") {
      return page;
    }

    if (
      page.confirmed ||
      (page.revision !== undefined &&
        page.revision !== request.expectedRevision)
    ) {
      return stale(record);
    }

    for (const row of page.rows) {
      afterRow = row.row;

      if (!row.problems.some((problem) => problem.column === column)) {
        continue;
      }

      const seen = row.fixable?.find((cell) => cell.column === column)?.value;

      if (seen === undefined) {
        continue;
      }

      const value = substitute(seen, pattern, request);

      if (value === null) {
        return refuse("file_over_limits");
      }

      if (seen === value) {
        continue;
      }

      if (!original.safeParse(seen).success || !text.safeParse(value).success) {
        return refuse("request_refused");
      }

      changed += 1;
      const cell = { row: row.row, column, seen, value };
      bytes += Buffer.byteLength(JSON.stringify(cell)) + (changed > 1 ? 1 : 0);

      if (!request.preview && bytes > maximumBytes) {
        return refuse("file_over_limits");
      }

      if (!request.preview) {
        cells.push(cell);
      }
    }

    if (page.rows.length < ROWS_AT_ONCE) {
      return { cells, changed, overBudget: bytes > maximumBytes };
    }
  }
}

const resultSchema = savedSchema.extend({
  changed: number,
  operationRevision: number,
});

const conflict = z.object({
  outcome: z.literal("changed_elsewhere"),
  changed_at: z.iso.datetime({ offset: true }),
});

export async function editProblemRows(
  review: ImportReview,
  record: ImportRecord,
  mapping: ImportMapping | null,
  request: Request,
  closedColumns: () => Promise<ReadonlySet<number>>,
  checkPrepare: CheckPrepare,
  signal?: AbortSignal,
): Promise<EditResult> {
  const { action, operationId, planRevision, expectedRevision, importId } =
    request;

  if (record.kind !== "people_import") {
    return refuse("request_refused");
  }

  if (action === "fix" || action === "replace") {
    if (!allowed(mapping, request.column)) {
      return refuse("request_refused");
    }

    if ((await closedColumns()).has(request.column)) {
      return refuse("access_refused");
    }
  }

  let changes: Json;

  if (
    action === "replace" &&
    (record.revision !== expectedRevision ||
      record.plan?.revision !== planRevision ||
      record.confirmed)
  ) {
    if (request.preview) {
      return stale(record);
    }

    changes = [];
  } else if (action === "replace") {
    const result = await replacements(
      review,
      record,
      request,
      checkPrepare,
      signal,
    );

    signal?.throwIfAborted();
    const denied = await checkPrepare();

    if (denied) {
      return denied;
    }

    if ("outcome" in result) {
      return result;
    }

    if (request.preview || result.changed === 0) {
      return {
        outcome: "existing",
        import: record,
        changed: result.changed,
        ...(result.overBudget && { overBudget: true }),
      };
    }

    changes = result.cells;
  } else if (action === "fix") {
    const { row, column, seen, value } = request;

    if (seen === value) {
      return refuse("request_refused");
    }

    changes = [{ row, column, seen, value }];
  } else if (action === "excludeGroup") {
    changes = { column: request.column, problem: request.problem };
  } else if (action === "undo") {
    changes = {
      undoOperationId: request.undoOperationId,
      closed: [...(await closedColumns())],
    };
  } else {
    changes = { row: request.row };
  }

  signal?.throwIfAborted();

  const denied = await checkPrepare();

  if (denied) {
    return denied;
  }

  signal?.throwIfAborted();

  const reply = await review.editRows({
    p_import_id: importId,
    p_operation_id: operationId,
    p_plan_revision: planRevision,
    p_expected_revision: expectedRevision,
    p_action: action,
    p_changes:
      action === "replace"
        ? { request: { ...request }, cells: changes }
        : changes,
  });

  const changed = conflict.safeParse(reply.data);

  if (changed.success) {
    return {
      ...refuse("changed_elsewhere"),
      present: { changedAt: changed.data.changed_at },
    };
  }

  const result = answered(resultSchema, reply);

  return result.outcome === "refused" ||
    (result.operationRevision === expectedRevision + 1 &&
      result.import.id === record.id &&
      result.import.tenantId === record.tenantId)
    ? result
    : refuse("unexpected_failure");
}
