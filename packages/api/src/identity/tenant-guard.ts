import { getAdminClient } from "@asym/database/supabase/admin";
import type { WorkflowClaimsClient } from "../workflows/ledger-client";
import type { Json, JsonObject } from "@asym/database/types";
import { partialRpcArgs } from "@asym/database/types";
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
    p_subject_type: z.string().min(1).optional(),
    p_subject_id: z.string().min(1).optional(),
    p_claimed_by: z.string().min(1).optional(),
    p_ttl_seconds: z.number().optional(),
  })
  .strict();

const releaseClaimArgsSchema = z
  .object({
    p_tenant_id: z.string().optional(),
    p_claim_id: z.string().min(1).optional(),
    p_status: z.string().optional(),
  })
  .strict();

interface AcquireClaimPayload {
  p_subject_type?: string;
  p_subject_id?: string;
  p_claimed_by?: string;
  p_ttl_seconds?: number;
  p_tenant_id: string;
}

interface ReleaseClaimPayload {
  p_claim_id?: string;
  p_status?: string;
  p_tenant_id: string;
}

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
    const payload: AcquireClaimPayload = { p_tenant_id: tenant };

    if (args.p_subject_type !== undefined) {
      payload.p_subject_type = args.p_subject_type;
    }

    if (args.p_subject_id !== undefined) {
      payload.p_subject_id = args.p_subject_id;
    }

    if (args.p_claimed_by !== undefined) {
      payload.p_claimed_by = args.p_claimed_by;
    }

    if (args.p_ttl_seconds !== undefined) {
      payload.p_ttl_seconds = args.p_ttl_seconds;
    }

    const claims: WorkflowClaimsClient = client ?? requireAdminClient();

    return claims.rpc(
      "acquire_workflow_work_claim",
      partialRpcArgs("acquire_workflow_work_claim", payload),
    );
  }

  const parsed = releaseClaimArgsSchema.safeParse(rawArgs);

  if (!parsed.success) {
    throw new TenantGuardError(`${name} received invalid arguments`);
  }

  const args = parsed.data;
  const payload: ReleaseClaimPayload = { p_tenant_id: tenant };

  if (args.p_claim_id !== undefined) {
    payload.p_claim_id = args.p_claim_id;
  }

  if (args.p_status !== undefined) {
    payload.p_status = args.p_status;
  }

  const claims: WorkflowClaimsClient = client ?? requireAdminClient();

  return claims.rpc(
    "release_workflow_work_claim",
    partialRpcArgs("release_workflow_work_claim", payload),
  );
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
