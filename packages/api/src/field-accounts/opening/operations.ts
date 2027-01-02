import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import { missingRow } from "../support-assignment-rows";
import {
  openingBlockedSchema,
  openingDigestSchema,
  openingReviewSchema,
  openingSavedSchema,
  openingsSchema,
} from "./answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { FieldAccountsContext } from "../service";

const denied = { outcome: "not_permitted_or_not_found" } as const;
const invalid = { outcome: "invalid" } as const;

const entitySchema = z.strictObject({ legalEntityId: z.guid() });
const currencySchema = z.string().regex(/^[a-z]{3}$/u);
const firstDaySchema = z.iso.date().refine((day) => day >= "2000-01-01");

const reviewSchema = z.strictObject({
  currency: currencySchema,
  throughDate: firstDaySchema,
});

const preparationSchema = z.strictObject({
  currency: currencySchema,
  expectedVersion: z.int().nonnegative(),
  throughDate: firstDaySchema,
  reviewedSha256: openingDigestSchema,
  stated: z.literal(true),
  commandId: z.guid(),
});

const withdrawalSchema = z.strictObject({
  currency: currencySchema,
  expectedVersion: z.int().positive(),
  commandId: z.guid(),
});

const openingsRow = z.union([openingsSchema, missingRow]);

const reviewRow = z.union([
  openingReviewSchema,
  openingBlockedSchema,
  missingRow,
]);

const savedRow = z.union([
  openingSavedSchema,
  openingBlockedSchema,
  missingRow,
  z.object({ outcome: z.literal("semantic_conflict") }),
  z.object({ outcome: z.literal("stale") }),
]);

const isRefused = (error: { code: string; hint: string }) =>
  error.code === "42501" && !error.hint;

const unavailable = (cause: unknown) =>
  ({ outcome: "unavailable", cause }) as const;

const unconfirmed = (cause: unknown) =>
  ({ outcome: "unconfirmed", cause }) as const;

function parts<Command>(input: Json, schema: z.ZodType<Command>) {
  const body = z.record(z.string(), z.unknown()).safeParse(input);

  if (!body.success) {
    return invalid;
  }

  const { legalEntityId, ...rest } = body.data;
  const entity = entitySchema.safeParse({ legalEntityId });

  if (!entity.success) {
    return denied;
  }

  const command = schema.safeParse(rest);

  return command.success ? { ...entity.data, command: command.data } : invalid;
}

export function openingOperations(
  context: FieldAccountsContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  async function save(
    legalEntityId: string,
    command: z.infer<typeof withdrawalSchema> &
      Partial<z.infer<typeof preparationSchema>>,
  ) {
    const { data, error } = await database.rpc("save_field_account_opening", {
      p_tenant_id: context.tenantId,
      p_legal_entity_id: legalEntityId,
      p_currency: command.currency,
      p_expected_version: command.expectedVersion,
      p_state: command.stated ? "prepared" : "withdrawn",
      p_through_date: command.throughDate ?? null,
      p_reviewed_sha256: command.reviewedSha256 ?? null,
      p_stated: command.stated ?? null,
      p_command_id: command.commandId,
      p_correlation_id: context.correlationId,
    });

    if (error) {
      if (isRefused(error)) {
        return denied;
      }

      return provesRollback(error.code)
        ? unavailable(error)
        : unconfirmed(error);
    }

    const result = savedRow.safeParse(data);

    return result.success ? result.data : unconfirmed(result.error);
  }

  return {
    async readOpenings() {
      const { data, error } = await database.rpc(
        "read_field_account_openings",
        {
          p_tenant_id: context.tenantId,
        },
      );

      if (error) {
        return isRefused(error) ? denied : unavailable(error);
      }

      const result = openingsRow.safeParse(data);

      return result.success ? result.data : unavailable(result.error);
    },

    async reviewOpening(input: Json) {
      const request = parts(input, reviewSchema);

      if ("outcome" in request) {
        return request;
      }

      const { data, error } = await database.rpc(
        "review_field_account_opening",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: request.legalEntityId,
          p_currency: request.command.currency,
          p_through_date: request.command.throughDate,
        },
      );

      if (error) {
        return isRefused(error) ? denied : unavailable(error);
      }

      const result = reviewRow.safeParse(data);

      return result.success ? result.data : unavailable(result.error);
    },

    async prepareOpening(input: Json) {
      const request = parts(input, preparationSchema);

      return "outcome" in request
        ? request
        : await save(request.legalEntityId, request.command);
    },

    async withdrawOpening(input: Json) {
      const request = parts(input, withdrawalSchema);

      return "outcome" in request
        ? request
        : await save(request.legalEntityId, request.command);
    },
  };
}
