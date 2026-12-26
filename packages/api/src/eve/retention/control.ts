import { z } from "zod";

import { runEveRetentionSteps } from "./expiry";
import type { EveRetentionRemoveStorageObject } from "./expiry";
import { staffRefusalError } from "../../identity/staff-refusal";
import { commandClient } from "../../posts/command-client";
import type { CommandRefusal } from "../../posts/command-client";
import { ApiHttpError } from "../../shared/api-http-error";
import {
  parseBoundedReplayJson,
  redactEveArtifactText,
  redactEveReplayValue,
  summarizeEveAuditValue,
} from "../audit/redaction";

import type {
  EveArtifactKind,
  EveRetentionHoldType,
  EveRetentionScopeType,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AuthenticatedContext } from "@asym/auth/context";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { rpcArgs } from "@asym/database/types";

const BUCKET = "eve-replay-artifacts";
const MAX_ARTIFACT_BYTES = 5_000_000;

function mapError(error: CommandRefusal | null): never {
  const message = error?.message ?? "eve_retention_mutation_failed";
  const refusal = error ? staffRefusalError(error) : null;

  if (refusal) {
    throw refusal;
  }

  if (error?.code === "42501" || error?.code === "22004") {
    throw new ApiHttpError(403, "You cannot manage Eve retention here.");
  }

  if (message.includes("eve_replay_run_owner_mismatch")) {
    throw new ApiHttpError(403, "Replay run ownership could not be verified.");
  }

  if (message.includes("missing_eve_replay_artifact")) {
    throw new ApiHttpError(404, "Replay artifact was not found.");
  }

  if (message.includes("missing_eve_retention_category")) {
    throw new ApiHttpError(404, "Retention category was not found.");
  }

  if (message.includes("missing_eve_retention_hold")) {
    throw new ApiHttpError(404, "Retention hold was not found.");
  }

  if (error?.code === "23505" || message.includes("duplicate key")) {
    throw new ApiHttpError(409, "An active hold already covers that target.");
  }

  if (message.includes("eve_replay_artifact_deletion_in_progress")) {
    throw new ApiHttpError(
      409,
      "Replay artifact deletion is already in progress.",
    );
  }

  if (
    error?.code === "22023" ||
    message.includes("invalid_eve") ||
    message.includes("violates check")
  ) {
    throw new ApiHttpError(400, "The retention request is invalid.");
  }

  throw new Error(message);
}

const answeredText = z.string().min(1);

const pendingArtifactAnswer = z.object({
  artifactId: answeredText,
  storagePath: answeredText,
  expiresAt: answeredText,
});

const heldAnswer = z.object({ holdId: answeredText });

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}

function redactArtifactContent(kind: EveArtifactKind, content: string): string {
  if (kind === "debug") {
    return redactEveArtifactText(content);
  }

  try {
    return JSON.stringify(
      redactEveReplayValue(parseBoundedReplayJson(content)),
    );
  } catch {
    throw new ApiHttpError(
      400,
      "Replay and gateway artifacts must be valid JSON.",
    );
  }
}

async function uploadArtifactContent(input: {
  content: string;
  contentType: string;
  storage?: EveReplayArtifactStorageAdapter;
  storagePath: string;
  supabaseAdmin?: AdminSupabaseClient;
}): Promise<{ error: { message: string } | null }> {
  if (input.storage) {
    return await input.storage.upload({
      storagePath: input.storagePath,
      content: input.content,
      contentType: input.contentType,
    });
  }

  if (input.supabaseAdmin) {
    return await input.supabaseAdmin.storage
      .from(BUCKET)
      .upload(input.storagePath, input.content, {
        contentType: input.contentType,
        upsert: false,
      });
  }

  return { error: { message: "Replay artifact storage unavailable." } };
}

async function removeArtifactContent(input: {
  storage?: EveReplayArtifactStorageAdapter;
  storagePath: string;
  supabaseAdmin?: AdminSupabaseClient;
}): Promise<{ error: { message: string } | null }> {
  if (input.storage) {
    return await input.storage.remove({ storagePath: input.storagePath });
  }

  if (input.supabaseAdmin) {
    return await input.supabaseAdmin.storage
      .from(BUCKET)
      .remove([input.storagePath]);
  }

  return { error: { message: "Replay artifact storage unavailable." } };
}

export interface EveReplayArtifactStorageAdapter {
  upload: (input: {
    storagePath: string;
    content: string;
    contentType: string;
  }) => Promise<{ error: { message: string } | null }>;
  remove: (input: {
    storagePath: string;
  }) => Promise<{ error: { message: string; status?: number } | null }>;
}

