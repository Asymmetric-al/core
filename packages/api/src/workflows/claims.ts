import type { getAdminClient } from "@asym/database/supabase/admin";
import type { JsonObject } from "@asym/database/types";
import { z } from "zod";

import { TenantGuardError, withTenant } from "../identity";

type WorkflowClaimsClient = NonNullable<
  ReturnType<typeof getAdminClient>["client"]
>;

const DEFAULT_CLAIM_TTL_SECONDS = 300;

const acquireWorkClaimPayloadSchema = z.object({
  acquired: z.literal(true),
  claim_id: z.string().nullish(),
  expires_at: z.string().nullish(),
});

const releaseWorkClaimPayloadSchema = z.object({
  released: z.literal(true),
});

/**
 * One guarded claim RPC for `tenantId` (#2250). Guard failures propagate as
 * TenantGuardError; RPC failures keep their `<failure>: <message>` form.
 */
async function guardedClaimRpc<T>(
  client: WorkflowClaimsClient,
  tenantId: string,
  name: string,
  args: JsonObject,
  failure: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  try {
    const raw = await withTenant(
      tenantId,
      (guarded) => guarded.rpc(name, args),
      client,
    );

    const parsed = schema.safeParse(raw);

    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (error instanceof TenantGuardError) {
      throw error;
    }

    throw new Error(
      `${failure}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export interface AcquireWorkClaimInput {
  tenantId: string;
  subject: { type: string; id: string };
  claimedBy: string;
  ttlSeconds?: number;
}

export interface AcquireWorkClaimResult {
  acquired: boolean;
  claimId: string | null;
  expiresAt: string | null;
}

/**
 * Product work claims guard each retryable business effect: manual replay,
 * recovery scans, and workflow retries cannot run the same tenant-scoped work
 * item concurrently. The claim decides whether this attempt may run now;
 * Inngest flow control only reduces pressure.
 */
export async function acquireWorkClaim(
  client: WorkflowClaimsClient,
  input: AcquireWorkClaimInput,
): Promise<AcquireWorkClaimResult> {
  const payload = await guardedClaimRpc(
    client,
    input.tenantId,
    "acquire_workflow_work_claim",
    {
      p_subject_type: input.subject.type,
      p_subject_id: input.subject.id,
      p_claimed_by: input.claimedBy,
      p_ttl_seconds: input.ttlSeconds ?? DEFAULT_CLAIM_TTL_SECONDS,
    },
    "workflow_work_claim_acquire_failed",
    acquireWorkClaimPayloadSchema,
  );

  if (!payload) {
    return { acquired: false, claimId: null, expiresAt: null };
  }

  return {
    acquired: true,
    claimId: payload.claim_id ?? null,
    expiresAt: payload.expires_at ?? null,
  };
}

export interface ReleaseWorkClaimInput {
  /** The tenant that acquired the claim. */
  tenantId: string;
  claimId: string;
  status?: "released" | "expired";
}

export async function releaseWorkClaim(
  client: WorkflowClaimsClient,
  input: ReleaseWorkClaimInput,
): Promise<boolean> {
  const payload = await guardedClaimRpc(
    client,
    input.tenantId,
    "release_workflow_work_claim",
    { p_claim_id: input.claimId, p_status: input.status ?? "released" },
    "workflow_work_claim_release_failed",
    releaseWorkClaimPayloadSchema,
  );

  return payload !== null;
}
