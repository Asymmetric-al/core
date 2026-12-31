import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import { missingRow } from "../support-assignment-rows";
import { expenseProgramRow, expenseProgramSaveRow } from "./program-rows";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { ExpenseProgramAnswer } from "./program-answer";

type NotFound = { readonly outcome: "not_permitted_or_not_found" };

type Unavailable = { readonly outcome: "unavailable"; readonly cause: unknown };

export type ExpenseProgramResult =
  | { readonly outcome: "found"; readonly answer: ExpenseProgramAnswer }
  | NotFound
  | Unavailable;

export type SaveExpenseProgramResult =
  | Readonly<z.infer<typeof expenseProgramSaveRow>>
  | { readonly outcome: "invalid" }
  | Unavailable
  | { readonly outcome: "unconfirmed"; readonly cause: unknown };

const NOT_FOUND: NotFound = { outcome: "not_permitted_or_not_found" };

const scopeSchema = z.strictObject({ legalEntityId: z.guid().optional() });

const recordSchema = z.record(z.string(), z.unknown());

const entitySchema = z.guid();

const versionSchema = z.number().int().nonnegative();

const saveSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("on"),
    expectedVersion: versionSchema,
    expectedTimeZone: z.string().regex(/^\S+$/u),
    expectedCurrency: z.string().regex(/^[a-z]{3}$/u),
    startsOn: z.iso.date(),
    reviewerId: z.guid(),
    commandId: z.guid(),
  }),
  z.strictObject({
    state: z.literal("off"),
    expectedVersion: versionSchema,
    commandId: z.guid(),
  }),
]);

const isRefused = (error: { code: string; hint: string }) =>
  error.code === "42501" && !error.hint;

export function expenseProgramOperations(
  context: { readonly tenantId: string; readonly correlationId: string },
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async readExpenseProgram(input: Json): Promise<ExpenseProgramResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_expense_program", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
      });

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      if (missingRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      const row = expenseProgramRow.safeParse(data);

      return row.success
        ? { outcome: "found", answer: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async saveExpenseProgram(input: Json): Promise<SaveExpenseProgramResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const { legalEntityId, ...rest } = body.data;
      const entity = entitySchema.safeParse(legalEntityId);

      if (!entity.success) {
        return NOT_FOUND;
      }

      const command = saveSchema.safeParse(rest);

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const turnedOn = command.data.state === "on" ? command.data : null;

      const { data, error } = await database.rpc("save_expense_program", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: entity.data,
        p_expected_version: command.data.expectedVersion,
        p_state: command.data.state,
        p_starts_on: turnedOn?.startsOn ?? null,
        p_reviewer_id: turnedOn?.reviewerId ?? null,
        p_expected_time_zone: turnedOn?.expectedTimeZone ?? null,
        p_expected_currency: turnedOn?.expectedCurrency ?? null,
        p_command_id: command.data.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        if (isRefused(error)) {
          return NOT_FOUND;
        }

        return {
          outcome: provesRollback(error.code) ? "unavailable" : "unconfirmed",
          cause: error,
        };
      }

      const row = expenseProgramSaveRow.safeParse(data);

      return row.success
        ? row.data
        : { outcome: "unconfirmed", cause: row.error };
    },
  };
}
