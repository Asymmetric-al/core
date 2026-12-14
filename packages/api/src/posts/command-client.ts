import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface CommandRefusal {
  code?: string;
  message?: string;
  hint?: string;
}

export interface CommandClient {
  rpc(
    fn: string,
    args?: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: CommandRefusal | null }>;
}

export function commandClient(
  client: SupabaseClient<Database>,
): SupabaseClient<Database> {
  return client;
}

export const UPDATE_NOT_SAVED =
  "Couldn’t save that update. Nothing was changed.";

export interface SavedUpdate {
  id: string;
  revision: string | null;
}

export function savedUpdate(data: unknown): SavedUpdate | null {
  if (typeof data === "string" && data !== "") {
    return { id: data, revision: null };
  }

  if (!data || typeof data !== "object") {
    return null;
  }

  const { id, revision } = data as { id?: unknown; revision?: unknown };

  if (typeof id !== "string" || id === "") {
    return null;
  }

  return {
    id,
    revision: typeof revision === "string" && revision !== "" ? revision : null,
  };
}

export function isWorkerRecordNotSetUp(error: CommandRefusal) {
  return (
    error.code === "42501" &&
    (error.hint === "worker_record_not_set_up" ||
      error.hint === "worker_not_linked")
  );
}
