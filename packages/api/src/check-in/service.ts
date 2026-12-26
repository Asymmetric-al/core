import { z } from "zod";

import { isNotPermitted } from "../starting-guide/service";
import {
  CHECK_IN_MAX_CHARACTERS,
  canBeStored,
  checkInDraftSchema,
  checkInSaveSchema,
  countCharacters,
} from "./answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../shared/request-session-client";
import type { CheckInAnswer, CheckInDraft, CheckInEntry } from "./answer";

type CheckInDatabase = Pick<RequestSessionClient, "rpc">;

type NotPermitted = { readonly outcome: "not_permitted" };

type Unavailable = { readonly outcome: "unavailable"; readonly cause: unknown };

type Found<Answer> = { readonly outcome: "found"; readonly answer: Answer };

export type CheckInRead<Answer> = Found<Answer> | NotPermitted | Unavailable;

export type CheckInSaveResult =
  | {
      readonly outcome: "saved" | "conflict";
      readonly draft: CheckInDraft | null;
    }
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

const readRow = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("offered"), draft: draftRow }),
  z.object({ outcome: z.literal("not_offered") }),
]);

const saveRow = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("saved"), draft: draftRow }),
  z.object({ outcome: z.literal("conflict"), draft: draftRow }),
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

      return {
        outcome: "found",
        answer: { state: data ? "offered" : "not_offered" },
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

      if (!row.success) {
        return unreadable();
      }

      return {
        outcome: "found",
        answer:
          row.data.outcome === "offered"
            ? { state: "offered", draft: row.data.draft }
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
      });

      if (error) {
        return refusal(error);
      }

      const row = saveRow.safeParse(data);

      return row.success ? row.data : unreadable();
    },
  };
}
