import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { AssignmentReader, AssignmentRow } from "./types";

export interface AssignmentRpcClient {
  rpc(
    fn: "current_user_assignments",
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

export class AssignmentReaderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AssignmentReaderError";
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isAssignmentRow(value: unknown): value is AssignmentRow {
  if (!isPlainObject(value)) {
    return false;
  }

  const {
    id,
    user_id: userId,
    tenant_id: tenantId,
    role: membershipRole,
    staff_role: staffRole,
    is_tenant_admin: isTenantAdmin,
    updated_at: updatedAt,
  } = value;

  return (
    typeof id === "string" &&
    typeof userId === "string" &&
    typeof tenantId === "string" &&
    typeof membershipRole === "string" &&
    (staffRole === null || typeof staffRole === "string") &&
    typeof isTenantAdmin === "boolean" &&
    typeof updatedAt === "string"
  );
}

function isAssignmentRowArray(value: unknown): value is AssignmentRow[] {
  return Array.isArray(value) && value.every(isAssignmentRow);
}

export function createRpcAssignmentReader(
  client: SupabaseClient<Database> | AssignmentRpcClient,
): AssignmentReader {
  return {
    async listActiveAssignments() {
      if ("from" in client) {
        const { data, error } = await client.rpc("current_user_assignments");

        if (error) {
          throw new AssignmentReaderError("current_user_assignments failed", {
            cause: error,
          });
        }

        if (!Array.isArray(data)) {
          throw new AssignmentReaderError(
            "current_user_assignments returned a non-array result",
          );
        }

        return data;
      }

      const { data, error } = await client.rpc("current_user_assignments");

      if (error) {
        throw new AssignmentReaderError("current_user_assignments failed", {
          cause: error,
        });
      }

      if (!isAssignmentRowArray(data)) {
        throw new AssignmentReaderError(
          "current_user_assignments returned a non-array result",
        );
      }

      return data;
    },
  };
}

export function withReadErrorCause(reader: AssignmentReader): {
  readonly reader: AssignmentReader;
  readonly readError: () => unknown;
} {
  let readError: unknown;

  return {
    reader: {
      async listActiveAssignments() {
        try {
          return await reader.listActiveAssignments();
        } catch (error) {
          readError =
            error instanceof AssignmentReaderError && error.cause !== undefined
              ? error.cause
              : error;
          throw error;
        }
      },
    },
    readError: () => readError,
  };
}
