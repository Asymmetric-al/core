import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";

import { isObjectValue } from "../guards";

import type { AssignmentReader, AssignmentRow } from "./types";

export interface AssignmentRpcClient {
  readonly rpc: (
    fn: "current_user_assignments",
  ) => PromiseLike<{ data: unknown; error: unknown }>;
}

export interface SuspendedDonorAssignmentRpcClient {
  readonly rpc: (
    fn: "current_user_suspended_donor_assignments",
  ) => PromiseLike<{ data: unknown; error: unknown }>;
}

export class AssignmentReaderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AssignmentReaderError";
  }
}

type AssignmentRowCandidate = {
  readonly id?: unknown;
  readonly user_id?: unknown;
  readonly tenant_id?: unknown;
  readonly role?: unknown;
  readonly staff_role?: unknown;
  readonly is_tenant_admin?: unknown;
  readonly updated_at?: unknown;
};

function isRowCandidate(value: unknown): value is AssignmentRowCandidate {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isAssignmentRow(value: unknown): value is AssignmentRow {
  if (!isRowCandidate(value)) {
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

function assignmentRows(
  fn: string,
  { data, error }: { data: unknown; error: unknown },
): AssignmentRow[] {
  const failed = Boolean(error);

  if (failed) {
    throw new AssignmentReaderError(`${fn} failed`, { cause: error });
  }

  if (!isAssignmentRowArray(data)) {
    throw new AssignmentReaderError(`${fn} returned a non-array result`);
  }

  return data;
}

export function createRpcAssignmentReader(
  client: SupabaseClient<Database> | AssignmentRpcClient,
): AssignmentReader {
  return {
    async listActiveAssignments() {
      return assignmentRows(
        "current_user_assignments",
        "from" in client
          ? await client.rpc("current_user_assignments")
          : await client.rpc("current_user_assignments"),
      );
    },
  };
}

export function createRpcSuspendedDonorAssignmentReader(
  client: SupabaseClient<Database> | SuspendedDonorAssignmentRpcClient,
): AssignmentReader {
  return {
    async listActiveAssignments() {
      return assignmentRows(
        "current_user_suspended_donor_assignments",
        "from" in client
          ? await client.rpc("current_user_suspended_donor_assignments")
          : await client.rpc("current_user_suspended_donor_assignments"),
      );
    },
  };
}

export interface ReadErrorCapture {
  readonly reader: AssignmentReader;
  readonly readError: () => object | undefined;
}

export function withReadErrorCause(reader: AssignmentReader): ReadErrorCapture {
  let readError: object | undefined;

  return {
    reader: {
      async listActiveAssignments() {
        try {
          return await reader.listActiveAssignments();
        } catch (error) {
          const cause =
            error instanceof AssignmentReaderError && error.cause !== undefined
              ? error.cause
              : error;

          readError = isObjectValue(cause) ? cause : undefined;
          throw error;
        }
      },
    },
    readError: () => readError,
  };
}
