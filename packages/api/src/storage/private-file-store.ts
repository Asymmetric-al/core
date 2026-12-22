import { createHash } from "node:crypto";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { z } from "zod";

import { fileAnswer, fileRefusal } from "../files/commands";
import {
  FILE_EDGE_BYTES,
  contentMatchesType,
  isFileContentType,
} from "../files/content-type";
import type { FileEdges } from "../files/content-type";
import type { OpenedFile } from "../files/download";
import { FILE_KINDS } from "../files/kinds";
import type { FileKind } from "../files/kinds";
import type { RequestSessionClient } from "../shared/request-session-client";
import { ApiHttpError } from "../shared/api-http-error";
import { isNotStored } from "./receipt-file-store";

const CLEANUP_BATCH = 100;

const locationSchema = z.object({
  bucket: z.string().min(1),
  object_key: z.string().min(1),
});

type Location = z.infer<typeof locationSchema>;

const contentTypeSchema = z.string().refine(isFileContentType);

const startedSchema = locationSchema.extend({ file_id: z.uuid() });

const pendingSchema = locationSchema.extend({
  content_type: contentTypeSchema,
  byte_size: z.number().int().positive(),
  status: z.enum(["uploading", "checked", "ready"]),
});

const openedSchema = locationSchema.extend({
  file_name: z.string(),
  content_type: contentTypeSchema,
  byte_size: z.number().int().positive(),
});

const claimSchema = locationSchema
  .extend({ attempt: z.number().int().positive() })
  .nullable();

const discardedSchema = z.object({ discarded: z.boolean() });

export type FileSession = Pick<RequestSessionClient, "rpc">;

export interface PrivateFileRequest {
  fileName: string;
  contentType: string;
  byteSize: number;
}

export async function runStartPrivateFile(
  admin: AdminSupabaseClient,
  session: FileSession,
  kind: FileKind,
  request: PrivateFileRequest,
): Promise<{ fileId: string; uploadUrl: string }> {
  const file = fileAnswer(
    await session.rpc(FILE_KINDS[kind].commands.start, {
      p_file_name: request.fileName,
      p_content_type: request.contentType,
      p_byte_size: request.byteSize,
    }),
    startedSchema,
  );

  const { data, error } = await admin.storage
    .from(file.bucket)
    .createSignedUploadUrl(file.object_key, { upsert: false });

  if (error) {
    throw new Error("Failed to open an upload for a private file.", {
      cause: error,
    });
  }

  return { fileId: file.file_id, uploadUrl: data.signedUrl };
}

async function openBytes(
  admin: AdminSupabaseClient,
  { bucket, object_key: key }: Location,
): Promise<ReadableStream<Uint8Array> | null> {
  const { data, error } = await admin.storage
    .from(bucket)
    .download(key)
    .asStream();

  if (!error) {
    return data;
  }

  if (isNotStored(error)) {
    return null;
  }

  throw new Error("Failed to read a private file.", { cause: error });
}

async function measure(body: ReadableStream<Uint8Array>, limit: number) {
  const hash = createHash("sha256");
  let byteSize = 0;
  let head = Buffer.alloc(0);
  let tail = Buffer.alloc(0);

  for await (const chunk of body) {
    byteSize += chunk.byteLength;

    if (byteSize > limit) {
      return null;
    }

    hash.update(chunk);

    if (head.byteLength < FILE_EDGE_BYTES) {
      head = Buffer.concat([head, chunk]).subarray(0, FILE_EDGE_BYTES);
    }

    tail = Buffer.concat([tail, chunk.subarray(-FILE_EDGE_BYTES)]).subarray(
      -FILE_EDGE_BYTES,
    );
  }

  const edges: FileEdges = { head, tail };

  return { byteSize, sha256: hash.digest("hex"), edges };
}

