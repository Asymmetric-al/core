import { z } from "zod";

import {
  NOT_FOUND,
  isRefused,
  recordSchema,
  text,
  writtenOf,
} from "../expenses/claim-operations";
import { missingRow } from "../support-assignment-rows";
import {
  HOLD_REFERENCE_LIMIT,
  PERIOD_REASON_LIMIT,
  fieldRecordListSchema,
  fieldRecordsSchema,
  heldFamilySchema,
  holdBasisSchema,
  holdPlacedSchema,
  holdReleaseReasonSchema,
  holdReleasedSchema,
  periodSavedSchema,
  recordCauseSchema,
  resultsRecordedSchema,
  withheldCauseSchema,
} from "./answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  NotFound,
  NotWritten,
  Unavailable,
} from "../expenses/claim-operations";
import type { FieldRecordList, FieldRecords } from "./answer";

const INVALID = { outcome: "invalid" } as const;

const entity = { legalEntityId: z.guid() };

const purposeSchema = z.string().regex(/^[a-z][a-z_]{1,39}$/u);

const listSchema = z.strictObject({
  ...entity,
  purpose: purposeSchema,
  cause: z.union([recordCauseSchema, withheldCauseSchema]).optional(),
  before: z.string().min(1).max(200).optional(),
});

const periodScopeSchema = z.strictObject({
  ...entity,
  schedule: z.string().regex(/^[a-z_]+\.[A-Z]{2}(?:\.[a-z_]+)?$/u),
});

const periodSchema = z.strictObject({
  scheduleVersion: z.int().positive(),
  expectedVersion: z.int().nonnegative(),
  length: z.int().positive(),
  reason: text(PERIOD_REASON_LIMIT),
  commandId: z.guid(),
});

const holdScopeSchema = z.strictObject({
  ...entity,
  supportAssignmentId: z.guid().nullable(),
});

const holdSchema = z.strictObject({
  family: heldFamilySchema.nullable(),
  basis: holdBasisSchema,
  reference: text(HOLD_REFERENCE_LIMIT),
  reviewOn: z.iso.date(),
  commandId: z.guid(),
});

const releaseScopeSchema = z.strictObject({ ...entity, holdId: z.guid() });

const releaseSchema = z.strictObject({
  reason: holdReleaseReasonSchema,
  commandId: z.guid(),
});

const resultsScopeSchema = z.strictObject({
  ...entity,
  purpose: purposeSchema,
});

const resultsSchema = z.strictObject({
  reviewedSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  commandId: z.guid(),
});

const conflictRow = z.object({ outcome: z.literal("semantic_conflict") });

const staleRow = z.object({ outcome: z.literal("stale") });

const periodRow = z.union([
  periodSavedSchema,
  missingRow,
  conflictRow,
  staleRow,
]);

const holdRow = z.union([holdPlacedSchema, missingRow, conflictRow]);

const releaseRow = z.union([
  holdReleasedSchema,
  missingRow,
  conflictRow,
  z.object({ outcome: z.literal("already_released") }),
]);

const resultsRow = z.union([
  resultsRecordedSchema,
  missingRow,
  conflictRow,
  staleRow,
]);

export type FieldRecordsResult = FieldRecords | NotFound | Unavailable;

export type FieldRecordListResult = FieldRecordList | NotFound | Unavailable;

export type FieldRecordsPeriodResult =
  | Readonly<z.infer<typeof periodRow>>
  | NotWritten;

export type FieldRecordsHoldResult =
  | Readonly<z.infer<typeof holdRow>>
  | NotWritten;

export type FieldRecordsReleaseResult =
  | Readonly<z.infer<typeof releaseRow>>
  | NotWritten;

export type FieldRecordResultsResult =
  | Readonly<z.infer<typeof resultsRow>>
  | NotWritten;

type Answer = Parameters<typeof writtenOf>[0];

function readOf<Row>(
  { data, error }: Answer,
  rows: z.ZodType<Row>,
): Row | NotFound | Unavailable {
  if (error) {
    return isRefused(error)
      ? NOT_FOUND
      : { outcome: "unavailable", cause: error };
  }

  if (missingRow.safeParse(data).success) {
    return NOT_FOUND;
  }

  const row = rows.safeParse(data);

  return row.success ? row.data : { outcome: "unavailable", cause: row.error };
}

