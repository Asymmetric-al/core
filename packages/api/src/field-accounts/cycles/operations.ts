import { z } from "zod";

import {
  NOT_FOUND,
  isRefused,
  recordSchema,
  writtenOf,
} from "../expenses/claim-operations";
import { missingRow } from "../support-assignment-rows";
import { supportCadenceSchema } from "./answer";
import {
  supportCadenceRow,
  supportCycleCloseRow,
  supportCyclesRow,
  supportStatementsRow,
} from "./rows";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  NotFound,
  NotWritten,
  Unavailable,
} from "../expenses/claim-operations";
import type { SupportCyclesAnswer, SupportStatementsAnswer } from "./answer";

export type SupportCyclesResult =
  | { readonly outcome: "found"; readonly answer: SupportCyclesAnswer }
  | NotFound
  | Unavailable;

export type SupportStatementsResult =
  | { readonly outcome: "found"; readonly answer: SupportStatementsAnswer }
  | NotFound
  | Unavailable;

export type CloseSupportCycleResult =
  | Readonly<z.infer<typeof supportCycleCloseRow>>
  | NotWritten;

export type ChooseSupportCadenceResult =
  | Readonly<z.infer<typeof supportCadenceRow>>
  | NotWritten;

const scope = {
  legalEntityId: z.guid(),
  currency: z.string().regex(/^[a-z]{3}$/u),
};

const cycleNumber = z
  .string()
  .regex(/^[1-9]\d{0,14}$/u)
  .transform(Number);

const cyclesPageSchema = z.union([
  z.strictObject({}),
  z.strictObject({ ...scope, before: cycleNumber.optional() }),
]);

const statementsPageSchema = z.strictObject({
  ...scope,
  number: cycleNumber,
  after: z.guid().optional(),
});

const scopeSchema = z.strictObject(scope);

const closeSchema = z.strictObject({
  number: z.int().positive(),
  reviewedSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  commandId: z.guid(),
});

const cadenceChoiceSchema = z.strictObject({
  cadence: supportCadenceSchema,
  expectedVersion: z.int().nonnegative(),
  commandId: z.guid(),
});

export function supportCycleOperations(
  context: { readonly tenantId: string; readonly correlationId: string },
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async readSupportCycles(input: Json): Promise<SupportCyclesResult> {
      const page = cyclesPageSchema.safeParse(input);

      if (!page.success) {
        return NOT_FOUND;
      }

      const asked = "legalEntityId" in page.data ? page.data : null;

      const { data, error } = await database.rpc("read_field_account_cycles", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked?.legalEntityId ?? null,
        p_currency: asked?.currency ?? null,
        p_before: asked?.before ?? null,
      });

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      if (missingRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      const row = supportCyclesRow.safeParse(data);

      return row.success
        ? { outcome: "found", answer: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async readSupportCycleStatements(
      input: Json,
    ): Promise<SupportStatementsResult> {
      const page = statementsPageSchema.safeParse(input);

      if (!page.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_field_account_close", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: page.data.legalEntityId,
        p_currency: page.data.currency,
        p_number: page.data.number,
        p_after: page.data.after ?? null,
      });

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      if (missingRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      const row = supportStatementsRow.safeParse(data);

      return row.success
        ? { outcome: "found", answer: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async closeSupportCycle(input: Json): Promise<CloseSupportCycleResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const { number, reviewedSha256, commandId, ...rest } = body.data;
      const asked = scopeSchema.safeParse(rest);

      if (!asked.success) {
        return NOT_FOUND;
      }

      const command = closeSchema.safeParse({
        number,
        reviewedSha256,
        commandId,
      });

      if (!command.success) {
        return { outcome: "invalid" };
      }

      return writtenOf(
        await database.rpc("close_field_account_cycle", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.data.legalEntityId,
          p_currency: asked.data.currency,
          p_number: command.data.number,
          p_reviewed_sha256: command.data.reviewedSha256,
          p_command_id: command.data.commandId,
          p_correlation_id: context.correlationId,
        }),
        supportCycleCloseRow,
      );
    },

    async chooseSupportCadence(
      input: Json,
    ): Promise<ChooseSupportCadenceResult> {
      const command = cadenceChoiceSchema.safeParse(input);

      if (!command.success) {
        return { outcome: "invalid" };
      }

      return writtenOf(
        await database.rpc("choose_field_account_cadence", {
          p_tenant_id: context.tenantId,
          p_cadence: command.data.cadence,
          p_expected_version: command.data.expectedVersion,
          p_command_id: command.data.commandId,
          p_correlation_id: context.correlationId,
        }),
        supportCadenceRow,
      );
    },
  };
}
