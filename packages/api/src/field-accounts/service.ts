import { z } from "zod";

import { provesRollback } from "../shared/command-outcome";
import {
  SUPPORT_ASSIGNMENT_LABEL_LIMIT,
  fieldAccountsBlockSchema,
} from "./answer";
import {
  creationRow,
  missingRow,
  supportAssignmentsRow,
} from "./support-assignment-rows";
import { supportSourceOperations } from "./support-source-operations";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../shared/request-session-client";
import type {
  FieldAccountsBlock,
  FieldAccountsDoorway,
  SupportAssignmentsAnswer,
} from "./answer";

export interface FieldAccountsContext {
  readonly tenantId: string;
  readonly correlationId: string;
}

type FieldAccountsDatabase = Pick<RequestSessionClient, "rpc">;

type NotFound = { readonly outcome: "not_permitted_or_not_found" };

type Unavailable = { readonly outcome: "unavailable"; readonly cause: unknown };

type Unconfirmed = { readonly outcome: "unconfirmed"; readonly cause: unknown };

export type FieldAccountsDoorwayResult =
  | { readonly outcome: "found"; readonly doorway: FieldAccountsDoorway }
  | { readonly outcome: "blocked"; readonly reason: FieldAccountsBlock }
  | NotFound
  | Unavailable;

export type SupportAssignmentsResult =
  | { readonly outcome: "found"; readonly page: SupportAssignmentsAnswer }
  | NotFound
  | Unavailable;

export type CreateSupportAssignmentResult =
  | Readonly<z.infer<typeof creationRow>>
  | Unavailable
  | Unconfirmed;

const NOT_FOUND: NotFound = { outcome: "not_permitted_or_not_found" };

const scopeSchema = z.strictObject({ legalEntityId: z.guid().optional() });

const pageSchema = z.strictObject({ before: z.guid().optional() });

const recordSchema = z.record(z.string(), z.unknown());

const entitySchema = z.strictObject({ legalEntityId: z.guid() });

const creationSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1)
      .max(SUPPORT_ASSIGNMENT_LABEL_LIMIT)
      .regex(/^\P{Cc}+$/u),
    currency: z.string().regex(/^[a-z]{3}$/u),
    currencyVersion: z.number().int().nonnegative(),
    confirmCurrency: z.boolean(),
    commandId: z.uuid(),
  })
  .refine(
    (command) => !command.confirmCurrency || command.currencyVersion === 0,
  );

const isRefused = (error: { code: string; hint: string }) =>
  error.code === "42501" && !error.hint;

const doorwayRow = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("found"),
    status: z.literal("not_started"),
    legal_entity_id: z.string(),
    legal_entity_name: z.string(),
    observed_at: z.string(),
  }),
  z.object({ outcome: fieldAccountsBlockSchema }),
  z.object({ outcome: z.literal("not_found") }),
]);

export function createFieldAccountOperationsService(
  context: FieldAccountsContext,
  database: FieldAccountsDatabase,
) {
  return {
    ...supportSourceOperations(context, database),

    async getDoorway(input: Json): Promise<FieldAccountsDoorwayResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_field_accounts_doorway",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId ?? null,
        },
      );

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      const row = doorwayRow.safeParse(data);

      if (!row.success) {
        return { outcome: "unavailable", cause: row.error };
      }

      if (row.data.outcome === "not_found") {
        return NOT_FOUND;
      }

      if (row.data.outcome !== "found") {
        return { outcome: "blocked", reason: row.data.outcome };
      }

      return {
        outcome: "found",
        doorway: {
          status: row.data.status,
          legalEntity: {
            id: row.data.legal_entity_id,
            name: row.data.legal_entity_name,
          },
          observedAt: row.data.observed_at,
        },
      };
    },

    async listSupportAssignments(
      input: Json,
    ): Promise<SupportAssignmentsResult> {
      const scope = pageSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_field_support_assignments",
        {
          p_tenant_id: context.tenantId,
          p_before: scope.data.before ?? null,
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

      const page = supportAssignmentsRow.safeParse(data);

      return page.success
        ? { outcome: "found", page: page.data }
        : { outcome: "unavailable", cause: page.error };
    },

    async createSupportAssignment(
      input: Json,
    ): Promise<CreateSupportAssignmentResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const {
        label,
        currency,
        currencyVersion,
        confirmCurrency,
        commandId,
        ...rest
      } = body.data;

      const scope = entitySchema.safeParse(rest);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const command = creationSchema.safeParse({
        label,
        currency,
        currencyVersion,
        confirmCurrency,
        commandId,
      });

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const { data, error } = await database.rpc(
        "create_field_support_assignment",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId,
          p_label: command.data.label,
          p_currency: command.data.currency,
          p_currency_version: command.data.currencyVersion,
          p_confirm_currency: command.data.confirmCurrency,
          p_command_id: command.data.commandId,
          p_correlation_id: context.correlationId,
        },
      );

      if (error) {
        if (isRefused(error)) {
          return NOT_FOUND;
        }

        return {
          outcome: provesRollback(error.code) ? "unavailable" : "unconfirmed",
          cause: error,
        };
      }

      const answer = creationRow.safeParse(data);

      return answer.success
        ? answer.data
        : { outcome: "unconfirmed", cause: answer.error };
    },
  };
}

export type FieldAccountOperationsService = ReturnType<
  typeof createFieldAccountOperationsService
>;
