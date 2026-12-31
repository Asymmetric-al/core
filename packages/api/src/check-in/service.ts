import {
  CHECK_IN_MAX_CHARACTERS,
  canBeStored,
  checkInDraftSchema,
  checkInSaveSchema,
  countCharacters,
} from "@asym/database/check-in/answer";
import { z } from "zod";

import { isNotPermitted } from "../starting-guide/service";

import type {
  CheckInAnswer,
  CheckInEntry,
  CheckInSaved,
} from "@asym/database/check-in/answer";
import type { Json } from "@asym/database/types";

import type { RequestSessionClient } from "../shared/request-session-client";

type CheckInDatabase = Pick<RequestSessionClient, "rpc">;

type NotPermitted = { readonly outcome: "not_permitted" };

type Unavailable = { readonly outcome: "unavailable"; readonly cause: unknown };

type Found<Answer> = { readonly outcome: "found"; readonly answer: Answer };

export type CheckInRead<Answer> = Found<Answer> | NotPermitted | Unavailable;

export type CheckInSaveResult =
  | { readonly outcome: "ready"; readonly revision: string }
  | (CheckInSaved & { readonly outcome: "saved" })
  | (CheckInSaved & {
      readonly outcome: "conflict";
      readonly operationId: string | null;
    })
  | { readonly outcome: "not_offered" | "invalid" | "too_long" }
  | NotPermitted
  | Unavailable;

type DatabaseError = { readonly code: string; readonly hint: string };

const draftRow = z
  .object({
    body: z.string(),
    revision: z.string(),
    saved_at: z.string(),
    kept_until: z.string(),
  })
  .transform((row) => ({
    text: row.body,
    revision: row.revision,
    savedAt: row.saved_at,
    keptUntil: row.kept_until,
  }))
  .pipe(checkInDraftSchema)
  .nullable();

const held = z.object({
  days: z.int().positive(),
  draft: draftRow,
  blank_revision: z.guid().optional(),
});

function heldAnswer(row: z.infer<typeof held>): CheckInSaved {
  return {
    keptDays: row.days,
    draft: row.draft,
    blankRevision: row.blank_revision,
  };
}

const readRow = z.discriminatedUnion("outcome", [
  held.extend({
    outcome: z.literal("offered"),
    read_only: z.literal(true).optional(),
  }),
  z.object({ outcome: z.literal("not_offered") }),
]);

const saveRow = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("ready"), revision: z.guid() }),
  held.extend({ outcome: z.literal("saved") }),
  held.extend({
    outcome: z.literal("conflict"),
    operation_id: z.guid().nullable(),
  }),
  z.object({ outcome: z.literal("not_offered") }),
]);

const refusal = (error: DatabaseError): NotPermitted | Unavailable =>
  isNotPermitted(error)
    ? { outcome: "not_permitted" }
    : { outcome: "unavailable", cause: error };

const unreadable = (): Unavailable => ({
  outcome: "unavailable",
  cause: new Error("The check-in answer has an unexpected shape"),
});

export function createCheckInService(
  tenantId: string,
  database: CheckInDatabase,
) {
  return {
    async entry(): Promise<CheckInRead<CheckInEntry>> {
      const { data, error } = await database.rpc("check_ins_offered", {
        p_tenant_id: tenantId,
      });

      if (error) {
        return refusal(error);
      }

      const row = z.boolean().safeParse(data);

      if (!row.success) {
        return unreadable();
      }

      return {
        outcome: "found",
        answer: { state: row.data ? "offered" : "not_offered" },
      };
    },

    async read(): Promise<CheckInRead<CheckInAnswer>> {
      const { data, error } = await database.rpc("read_check_in_draft", {
        p_tenant_id: tenantId,
      });

      if (error) {
        return refusal(error);
      }

      const row = readRow.safeParse(data);

      if (
        !row.success ||
        (row.data.outcome === "offered" &&
          ((row.data.draft !== null && row.data.blank_revision !== undefined) ||
            (row.data.read_only && row.data.draft === null)))
      ) {
        return unreadable();
      }

      return {
        outcome: "found",
        answer:
          row.data.outcome === "offered"
            ? {
                state: "offered",
                readOnly: row.data.read_only,
                ...heldAnswer(row.data),
              }
            : { state: "not_offered" },
      };
    },

    async save(input: Json): Promise<CheckInSaveResult> {
      const command = checkInSaveSchema.safeParse(input);

      if (!command.success || !canBeStored(command.data.text)) {
        return { outcome: "invalid" };
      }

      if (countCharacters(command.data.text) > CHECK_IN_MAX_CHARACTERS) {
        return { outcome: "too_long" };
      }

      const { data, error } = await database.rpc("save_check_in_draft", {
        p_tenant_id: tenantId,
        p_body: command.data.text,
        p_expected_revision: command.data.expectedRevision,
        p_operation_id: command.data.operationId,
      });

      if (error) {
        return refusal(error);
      }

      const row = saveRow.safeParse(data);

      if (!row.success) {
        return unreadable();
      }

      const result = row.data;

      if (result.outcome === "not_offered") {
        return result;
      }

      if (result.outcome === "ready") {
        return command.data.expectedRevision === null ? result : unreadable();
      }

      if (result.draft !== null && result.blank_revision !== undefined) {
        return unreadable();
      }

      const saved = heldAnswer(result);

      if (result.outcome === "conflict") {
        return {
          outcome: "conflict",
          ...saved,
          operationId: result.operation_id,
        };
      }

      if (
        command.data.expectedRevision === null ||
        (saved.draft?.text ?? "") !== command.data.text ||
        (saved.draft === null && saved.blankRevision === undefined) ||
        (saved.draft?.revision ?? saved.blankRevision) ===
          command.data.expectedRevision
      ) {
        return unreadable();
      }

      return { outcome: "saved", ...saved };
    },
  };
}
