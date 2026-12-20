import { z } from "zod";

import { ApiHttpError } from "../shared/api-http-error";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const EVE_REPLAY_BUCKET = "eve-replay-artifacts";

const storageErrorStatusSchema = z.object({
  status: z.number(),
});

function readErrorStatus(cause: unknown): number | undefined {
  const parsed = storageErrorStatusSchema.safeParse(cause);

  return parsed.success ? parsed.data.status : undefined;
}

const EVE_REPLAY_PATH_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]+$/i;

function assertEveReplayPath(
  storagePath: string,
  expectedTenantId?: string,
): string {
  const normalized = storagePath.trim();

  if (
    normalized.includes("..") ||
    !EVE_REPLAY_PATH_RE.test(normalized) ||
    (expectedTenantId !== undefined &&
      !normalized
        .toLowerCase()
        .startsWith(`${expectedTenantId.toLowerCase()}/`))
  ) {
    throw new ApiHttpError(400, "Invalid Eve replay artifact storage path.");
  }

  return normalized;
}

export async function runUploadEveReplayArtifactObject(
  admin: AdminSupabaseClient,
  tenantId: string,
  input: {
    storagePath: string;
    content: string;
    contentType: string;
  },
): Promise<{ error: { message: string } | null }> {
  const path = assertEveReplayPath(input.storagePath, tenantId);

  const { error } = await admin.storage
    .from(EVE_REPLAY_BUCKET)
    .upload(path, input.content, {
      contentType: input.contentType,
      upsert: false,
    });

  return { error: error ? { message: error.message } : null };
}

export async function runRemoveEveReplayArtifactObject(
  admin: AdminSupabaseClient,
  tenantId: string,
  input: {
    storagePath: string;
  },
): Promise<{ error: { message: string; status?: number } | null }> {
  const path = assertEveReplayPath(input.storagePath, tenantId);
  const { error } = await admin.storage.from(EVE_REPLAY_BUCKET).remove([path]);

  return {
    error: error
      ? {
          message: error.message,
          status: readErrorStatus(error),
        }
      : null,
  };
}

export async function runCreateEveReplayArtifactSignedUrl(
  admin: AdminSupabaseClient,
  tenantId: string,
  input: {
    storageBucket: string;
    storagePath: string;
    expiresInSeconds: number;
  },
): Promise<{ signedUrl: string | null; error: { message: string } | null }> {
  if (input.storageBucket !== EVE_REPLAY_BUCKET) {
    throw new ApiHttpError(400, "Invalid Eve replay artifact storage bucket.");
  }

  const path = assertEveReplayPath(input.storagePath, tenantId);
  const ttl = Math.min(Math.max(Math.trunc(input.expiresInSeconds), 1), 300);

  const { data, error } = await admin.storage
    .from(EVE_REPLAY_BUCKET)
    .createSignedUrl(path, ttl);

  return {
    signedUrl: data?.signedUrl ?? null,
    error: error ? { message: error.message } : null,
  };
}

export async function runRemoveExpiredEveReplayArtifactObject(
  admin: AdminSupabaseClient,
  input: {
    storageBucket: string;
    storagePath: string;
  },
): Promise<{ error: { message: string; status?: number } | null }> {
  if (input.storageBucket !== EVE_REPLAY_BUCKET) {
    throw new ApiHttpError(400, "Invalid Eve replay artifact storage bucket.");
  }

  const path = assertEveReplayPath(input.storagePath);
  const { error } = await admin.storage.from(EVE_REPLAY_BUCKET).remove([path]);

  return {
    error: error
      ? {
          message: error.message,
          status: readErrorStatus(error),
        }
      : null,
  };
}