export async function storeEveReplayArtifact(input: {
  artifactKind: EveArtifactKind;
  content: string;
  redactedSummary: string;
  runId?: string;
  sessionClient: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
  storage?: EveReplayArtifactStorageAdapter;
}) {
  if (input.artifactKind === "gateway_telemetry") {
    throw new ApiHttpError(
      400,
      "Gateway telemetry is metadata-only and cannot store artifact bodies.",
    );
  }

  const redactedContent = redactArtifactContent(
    input.artifactKind,
    input.content,
  );

  const encoded = new TextEncoder().encode(redactedContent);

  if (encoded.byteLength > MAX_ARTIFACT_BYTES) {
    throw new ApiHttpError(
      400,
      "Replay artifact bodies cannot exceed 5,000,000 bytes.",
    );
  }

  const caller = commandClient(input.sessionClient);

  const { data: prepared, error: prepareError } = await caller.rpc(
    "prepare_eve_replay_artifact",
    rpcArgs("prepare_eve_replay_artifact", {
      p_run_id: input.runId ?? null,
      p_artifact_kind: input.artifactKind,
      p_redacted_summary: summarizeEveAuditValue(input.redactedSummary),
    }),
  );

  const parsedPending = pendingArtifactAnswer.safeParse(prepared);

  if (prepareError || !parsedPending.success) {
    return mapError(prepareError);
  }

  const pending = parsedPending.data;

  const abandon = () =>
    caller.rpc("abandon_eve_replay_artifact", {
      p_artifact_id: pending.artifactId,
    });

  const contentType =
    input.artifactKind === "debug" ? "text/plain" : "application/json";

  const sha256 = toHex(await crypto.subtle.digest("SHA-256", encoded));
  let uploadResult: { error: { message: string } | null };

  try {
    uploadResult = await uploadArtifactContent({
      storage: input.storage,
      supabaseAdmin: input.supabaseAdmin,
      storagePath: pending.storagePath,
      content: redactedContent,
      contentType,
    });
  } catch (error) {
    if (error instanceof ApiHttpError) {
      await abandon();
    }

    throw error;
  }

  if (uploadResult.error) {
    await abandon();
    throw new Error(uploadResult.error.message);
  }

  const { error: completeError } = await caller.rpc(
    "complete_eve_replay_artifact",
    {
      p_artifact_id: pending.artifactId,
      p_content_type: contentType,
      p_byte_size: encoded.byteLength,
      p_sha256: sha256,
    },
  );

  if (completeError) {
    const cleanupResult = await removeArtifactContent({
      storage: input.storage,
      supabaseAdmin: input.supabaseAdmin,
      storagePath: pending.storagePath,
    });

    if (cleanupResult.error) {
      throw new Error("eve_replay_artifact_storage_cleanup_failed", {
        cause: cleanupResult.error,
      });
    }

    await abandon();
    mapError(completeError);
  }

  return {
    artifactId: pending.artifactId,
    expiresAt: pending.expiresAt,
    byteSize: encoded.byteLength,
    sha256,
  };
}

export async function createEveReplayDownload(input: {
  artifactId: string;
  auth: AuthenticatedContext;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
  createSignedUrl?: (input: {
    storageBucket: string;
    storagePath: string;
    expiresInSeconds: number;
  }) => Promise<{
    signedUrl: string | null;
    error: { message: string } | null;
  }>;
}) {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve retention store client is unavailable.");
  }

  const { data: artifact, error } = await client
    .from("eve_replay_artifacts")
    .select("storage_bucket, storage_path")
    .eq("id", input.artifactId)
    .eq("tenant_id", input.auth.tenantId)
    .eq("owner_profile_id", input.auth.profileId)
    .eq("status", "available")
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  if (!artifact) {
    throw new ApiHttpError(404, "Replay artifact was not found.");
  }

  if (input.createSignedUrl) {
    const signed = await input.createSignedUrl({
      storageBucket: artifact.storage_bucket,
      storagePath: artifact.storage_path,
      expiresInSeconds: 60,
    });

    if (signed.error || !signed.signedUrl) {
      throw new Error(
        signed.error?.message ?? "signed_download_creation_failed",
      );
    }

    return { downloadUrl: signed.signedUrl, expiresInSeconds: 60 };
  }

  if (!input.supabaseAdmin) {
    throw new Error("signed_download_creation_failed");
  }

  const { data, error: signedError } = await input.supabaseAdmin.storage
    .from(artifact.storage_bucket)
    .createSignedUrl(artifact.storage_path, 60);

  if (signedError || !data?.signedUrl) {
    throw new Error(signedError?.message ?? "signed_download_creation_failed");
  }

  return { downloadUrl: data.signedUrl, expiresInSeconds: 60 };
}

export async function setEveRetentionHold(input: {
  holdType: EveRetentionHoldType;
  reason: string;
  scopeType: EveRetentionScopeType;
  sessionClient: RequestSessionClient;
  targetId: string;
}) {
  const { data, error } = await commandClient(input.sessionClient).rpc(
    "set_eve_retention_hold",
    {
      p_hold_type: input.holdType,
      p_scope_type: input.scopeType,
      p_target_id: input.targetId,
      p_reason: summarizeEveAuditValue(input.reason),
    },
  );

  const answer = heldAnswer.safeParse(data);

  if (error || !answer.success) {
    return mapError(error);
  }

  return answer.data.holdId;
}

export async function clearEveRetentionHold(input: {
  holdId: string;
  reason: string;
  sessionClient: RequestSessionClient;
}) {
  const { error } = await commandClient(input.sessionClient).rpc(
    "clear_eve_retention_hold",
    {
      p_hold_id: input.holdId,
      p_reason: summarizeEveAuditValue(input.reason),
    },
  );

  if (error) {
    mapError(error);
  }
}

export async function runEveRetentionExpiry(input: {
  auth: AuthenticatedContext;
  limit: number;
  /** The shared operator check's result (`withOperation`'s `isPlatformOperator()`). */
  platformOperator?: boolean;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
  removeStorageObject?: EveRetentionRemoveStorageObject;
}) {
  // A platform gate (AL-2675 WP2c): the shared operator check, not a role name.
  if (input.platformOperator !== true) {
    throw new ApiHttpError(
      403,
      "Only a platform operator can run global retention expiry.",
    );
  }

  return await runEveRetentionSteps({
    limit: input.limit,
    sessionClient: input.sessionClient,
    supabaseAdmin: input.supabaseAdmin,
    removeStorageObject: input.removeStorageObject,
  });
}
