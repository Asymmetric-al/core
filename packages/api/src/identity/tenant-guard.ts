import { getAdminClient } from "@asym/database/supabase/admin";
import type { WorkflowClaimsClient } from "../workflows/ledger-client";
import { rpcArgs } from "@asym/database/types";
import type {
  Database,
  Json,
  JsonObject,
  RpcArgs,
  RpcClient,
} from "@asym/database/types";
import { z } from "zod";

/**
 * Tenant guard (#2250): the way no-JWT server code runs tenant-scoped database
 * work. Each allow-listed RPC is a public INVOKER wrapper around a SECURITY
 * DEFINER function owned by the NOLOGIN, NOBYPASSRLS role `tenant_guard`, so
 * the work runs under RLS keyed on the transaction-local GUC
 * `app.current_tenant_id`. The atomicity unit is one guarded call.
 * Contract: docs/security/tenant-guard.md.
 */
export class TenantGuardError extends Error {
  constructor(message: string) {
    super(`tenant_guard: ${message}`);
    this.name = "TenantGuardError";
  }
}

type GuardedRpcName =
  | "acquire_workflow_work_claim"
  | "release_workflow_work_claim";

/** RPCs whose SQL function enters the guard and echoes `tenant_id`. */
const GUARDED_RPCS: ReadonlySet<string> = Object.freeze(
  new Set<GuardedRpcName>([
    "acquire_workflow_work_claim",
    "release_workflow_work_claim",
  ]),
);

function isGuardedRpcName(name: string): name is GuardedRpcName {
  return GUARDED_RPCS.has(name);
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface GuardedClient {
  /**
   * Calls an allow-listed guarded RPC with `p_tenant_id` set to the guard
   * tenant. Resolves to the RPC's jsonb result once its `tenant_id` echo
   * matches; throws on a PostgREST error, a missing or mismatched echo, a name
   * outside the allow-list, or a caller-supplied `p_tenant_id` for another
   * tenant.
   */
  rpc: (name: string, args?: JsonObject) => Promise<JsonObject>;
}

const uuidSchema = z.string().regex(UUID_PATTERN);

const acquireClaimArgsSchema = z
  .object({
    p_tenant_id: z.string().optional(),
    p_subject_type: z.string().min(1),
    p_subject_id: z.string().min(1),
    p_claimed_by: z.string().min(1),
    p_ttl_seconds: z.number().optional(),
  })
  .strict();

const releaseClaimArgsSchema = z
  .object({
    p_tenant_id: z.string().optional(),
    p_claim_id: z.string().min(1),
    p_status: z.string().optional(),
  })
  .strict();

type GuardedRpcArgs<Name extends GuardedRpcName> =
  Database["public"]["Functions"][Name]["Args"];

function isJsonObject(value: Json): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: Json | undefined): value is string {
  return typeof value === "string";
}

function canonicalTenantId(value: string): string {
  const parsed = uuidSchema.safeParse(value);

  if (!parsed.success) {
    throw new TenantGuardError("tenant id must be a canonical UUID");
  }

  return parsed.data.toLowerCase();
}

function requireAdminClient() {
  const admin = getAdminClient();

  if (!admin.client) {
    throw new TenantGuardError(admin.error);
  }

  return admin.client;
}

function invokeGuardedRpc(
  client: WorkflowClaimsClient | undefined,
  name: GuardedRpcName,
  rawArgs: JsonObject,
  tenant: string,
) {
  if (name === "acquire_workflow_work_claim") {
    const parsed = acquireClaimArgsSchema.safeParse(rawArgs);

    if (!parsed.success) {
      throw new TenantGuardError(`${name} received invalid arguments`);
    }

    const args = parsed.data;

    const payload: GuardedRpcArgs<"acquire_workflow_work_claim"> = {
      p_tenant_id: tenant,
      p_subject_type: args.p_subject_type,
      p_subject_id: args.p_subject_id,
      p_claimed_by: args.p_claimed_by,
    };

    if (args.p_ttl_seconds !== undefined) {
      payload.p_ttl_seconds = args.p_ttl_seconds;
    }

    const claims: WorkflowClaimsClient = client ?? requireAdminClient();

    return claims.rpc("acquire_workflow_work_claim", payload);
  }

  const parsed = releaseClaimArgsSchema.safeParse(rawArgs);

  if (!parsed.success) {
    throw new TenantGuardError(`${name} received invalid arguments`);
  }

  const args = parsed.data;

  const payload: GuardedRpcArgs<"release_workflow_work_claim"> = {
    p_tenant_id: tenant,
    p_claim_id: args.p_claim_id,
  };

  if (args.p_status !== undefined) {
    payload.p_status = args.p_status;
  }

  const claims: WorkflowClaimsClient = client ?? requireAdminClient();

  return claims.rpc("release_workflow_work_claim", payload);
}

