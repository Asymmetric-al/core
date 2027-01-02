import { z } from "zod";

import type { ImportReversal } from "../../identity/tenant-guard";
import { answered, nextRequest, ownAnswer } from "./import-records";
import type { EditTarget } from "./import-records";
import { REVERSAL_STATES, reversalCounts } from "./reversal-answers";
import type { ReversalCounts } from "./reversal-answers";
import { REVERSAL_REASONS } from "./reversal-families";
import { RECORD_FAMILIES, REVERSAL_BUCKETS } from "./reversal-groups";
import type { RecordFamily, ReversalBucket } from "./reversal-groups";
import { DONE_CODES, SCHEDULES } from "./reversal-run-words";
import {
  CLOSED_CODES,
  REVERSAL_ACTIONS,
  REVERSAL_TARGETS,
} from "./reversal-words";

const attempt = {
  tenant_id: z.guid(),
  reversal_id: z.guid(),
  version: z.int().positive(),
};

const preparedSchema = z.discriminatedUnion("outcome", [
  z.object({
    ...attempt,
    outcome: z.literal("preparing"),
    request_id: z.guid(),
  }),
  z.object({
    ...attempt,
    outcome: z.enum(["joined", "existing"]),
    state: z.enum(REVERSAL_STATES),
  }),
]);

const repeated = z.object({ ...attempt, outcome: z.literal("existing") });

const began = {
  ...attempt,
  generation: z.int().min(2),
  request_id: z.guid(),
};

const confirmedSchema = z.discriminatedUnion("outcome", [
  repeated,
  z.object({ ...began, outcome: z.literal("recorded") }),
]);

const resumedSchema = z.discriminatedUnion("outcome", [
  repeated,
  z.object({ ...began, outcome: z.literal("resumed") }),
]);

const stoppedSchema = z.object({
  ...attempt,
  outcome: z.enum(["stopped", "existing"]),
  request: nextRequest,
});

const reversalsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
});

const count = z.int().nonnegative();
const closedCode = z.enum(CLOSED_CODES).nullable();

const storedReversal = z.object({
  import_id: z.guid(),
  reversal_id: z.guid(),
  state: z.enum(REVERSAL_STATES),
  version: z.int().positive(),
  stop_version: z.int().positive().nullable(),
  expires_at: z.string().nullable(),
  abandon_code: closedCode,
  closed: closedCode,
  cause: z.string().nullable(),
  acting_user: z.guid(),
  acting_user_name: z.string().nullable(),
  examined: count,
  applied: count,
  skipped: count,
  schedule: z.enum(SCHEDULES).nullable(),
  blocker: z.string().nullable(),
  counts: z.object(reversalCounts.shape).nullable(),
  final_counts: z
    .object({
      restored: count,
      removed: count,
      person_archived: count,
      household_archived: count,
      trashed: count,
      revised: count,
      skipped: count,
    })
    .nullable(),
  steps: z.array(
    z.object({
      step: z.string(),
      at: z.string(),
      cause: z.string().nullable().default(null),
      actor_id: z.guid(),
      actor_name: z.string().nullable().default(null),
      actor_left: z.boolean().default(false),
    }),
  ),
});

export type StoredReversal = z.output<typeof storedReversal>;

const reversedImport = z.object({
  import_id: z.guid(),
  revision: z.int().positive(),
  kind: z.string(),
  deadline: z.string().nullable(),
  still_writes: z.boolean().nullable(),
});

export type ReversedImport = z.output<typeof reversedImport>;

const summariesSchema = reversalsSchema.extend({
  time_zone: z.string(),
  imports: z.array(reversedImport),
  reversals: z.array(storedReversal),
});

const storedItem = z.object({
  page_key: z.guid(),
  bucket: z.enum(REVERSAL_BUCKETS),
  family: z.enum(RECORD_FAMILIES),
  reason: z.enum([...REVERSAL_REASONS]),
  action: z.enum(REVERSAL_ACTIONS).nullable(),
  empties: z.boolean(),
  target: z.enum(REVERSAL_TARGETS).nullable(),
  record_id: z.guid().nullable(),
  field_key: z.string().nullable(),
  item_id: z.guid().nullable(),
  parent_id: z.guid().nullable(),
  outcome_code: z.enum([...DONE_CODES, ...REVERSAL_REASONS]).optional(),
});

export type StoredItem = z.output<typeof storedItem>;

const itemsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  confirmed: z.boolean(),
  next: z.guid().nullable(),
  items: z.array(storedItem),
});

export interface ItemsWanted {
  readonly importId: string;
  readonly reversalId: string;
  readonly version: number;
  readonly bucket: ReversalBucket | null;
  readonly family: RecordFamily | null;
  readonly reason: string | null;
}

export interface ReversalEdit {
  readonly importId: string;
  readonly operationId: string;
  readonly reversalId: string;
  readonly expectedVersion: number;
  readonly expectedImportRevision: number;
}

export interface ConfirmEdit extends ReversalEdit {
  readonly counts: ReversalCounts;
}

const editArgs = (edit: ReversalEdit) => ({
  p_operation_id: edit.operationId,
  p_import_id: edit.importId,
  p_reversal_id: edit.reversalId,
  p_expected_version: edit.expectedVersion,
  p_expected_import_revision: edit.expectedImportRevision,
});

export function createReversalRecords(
  reversal: ImportReversal,
  tenantId: string,
) {
  const own = ownAnswer(tenantId);

  return {
    find: async (importId: string) =>
      own(
        answered(
          reversalsSchema,
          await reversal.read({ p_import_ids: [importId] }),
        ),
      ),

    read: async (importIds: readonly string[]) =>
      own(
        answered(
          summariesSchema,
          await reversal.read({ p_import_ids: [...importIds] }),
        ),
      ),

    readItems: async (
      { importId, reversalId, version, bucket, family, reason }: ItemsWanted,
      after: string | null,
      limit: number,
    ) =>
      own(
        answered(
          itemsSchema,
          await reversal.readItems({
            p_import_id: importId,
            p_reversal_id: reversalId,
            p_version: version,
            p_bucket: bucket,
            p_family: family,
            p_reason: reason,
            p_after_page_key: after,
            p_limit: limit,
          }),
        ),
      ),

    prepare: async ({ importId, operationId, expectedRevision }: EditTarget) =>
      own(
        answered(
          preparedSchema,
          await reversal.prepare({
            p_operation_id: operationId,
            p_import_id: importId,
            p_expected_revision: expectedRevision,
          }),
        ),
      ),

    confirm: async ({ counts, ...edit }: ConfirmEdit) =>
      own(
        answered(
          confirmedSchema,
          await reversal.confirm({ ...editArgs(edit), p_counts: counts }),
        ),
      ),

    stop: async (edit: ReversalEdit) =>
      own(answered(stoppedSchema, await reversal.stop(editArgs(edit)))),

    resume: async (edit: ReversalEdit) =>
      own(answered(resumedSchema, await reversal.resume(editArgs(edit)))),
  };
}

export type ReversalRecords = ReturnType<typeof createReversalRecords>;
