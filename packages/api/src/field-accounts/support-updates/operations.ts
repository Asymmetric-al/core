import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import { missingRow } from "../support-assignment-rows";
import {
  supportUpdatesAnswerSchema,
  supportUpdatesSavedSchema,
  supportUpdatesSchema,
} from "./answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { FieldAccountsContext } from "../service";
import type { SupportUpdates, SupportUpdatesAnswer } from "./answer";

type NotFound = { readonly outcome: "not_permitted_or_not_found" };

type Unavailable = { readonly outcome: "unavailable"; readonly cause: unknown };

export type SupportUpdatesResult =
  | { readonly outcome: "found"; readonly answer: SupportUpdatesAnswer }
  | NotFound
  | Unavailable;

export type SaveSupportUpdatesResult =
  | Readonly<z.infer<typeof savedRow>>
  | { readonly outcome: "invalid" }
  | Unavailable
  | { readonly outcome: "unconfirmed"; readonly cause: unknown };

const NOT_FOUND: NotFound = { outcome: "not_permitted_or_not_found" };

const updatesRow = z.object({
  gift_in_app: z.boolean(),
  gift_email: z.boolean(),
  gift_reversal_in_app: z.boolean(),
  gift_reversal_email: z.boolean(),
});

const updatesOf = (row: z.infer<typeof updatesRow>): SupportUpdates => ({
  gift: { inApp: row.gift_in_app, email: row.gift_email },
  giftReversal: {
    inApp: row.gift_reversal_in_app,
    email: row.gift_reversal_email,
  },
});

const answerRow = z
  .object({
    outcome: z.literal("found"),
    offered: updatesRow,
    choices: z.array(
      updatesRow.extend({
        membership_id: z.string(),
        version: z.number(),
        changed_at: z.string().nullable(),
      }),
    ),
    observed_at: z.string(),
  })
  .transform((row) => ({
    offered: updatesOf(row.offered),
    choices: row.choices.map((choice) => ({
      membershipId: choice.membership_id,
      version: choice.version,
      updates: updatesOf(choice),
      changedAt: choice.changed_at,
    })),
    observedAt: row.observed_at,
  }))
  .pipe(supportUpdatesAnswerSchema);

const savedRow = z.union([
  supportUpdatesSavedSchema,
  missingRow,
  z.object({ outcome: z.enum(["stale", "semantic_conflict"]) }),
]);

const recordSchema = z.record(z.string(), z.unknown());

const readSchema = z.strictObject({ supportAssignmentId: z.guid() });

const scopeSchema = z.strictObject({
  supportAssignmentId: z.guid(),
  membershipId: z.guid(),
});

const commandSchema = z.strictObject({
  expectedVersion: z.int().nonnegative(),
  updates: supportUpdatesSchema,
  commandId: z.guid(),
});

const isRefused = (error: { code: string; hint: string }) =>
  error.code === "42501" && !error.hint;

export function supportUpdateOperations(
  context: FieldAccountsContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async readSupportUpdates(input: Json): Promise<SupportUpdatesResult> {
      const scope = readSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_field_support_updates", {
        p_tenant_id: context.tenantId,
        p_support_id: scope.data.supportAssignmentId,
      });

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      if (missingRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      const row = answerRow.safeParse(data);

      return row.success
        ? { outcome: "found", answer: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async saveSupportUpdates(input: Json): Promise<SaveSupportUpdatesResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const { expectedVersion, updates, commandId, ...rest } = body.data;
      const scope = scopeSchema.safeParse(rest);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const command = commandSchema.safeParse({
        expectedVersion,
        updates,
        commandId,
      });

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const { gift, giftReversal } = command.data.updates;

      const { data, error } = await database.rpc("save_field_support_updates", {
        p_tenant_id: context.tenantId,
        p_support_id: scope.data.supportAssignmentId,
        p_membership_id: scope.data.membershipId,
        p_expected_version: command.data.expectedVersion,
        p_gift_in_app: gift.inApp,
        p_gift_email: gift.email,
        p_gift_reversal_in_app: giftReversal.inApp,
        p_gift_reversal_email: giftReversal.email,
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

      const row = savedRow.safeParse(data);

      return row.success
        ? row.data
        : { outcome: "unconfirmed", cause: row.error };
    },
  };
}