export async function runCheckPrivateFile(
  admin: AdminSupabaseClient,
  session: FileSession,
  kind: FileKind,
  fileId: string,
): Promise<void> {
  const file = fileAnswer(
    await session.rpc(FILE_KINDS[kind].commands.pending, { p_file_id: fileId }),
    pendingSchema,
  );

  if (file.status !== "uploading") {
    return;
  }

  const body = await openBytes(admin, file);

  if (!body) {
    throw new ApiHttpError(
      409,
      "The file has not arrived. Upload it again.",
      undefined,
      "file_not_uploaded",
    );
  }

  const found = await measure(body, file.byte_size);

  if (
    found?.byteSize !== file.byte_size ||
    !contentMatchesType(found.edges, file.content_type)
  ) {
    const { error } = await admin.rpc("discard_file", {
      p_file_id: fileId,
      p_reason: "refused",
    });

    if (error) {
      throw fileRefusal(error);
    }

    throw new ApiHttpError(
      422,
      "The content of this file does not match its type or size.",
      undefined,
      "file_content_differs",
    );
  }

  const { error } = await admin.rpc("record_checked_file", {
    p_file_id: fileId,
    p_content_type: file.content_type,
    p_byte_size: found.byteSize,
    p_sha256: found.sha256,
  });

  if (error) {
    throw fileRefusal(error);
  }
}

export async function runOpenPrivateFile(
  admin: AdminSupabaseClient,
  session: FileSession,
  kind: FileKind,
  fileId: string,
): Promise<OpenedFile> {
  const file = fileAnswer(
    await session.rpc(FILE_KINDS[kind].commands.open, { p_file_id: fileId }),
    openedSchema,
  );

  const body = await openBytes(admin, file);

  if (!body) {
    throw new Error("The bytes of a private file are missing.");
  }

  return {
    body,
    fileName: file.file_name,
    contentType: file.content_type,
    byteSize: file.byte_size,
  };
}

async function deleteBytes(
  admin: AdminSupabaseClient,
  { bucket, object_key: key }: Location,
): Promise<string | null> {
  const files = admin.storage.from(bucket);
  const removal = await files.remove([key]);

  if (removal.error) {
    return "storage_remove_failed";
  }

  try {
    const { data: present } = await files.exists(key);

    return present ? "storage_still_present" : null;
  } catch {
    return "storage_verify_failed";
  }
}

async function removeBytes(
  admin: AdminSupabaseClient,
  fileId: string,
): Promise<boolean> {
  const claim = fileAnswer(
    await admin.rpc("claim_file_removal", { p_file_id: fileId }),
    claimSchema,
  );

  if (!claim) {
    return false;
  }

  const problem = await deleteBytes(admin, claim);

  const { error } = await admin.rpc("finish_file_removal", {
    p_file_id: fileId,
    p_attempt: claim.attempt,
    p_problem: problem,
  });

  if (error) {
    throw fileRefusal(error);
  }

  if (problem !== null) {
    throw new Error(problem);
  }

  return true;
}

export interface PrivateFileCleanup {
  discarded: number;
  removed: number;
}

export async function runCleanUpPrivateFiles(
  admin: AdminSupabaseClient,
): Promise<PrivateFileCleanup> {
  const { data: due, error } = await admin.rpc("due_file_cleanup", {
    p_limit: CLEANUP_BATCH,
  });

  if (error) {
    throw fileRefusal(error);
  }

  const done: PrivateFileCleanup = { discarded: 0, removed: 0 };
  const failures: unknown[] = [];

  for (const { file_id: fileId, task } of due) {
    try {
      if (task === "discard") {
        const { discarded } = fileAnswer(
          await admin.rpc("discard_file", {
            p_file_id: fileId,
            p_reason: "abandoned",
          }),
          discardedSchema,
        );

        if (!discarded) {
          continue;
        }

        done.discarded += 1;
      }

      if (await removeBytes(admin, fileId)) {
        done.removed += 1;
      }
    } catch (error_) {
      failures.push(error_);
    }
  }

  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `${failures.length} of ${due.length} file cleanup steps failed.`,
    );
  }

  return done;
}
