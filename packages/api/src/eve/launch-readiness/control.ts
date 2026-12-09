import { z } from "zod";

import { ApiHttpError } from "../../shared/api-http-error";
import { loadEveGovernanceSnapshot } from "../governance";
import { evaluateEveLaunchReadiness } from "./evaluator";
import { launchRefusal } from "./launch-error";
import { hashEveLaunchManifest } from "./manifest-hash";
import { resolveEveLaunchRuntimeTarget } from "./runtime-target";
import { normalizeEveLaunchManifest } from "./schema";
import {
  createEveLaunchManifestRecord,
  loadActiveEveModelPolicyBinding,
  loadEveLaunchManifest,
} from "./store";
import { commandClient } from "../../posts/command-client";

import type {
  EveLaunchCanaryId,
  EveLaunchManifestDocument,
  EveLaunchManifestRecord,
  EveLaunchPermission,
  EveLaunchReview,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AuthenticatedContext } from "@asym/auth/context";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const reviewResultSchema = z.object({
  createdAt: z.string(),
  decision: z.enum(["approved", "rejected"]),
  manifestId: z.string().uuid(),
  reviewerProfileId: z.string().uuid(),
  reviewerRole: z.enum(["release", "security"]),
  summary: z.string(),
});

const activationResultSchema = z.object({
  launchId: z.string().uuid(),
  stateVersion: z.number().int().positive(),
});

const stateVersionResultSchema = z.object({
  stateVersion: z.number().int().positive(),
});

async function command(
  sessionClient: RequestSessionClient,
  fn: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { data, error } = await commandClient(sessionClient).rpc(fn, args);
  if (error) launchRefusal(error);
  return data;
}

export async function createEveLaunchManifest(input: {
  document: EveLaunchManifestDocument;
  sessionClient: RequestSessionClient;
}): Promise<EveLaunchManifestRecord> {
  const normalized = normalizeEveLaunchManifest(input.document);
  return createEveLaunchManifestRecord({
    contentHash: hashEveLaunchManifest(normalized),
    document: normalized,
    sessionClient: input.sessionClient,
  });
}

export async function grantEveLaunchPermission(input: {
  auth: AuthenticatedContext;
  /** The shared operator check's result (`withOperation`'s `isPlatformOperator()`). */
  platformOperator?: boolean;
  enabled: boolean;
  permission: EveLaunchPermission;
  profileId: string;
  reason: string;
  sessionClient: RequestSessionClient;
}): Promise<void> {
  if (input.platformOperator !== true) {
    throw new ApiHttpError(
      403,
      "Only a platform owner may grant Eve launch permissions.",
    );
  }
  await command(input.sessionClient, "grant_eve_launch_permission", {
    p_profile_id: input.profileId,
    p_permission: input.permission,
    p_enabled: input.enabled,
    p_reason: input.reason,
  });
}

export async function reviewEveLaunchManifest(input: {
  auth: AuthenticatedContext;
  decision: "approved" | "rejected";
  manifestId: string;
  reviewerRole: "release" | "security";
  summary: string;
  sessionClient: RequestSessionClient;
}): Promise<EveLaunchReview> {
  const data = await command(
    input.sessionClient,
    "review_eve_launch_manifest",
    {
      p_manifest_id: input.manifestId,
      p_reviewer_role: input.reviewerRole,
      p_decision: input.decision,
      p_summary: input.summary,
    },
  );
  return reviewResultSchema.parse(data);
}