const guardedArgsObjectSchema = z.record(z.string(), z.json().optional());

function sameTenant(value: Json | undefined, tenantId: string): boolean {
  return isString(value) && value.toLowerCase() === tenantId;
}

/**
 * Runs `fn` with a client that can only make guarded calls for `tenantId`.
 * The tenant id is validated before any I/O; errors from `fn` propagate
 * unchanged and nothing is retried. Uses the service-role admin client unless
 * one is passed.
 */
export async function withTenant<T>(
  tenantId: string,
  fn: (guarded: GuardedClient) => T | Promise<T>,
  client?: WorkflowClaimsClient,
): Promise<T> {
  const tenant = canonicalTenantId(tenantId);

  const guarded: GuardedClient = {
    async rpc(name, args = {}) {
      if (!isGuardedRpcName(name)) {
        throw new TenantGuardError(`${name} is not a guarded RPC`);
      }

      const parsedArgs = guardedArgsObjectSchema.safeParse(args);

      if (!parsedArgs.success) {
        throw new TenantGuardError(`${name} received invalid arguments`);
      }

      const safeArgs = parsedArgs.data;

      if (
        safeArgs.p_tenant_id !== undefined &&
        !sameTenant(safeArgs.p_tenant_id, tenant)
      ) {
        throw new TenantGuardError(`${name} was given another tenant`);
      }

      const { data, error } = await invokeGuardedRpc(
        client,
        name,
        safeArgs,
        tenant,
      );

      if (error) {
        throw new Error(error.message);
      }

      const payload = isJsonObject(data) ? data : null;

      if (!payload || !sameTenant(payload.tenant_id, tenant)) {
        throw new TenantGuardError(`${name} did not echo the guard tenant`);
      }

      return payload;
    },
  };

  return await fn(guarded);
}

export interface ReviewPerson {
  readonly assignmentId: string;
  readonly userId: string;
}

type ReviewArgs<
  Name extends
    | "edit_import_problem_rows"
    | "decide_import_address_holder"
    | "decide_import_review_rows"
    | "bring_in_held_import_row"
    | "confirm_import_reversal"
    | "leave_out_held_import_row"
    | "prepare_import_reversal"
    | "read_held_import_rows"
    | "read_held_review_status"
    | "stop_held_review"
    | "read_import_option_values"
    | "read_import_duplicates"
    | "read_import_people"
    | "read_import_people_restrictions"
    | "read_import_reversals"
    | "read_import_review_records"
    | "read_import_review_rows"
    | "read_reversal_items"
    | "resume_import_reversal"
    | "stop_import_reversal",
> = Omit<RpcArgs<Name>, "p_membership_id" | "p_actor_user_id">;