const writeOf = <Row>(answer: Answer, rows: z.ZodType<Row>) =>
  answer.error?.code === "22023" ? INVALID : writtenOf(answer, rows);

function requestOf<Scope extends z.ZodObject, Command extends z.ZodObject>(
  input: Json,
  scopeSchema: Scope,
  commandSchema: Command,
) {
  const body = recordSchema.safeParse(input);

  if (!body.success) {
    return INVALID;
  }

  const entries = Object.entries(body.data);

  const ofCommand = ([name]: [string, unknown]) =>
    Object.hasOwn(commandSchema.shape, name);

  const scope = scopeSchema.safeParse(
    Object.fromEntries(entries.filter((entry) => !ofCommand(entry))),
  );

  if (!scope.success) {
    return NOT_FOUND;
  }

  const command = commandSchema.safeParse(
    Object.fromEntries(entries.filter(ofCommand)),
  );

  return command.success
    ? ({ outcome: "valid", ...scope.data, ...command.data } as const)
    : INVALID;
}

export function fieldRecordsOperations(
  context: { readonly tenantId: string; readonly correlationId: string },
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async readFieldRecords(): Promise<FieldRecordsResult> {
      return readOf(
        await database.rpc("read_field_records", {
          p_tenant_id: context.tenantId,
        }),
        fieldRecordsSchema,
      );
    },

    async readFieldRecordList(input: Json): Promise<FieldRecordListResult> {
      const list = listSchema.safeParse(input);

      if (!list.success) {
        return NOT_FOUND;
      }

      return readOf(
        await database.rpc("read_field_record_list", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: list.data.legalEntityId,
          p_purpose: list.data.purpose,
          p_cause: list.data.cause ?? null,
          p_before: list.data.before ?? null,
        }),
        fieldRecordListSchema,
      );
    },

    async saveFieldRecordsPeriod(
      input: Json,
    ): Promise<FieldRecordsPeriodResult> {
      const request = requestOf(input, periodScopeSchema, periodSchema);

      if (request.outcome !== "valid") {
        return request;
      }

      return writeOf(
        await database.rpc("save_field_records_period", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: request.legalEntityId,
          p_schedule: request.schedule,
          p_schedule_version: request.scheduleVersion,
          p_expected_version: request.expectedVersion,
          p_keep_length: request.length,
          p_reason: request.reason,
          p_command_id: request.commandId,
          p_correlation_id: context.correlationId,
        }),
        periodRow,
      );
    },

    async placeFieldRecordsHold(input: Json): Promise<FieldRecordsHoldResult> {
      const request = requestOf(input, holdScopeSchema, holdSchema);

      if (request.outcome !== "valid") {
        return request;
      }

      return writeOf(
        await database.rpc("place_field_records_hold", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: request.legalEntityId,
          p_family: request.family,
          p_support_assignment_id: request.supportAssignmentId,
          p_basis: request.basis,
          p_reference: request.reference,
          p_review_on: request.reviewOn,
          p_command_id: request.commandId,
          p_correlation_id: context.correlationId,
        }),
        holdRow,
      );
    },

    async releaseFieldRecordsHold(
      input: Json,
    ): Promise<FieldRecordsReleaseResult> {
      const request = requestOf(input, releaseScopeSchema, releaseSchema);

      if (request.outcome !== "valid") {
        return request;
      }

      return writeOf(
        await database.rpc("release_field_records_hold", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: request.legalEntityId,
          p_hold_id: request.holdId,
          p_reason: request.reason,
          p_command_id: request.commandId,
          p_correlation_id: context.correlationId,
        }),
        releaseRow,
      );
    },

    async recordFieldRecordResults(
      input: Json,
    ): Promise<FieldRecordResultsResult> {
      const request = requestOf(input, resultsScopeSchema, resultsSchema);

      if (request.outcome !== "valid") {
        return request;
      }

      return writeOf(
        await database.rpc("record_field_record_results", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: request.legalEntityId,
          p_purpose: request.purpose,
          p_reviewed_sha256: request.reviewedSha256,
          p_command_id: request.commandId,
          p_correlation_id: context.correlationId,
        }),
        resultsRow,
      );
    },
  };
}
