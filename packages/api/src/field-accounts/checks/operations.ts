import { z } from "zod";

import {
  NOT_FOUND,
  isRefused,
  recordSchema,
  writtenOf,
} from "../expenses/claim-operations";
import { missingRow } from "../support-assignment-rows";
import { integrityListSchema } from "./answer";
import { integrityCasesRow, integrityRepairRow } from "./rows";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  NotFound,
  NotWritten,
  Unavailable,
} from "../expenses/claim-operations";
import type { IntegrityCasesAnswer } from "./answer";

export type IntegrityCasesResult =
  | { readonly outcome: "found"; readonly answer: IntegrityCasesAnswer }
  | NotFound
  | Unavailable;

export type RepairIntegrityCaseResult =
  | Readonly<z.infer<typeof integrityRepairRow>>
  | NotWritten;

const pageSchema = z.strictObject({
  list: integrityListSchema.default("open"),
  before: z.guid().optional(),
});

const caseSchema = z.guid();

const repairSchema = z.strictObject({
  expectedVersion: z.int().positive(),
  commandId: z.guid(),
});

export function integrityCaseOperations(
  context: { readonly tenantId: string; readonly correlationId: string },
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async readIntegrityCases(input: Json): Promise<IntegrityCasesResult> {
      const page = pageSchema.safeParse(input);

      if (!page.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_field_account_integrity",
        {
          p_tenant_id: context.tenantId,
          p_list: page.data.list,
          p_before: page.data.before ?? null,
        },
      );

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      if (missingRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      const row = integrityCasesRow.safeParse(data);

      return row.success
        ? { outcome: "found", answer: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async repairIntegrityCase(input: Json): Promise<RepairIntegrityCaseResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const { caseId, ...rest } = body.data;
      const asked = caseSchema.safeParse(caseId);

      if (!asked.success) {
        return NOT_FOUND;
      }

      const command = repairSchema.safeParse(rest);

      if (!command.success) {
        return { outcome: "invalid" };
      }

      return writtenOf(
        await database.rpc("repair_field_account_integrity_case", {
          p_tenant_id: context.tenantId,
          p_case_id: asked.data,
          p_expected_version: command.data.expectedVersion,
          p_command_id: command.data.commandId,
          p_correlation_id: context.correlationId,
        }),
        integrityRepairRow,
      );
    },
  };
}
