import type { Database, Json, JsonObject } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

export interface CommandRefusal {
  code?: string;
  message?: string;
  hint?: string;
}

export interface CommandClient {
  rpc: (
    fn: string,
    args?: JsonObject,
  ) => PromiseLike<{ data: unknown; error: CommandRefusal | null }>;
}

export function commandClient(
  client: SupabaseClient<Database>,
): SupabaseClient<Database> {
  return client;
}

export const UPDATE_NOT_SAVED =
  "Couldn’t save that update. Nothing was changed.";

export const UPDATE_CHANGED =
  "This update changed while you were editing. Reload it before saving again.";

export interface SavedUpdate {
  id: string;
  revision: string | null;
  changed: boolean;
}

const savedUpdateRecordSchema = z.object({
  id: z.string().min(1),
  revision: z.json().optional(),
  changed: z.boolean().optional(),
});

function isNonEmptyString(value: Json | undefined): value is string {
  return typeof value === "string" && value !== "";
}

export function savedUpdate(data: Json): SavedUpdate | null {
  if (isNonEmptyString(data)) {
    return { id: data, revision: null, changed: false };
  }

  const parsed = savedUpdateRecordSchema.safeParse(data);

  if (!parsed.success) {
    return null;
  }

  const { id, revision, changed } = parsed.data;

  return {
    id,
    revision: isNonEmptyString(revision) ? revision : null,
    changed: changed === true,
  };
}

export function isWorkerRecordNotSetUp(error: CommandRefusal) {
  return (
    error.code === "42501" &&
    (error.hint === "worker_record_not_set_up" ||
      error.hint === "worker_not_linked")
  );
}