export async function activateEveLaunchManifest(input: {
  auth: AuthenticatedContext;
  expectedStateVersion: number;
  justification: string;
  manifestId: string;
  sessionClient: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
}): Promise<{ launchId: string; stateVersion: number }> {
  const governance = await loadEveGovernanceSnapshot({
    sessionClient: input.supabaseAdmin ? undefined : input.sessionClient,
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.auth.tenantId,
  });
  if (!governance || governance.stateVersion !== input.expectedStateVersion) {
    throw new ApiHttpError(
      409,
      "Eve governance state changed. Refresh before activation.",
    );
  }
  const activeModelPolicy = await loadActiveEveModelPolicyBinding({
    sessionClient: input.supabaseAdmin ? undefined : input.sessionClient,
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.auth.tenantId,
  });
  const runtimeTarget = resolveEveLaunchRuntimeTarget({
    activeModelPolicy,
    governanceStateVersion: governance.stateVersion,
  });
  if (!runtimeTarget) {
    throw new ApiHttpError(
      503,
      "The deployed Eve launch target is not completely configured.",
    );
  }
  const manifest = await loadEveLaunchManifest({
    manifestId: input.manifestId,
    sessionClient: input.supabaseAdmin ? undefined : input.sessionClient,
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.auth.tenantId,
  });
  if (!manifest) throw new ApiHttpError(404, "Launch manifest was not found.");
  const evaluation = evaluateEveLaunchReadiness({
    document: manifest.document,
  });
  if (
    !evaluation.ready ||
    manifest.status !== "ready" ||
    hashEveLaunchManifest(manifest.document) !== manifest.contentHash ||
    JSON.stringify(runtimeTarget) !== JSON.stringify(manifest.document.target)
  ) {
    throw new ApiHttpError(
      409,
      "The exact deployed Eve target does not have current passing readiness.",
    );
  }
  const attestation = input.supabaseAdmin
    ? await input.supabaseAdmin.rpc("attest_eve_launch_runtime", {
        p_tenant_id: input.auth.tenantId,
        p_manifest_id: input.manifestId,
        p_operator_id: input.auth.userId,
        p_target: runtimeTarget,
      })
    : await commandClient(input.sessionClient).rpc(
        "attest_eve_launch_runtime_for_operator",
        {
          p_tenant_id: input.auth.tenantId,
          p_manifest_id: input.manifestId,
          p_target: runtimeTarget,
        },
      );
  if (attestation.error || typeof attestation.data !== "string") {
    if (attestation.error && "code" in attestation.error) {
      launchRefusal(attestation.error);
    }
    throw new Error("eve_launch_runtime_attestation_failed");
  }
  const data = await command(
    input.sessionClient,
    "activate_eve_launch_manifest",
    {
      p_manifest_id: input.manifestId,
      p_content_hash: manifest.contentHash,
      p_attestation_id: attestation.data,
      p_expected_state_version: input.expectedStateVersion,
      p_justification: input.justification,
    },
  );
  return activationResultSchema.parse(data);
}

export async function engageEveEmergencyOff(input: {
  expectedStateVersion: number;
  reason: string;
  sessionClient: RequestSessionClient;
}): Promise<{ stateVersion: number }> {
  const data = await command(input.sessionClient, "engage_eve_emergency_off", {
    p_expected_state_version: input.expectedStateVersion,
    p_reason: input.reason,
  });
  return stateVersionResultSchema.parse(data);
}

export async function setEveReleaseControl(input: {
  expectedStateVersion: number;
  mode: "clear_emergency" | "disable";
  reason: string;
  sessionClient: RequestSessionClient;
}): Promise<{ stateVersion: number }> {
  const data = await command(input.sessionClient, "set_eve_release_control", {
    p_mode: input.mode,
    p_expected_state_version: input.expectedStateVersion,
    p_reason: input.reason,
  });
  return stateVersionResultSchema.parse(data);
}

export async function closeEveLaunchCanary(input: {
  auth: AuthenticatedContext;
  launchId: string;
  reason: string;
  results: Record<EveLaunchCanaryId, boolean>;
  status: "completed" | "failed";
  sessionClient: RequestSessionClient;
}): Promise<void> {
  await command(input.sessionClient, "close_eve_launch_canary", {
    p_launch_id: input.launchId,
    p_status: input.status,
    p_results: input.results,
    p_reason: input.reason,
  });
}
