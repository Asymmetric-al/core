import { getAdminClient } from "@asym/database/supabase/admin";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { partialRpcArgs } from "@asym/database/types";

import { isRecord } from "../shared/json-coerce";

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
  rpc(
    name: string,
    args?: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
}

function canonicalTenantId(value: unknown): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new TenantGuardError("tenant id must be a canonical UUID");
  }

  return value.toLowerCase();
}

function optionalGuardedStringArg(
  rpcName: GuardedRpcName,
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];

  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string" || value.length === 0) {
    throw new TenantGuardError(`${rpcName} requires a non-empty string ${key}`);
  }

  return value;
}

function assertAllowedGuardedKeys(
  rpcName: GuardedRpcName,
  args: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): void {
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) {
      throw new TenantGuardError(
        `${rpcName} received unexpected argument ${key}`,
      );
    }
  }
}

const ACQUIRE_CLAIM_ARGS = new Set([
  "p_tenant_id",
  "p_subject_type",
  "p_subject_id",
  "p_claimed_by",
  "p_ttl_seconds",
]);

const RELEASE_CLAIM_ARGS = new Set(["p_tenant_id", "p_claim_id", "p_status"]);

function invokeGuardedRpc(
  resolveClient: () => AdminSupabaseClient,
  name: GuardedRpcName,
  args: Record<string, unknown>,
  tenant: string,
) {
  if (name === "acquire_workflow_work_claim") {
    assertAllowedGuardedKeys(name, args, ACQUIRE_CLAIM_ARGS);

    const subjectType = optionalGuardedStringArg(name, args, "p_subject_type");
    const subjectId = optionalGuardedStringArg(name, args, "p_subject_id");
    const claimedBy = optionalGuardedStringArg(name, args, "p_claimed_by");
    const ttlSeconds = args.p_ttl_seconds;

    if (
      ttlSeconds !== undefined &&
      (typeof ttlSeconds !== "number" || !Number.isFinite(ttlSeconds))
    ) {
      throw new TenantGuardError(
        `${name} requires a finite number p_ttl_seconds`,
      );
    }

    const payload: Partial<{
      p_subject_type: string;
      p_subject_id: string;
      p_claimed_by: string;
      p_ttl_seconds: number;
      p_tenant_id: string;
    }> = { p_tenant_id: tenant };

    if (subjectType !== undefined) {
      payload.p_subject_type = subjectType;
    }

    if (subjectId !== undefined) {
      payload.p_subject_id = subjectId;
    }

    if (claimedBy !== undefined) {
      payload.p_claimed_by = claimedBy;
    }

    if (ttlSeconds !== undefined) {
      payload.p_ttl_seconds = ttlSeconds;
    }

    return resolveClient().rpc(
      "acquire_workflow_work_claim",
      partialRpcArgs("acquire_workflow_work_claim", payload),
    );
  }

  assertAllowedGuardedKeys(name, args, RELEASE_CLAIM_ARGS);

  const claimId = optionalGuardedStringArg(name, args, "p_claim_id");
  const status = args.p_status;

  if (status !== undefined && typeof status !== "string") {
    throw new TenantGuardError(`${name} requires a string p_status`);
  }

  const payload: Partial<{
    p_claim_id: string;
    p_status: string;
    p_tenant_id: string;
  }> = { p_tenant_id: tenant };

  if (claimId !== undefined) {
    payload.p_claim_id = claimId;
  }

  if (status !== undefined) {
    payload.p_status = status;
  }

  return resolveClient().rpc(
    "release_workflow_work_claim",
    partialRpcArgs("release_workflow_work_claim", payload),
  );
}

function sameTenant(value: unknown, tenantId: string): boolean {
  return typeof value === "string" && value.toLowerCase() === tenantId;
}

/**
 * Runs `fn` with a client that can only make guarded calls for `tenantId`.
 * The tenant id is validated before any I/O; errors from `fn` propagate
 * unchanged and nothing is retried. Uses the service-role admin client unless
 * one is passed.
 */
export async function withTenant<T>(
  tenantId: unknown,
  fn: (guarded: GuardedClient) => T | Promise<T>,
  client?: AdminSupabaseClient,
): Promise<T> {
  const tenant = canonicalTenantId(tenantId);

  const resolveClient = (): AdminSupabaseClient => {
    if (client) {
      return client;
    }

    const admin = getAdminClient();

    if (!admin.client) {
      throw new TenantGuardError(admin.error);
    }

    return admin.client;
  };

  const guarded: GuardedClient = {
    async rpc(name, args = {}) {
      if (!isGuardedRpcName(name)) {
        throw new TenantGuardError(`${name} is not a guarded RPC`);
      }

      if (
        args.p_tenant_id !== undefined &&
        !sameTenant(args.p_tenant_id, tenant)
      ) {
        throw new TenantGuardError(`${name} was given another tenant`);
      }

      const { data, error } = await invokeGuardedRpc(
        resolveClient,
        name,
        args,
        tenant,
      );

      if (error) {
        throw new Error(error.message);
      }

      const payload = isRecord(data) ? data : null;

      if (!payload || !sameTenant(payload.tenant_id, tenant)) {
        throw new TenantGuardError(`${name} did not echo the guard tenant`);
      }

      return payload;
    },
  };

  return await fn(guarded);
}