export function openImportReview(
  { assignmentId, userId }: ReviewPerson,
  client?: RpcClient,
) {
  const person = { p_membership_id: assignmentId, p_actor_user_id: userId };

  return {
    fileValues: async (
      importId: string,
      uploadId: string,
      part: "check" | "file" | "header" | "rows",
      {
        readRevision,
        headerRow,
      }: {
        readonly readRevision?: number;
        readonly headerRow?: number;
      } = {},
    ) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "read_import_file_values",
        rpcArgs("read_import_file_values", {
          ...person,
          p_import_id: importId,
          p_upload_id: uploadId,
          p_part: part,
          p_read_revision: readRevision ?? null,
          p_header_row: headerRow ?? null,
        }),
      );
    },
    readValues: async (args: ReviewArgs<"read_import_option_values">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "read_import_option_values",
        rpcArgs("read_import_option_values", { ...args, ...person }),
      );
    },

    readRows: async (args: ReviewArgs<"read_import_review_rows">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "read_import_review_rows",
        rpcArgs("read_import_review_rows", { ...args, ...person }),
      );
    },

    readRecords: async (args: ReviewArgs<"read_import_review_records">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "read_import_review_records",
        rpcArgs("read_import_review_records", { ...args, ...person }),
      );
    },

    readPeople: async (args: ReviewArgs<"read_import_people">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "read_import_people",
        rpcArgs("read_import_people", { ...args, ...person }),
      );
    },

    readRestrictions: async (
      args: ReviewArgs<"read_import_people_restrictions">,
    ) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "read_import_people_restrictions",
        rpcArgs("read_import_people_restrictions", { ...args, ...person }),
      );
    },

    readDuplicates: async (args: ReviewArgs<"read_import_duplicates">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "read_import_duplicates",
        rpcArgs("read_import_duplicates", { ...args, ...person }),
      );
    },

    editRows: async (args: ReviewArgs<"edit_import_problem_rows">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "edit_import_problem_rows",
        rpcArgs("edit_import_problem_rows", { ...args, ...person }),
      );
    },

    decideHolder: async (args: ReviewArgs<"decide_import_address_holder">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "decide_import_address_holder",
        rpcArgs("decide_import_address_holder", { ...args, ...person }),
      );
    },
    decideRows: async (args: ReviewArgs<"decide_import_review_rows">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "decide_import_review_rows",
        rpcArgs("decide_import_review_rows", { ...args, ...person }),
      );
    },

    readHeld: async (args: ReviewArgs<"read_held_import_rows">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "read_held_import_rows",
        rpcArgs("read_held_import_rows", { ...args, ...person }),
      );
    },

    bringInHeld: async (args: ReviewArgs<"bring_in_held_import_row">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "bring_in_held_import_row",
        rpcArgs("bring_in_held_import_row", { ...args, ...person }),
      );
    },

    readHeldStatus: async (args: ReviewArgs<"read_held_review_status">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "read_held_review_status",
        rpcArgs("read_held_review_status", { ...args, ...person }),
      );
    },

    stopHeldReview: async (args: ReviewArgs<"stop_held_review">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "stop_held_review",
        rpcArgs("stop_held_review", { ...args, ...person }),
      );
    },

    leaveOutHeld: async (args: ReviewArgs<"leave_out_held_import_row">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "leave_out_held_import_row",
        rpcArgs("leave_out_held_import_row", { ...args, ...person }),
      );
    },
  };
}

export type ImportReview = ReturnType<typeof openImportReview>;

export function openImportReversal(
  { assignmentId, userId }: ReviewPerson,
  client?: RpcClient,
) {
  const person = { p_membership_id: assignmentId, p_actor_user_id: userId };

  return {
    prepare: async (args: ReviewArgs<"prepare_import_reversal">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "prepare_import_reversal",
        rpcArgs("prepare_import_reversal", { ...args, ...person }),
      );
    },

    confirm: async (args: ReviewArgs<"confirm_import_reversal">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "confirm_import_reversal",
        rpcArgs("confirm_import_reversal", { ...args, ...person }),
      );
    },

    stop: async (args: ReviewArgs<"stop_import_reversal">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "stop_import_reversal",
        rpcArgs("stop_import_reversal", { ...args, ...person }),
      );
    },

    resume: async (args: ReviewArgs<"resume_import_reversal">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "resume_import_reversal",
        rpcArgs("resume_import_reversal", { ...args, ...person }),
      );
    },

    read: async (args: ReviewArgs<"read_import_reversals">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "read_import_reversals",
        rpcArgs("read_import_reversals", { ...args, ...person }),
      );
    },

    readItems: async (args: ReviewArgs<"read_reversal_items">) => {
      const database: RpcClient = client ?? requireAdminClient();

      return await database.rpc(
        "read_reversal_items",
        rpcArgs("read_reversal_items", { ...args, ...person }),
      );
    },
  };
}

export type ImportReversal = ReturnType<typeof openImportReversal>;
