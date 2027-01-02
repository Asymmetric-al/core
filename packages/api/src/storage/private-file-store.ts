import { createHash } from "node:crypto";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { rangeReplyOf } from "@asym/database/supabase/range-replies";
import { z } from "zod";

import {
  fileAnswer,
  fileFault,
  fileNotFound,
  fileNotPermitted,
  fileRefusal,
} from "../files/commands";
import {
  FILE_EDGE_BYTES,
  contentMatchesType,
  isFileContentType,
  isPlainText,
} from "../files/content-type";
import type { FileMarks } from "../files/content-type";
import type { OpenedFile } from "../files/download";
import type { FileKindRule } from "../files/kinds";
import type { CommandClient } from "../posts/command-client";
import { ApiHttpError } from "../shared/api-http-error";

const CLEANUP_BATCH = 100;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const MISSING_OBJECT = /^(?:object not found|no such (?:key|object))\.?$/i;

const locationSchema = z.object({
  bucket: z.string().min(1),
  object_key: z.string().min(1),
});

type Location = z.infer<typeof locationSchema>;

const contentTypeSchema = z.string().refine(isFileContentType);

const startedSchema = locationSchema.extend({ file_id: z.guid() });

const unkeptSchema = locationSchema.extend({
  content_type: contentTypeSchema,
  byte_size: z.number().int().positive(),
  object_generation: z.string().min(1).nullable(),
});

const sha256Schema = z.string().regex(/^[\da-f]{64}$/);

const pendingSchema = z.discriminatedUnion("status", [
  unkeptSchema.extend({ status: z.literal("uploading") }),
  unkeptSchema.extend({ status: z.literal("checked"), sha256: sha256Schema }),
  z.object({ status: z.literal("ready") }),
]);

const openedSchema = z.discriminatedUnion("opened", [
  locationSchema.extend({
    opened: z.literal(true),
    file_name: z.string(),
    content_type: contentTypeSchema,
    byte_size: z.number().int().positive(),
    sha256: sha256Schema,
  }),
  z.object({ opened: z.literal(false), refusal: z.string() }),
]);

const claimSchema = locationSchema
  .extend({ attempt: z.number().int().positive() })
  .nullable();

const discardedSchema = z.object({ discarded: z.boolean() });

export interface PrivateFileRequest {
  fileName: string;
  contentType: string;
  byteSize: number;
}

export interface UploadedFile {
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

function requireOwnObject(
  rule: FileKindRule,
  fileId: string,
  { bucket, object_key: key }: Location,
): void {
  const [tenant = ""] = key.split("/");

  if (
    bucket !== rule.bucket ||
    !UUID.test(fileId) ||
    !UUID.test(tenant) ||
    key !== `${tenant}/${fileId}`
  ) {
    throw new Error("A private file command named another object.");
  }
}

export function storageFault(fault: string): ApiHttpError {
  return new ApiHttpError(
    503,
    "File storage is unavailable.",
    undefined,
    "file_storage_unavailable",
    { cause: new Error(`Storage failed with ${fault}.`) },
  );
}

const storageUnavailable = (status?: number) =>
  storageFault(status === undefined ? "no status" : `status ${status}`);

export async function runStartPrivateFile(
  admin: AdminSupabaseClient,
  session: CommandClient,
  rule: FileKindRule,
  request: PrivateFileRequest,
): Promise<{ fileId: string; uploadUrl: string }> {
  const file = fileAnswer(
    await session.rpc(rule.commands.start, {
      p_file_name: request.fileName,
      p_content_type: request.contentType,
      p_byte_size: request.byteSize,
    }),
    startedSchema,
  );

  requireOwnObject(rule, file.file_id, file);

  const { data, error } = await admin.storage
    .from(file.bucket)
    .createSignedUploadUrl(file.object_key, { upsert: false });

  if (error) {
    throw storageUnavailable(error.status);
  }

  return { fileId: file.file_id, uploadUrl: data.signedUrl };
}

export interface ByteRange {
  readonly from: number;
  readonly to: number;
  readonly size: number;
}

export class StoredFileChangedError extends Error {
  override name = "StoredFileChangedError";
}

const CONTENT_RANGE = /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15})$/;

function rangeProblem(
  body: ReadableStream,
  { from, to, size }: ByteRange,
): Error | null {
  const reply = rangeReplyOf(body);

  if (reply?.status !== 206) {
    return storageUnavailable(reply?.status);
  }

  const answered = CONTENT_RANGE.exec(reply.headers.get("content-range") ?? "");

  if (!answered) {
    return storageFault("no range of a known size");
  }

  const [first, last, total] = answered.slice(1).map(Number);

  if (total !== size) {
    return new StoredFileChangedError("A stored file has another size.");
  }

  return first === from && last === to - 1
    ? null
    : storageFault("another range than the one asked for");
}

export async function openBytes(
  admin: AdminSupabaseClient,
  { bucket, object_key: key }: Location,
  range?: ByteRange,
): Promise<ReadableStream<Uint8Array> | null> {
  const files = admin.storage.from(bucket);

  if (range) {
    files.setHeader("range", `bytes=${range.from}-${range.to - 1}`);
  }

  const { data, error } = await files.download(key).asStream();

  if (!error) {
    const problem = range ? rangeProblem(data, range) : null;

    if (problem) {
      await data.cancel().catch(() => null);

      throw problem;
    }

    return data;
  }

  if (MISSING_OBJECT.test(error.message)) {
    return null;
  }

  if (range && (error.status === 416 || error.statusCode === "416")) {
    throw new StoredFileChangedError("A stored file is shorter than it was.");
  }

  throw storageUnavailable(error.status);
}

async function measure(body: ReadableStream<Uint8Array>, limit: number) {
  const hash = createHash("sha256");
  let byteSize = 0;
  let head = Buffer.alloc(0);
  let tail = Buffer.alloc(0);
  let plainText = true;

  for await (const chunk of body) {
    byteSize += chunk.byteLength;

    if (byteSize > limit) {
      return null;
    }

    hash.update(chunk);
    plainText &&= isPlainText(chunk);

    if (head.byteLength < FILE_EDGE_BYTES) {
      head = Buffer.concat([head, chunk]).subarray(0, FILE_EDGE_BYTES);
    }

    tail = Buffer.concat([tail, chunk.subarray(-FILE_EDGE_BYTES)]).subarray(
      -FILE_EDGE_BYTES,
    );
  }

  const marks: FileMarks = { head, tail, plainText };

  return { byteSize, sha256: hash.digest("hex"), marks };
}

async function measureStored(body: ReadableStream<Uint8Array>, limit: number) {
  try {
    return await measure(body, limit);
  } catch {
    throw storageUnavailable();
  }
}

export async function runCheckPrivateFile(
  admin: AdminSupabaseClient,
  session: CommandClient,
  rule: FileKindRule,
  fileId: string,
): Promise<void> {
  const file = fileAnswer(
    await session.rpc(rule.commands.pending, { p_file_id: fileId }),
    pendingSchema,
  );

  if (file.status === "ready") {
    return;
  }

  requireOwnObject(rule, fileId.toLowerCase(), file);

  if (file.status !== "uploading") {
    return;
  }

  const generation = file.object_generation;
  const body = generation === null ? null : await openBytes(admin, file);

  if (!body) {
    throw new ApiHttpError(
      409,
      "The file has not arrived. Upload it again.",
      undefined,
      "file_not_uploaded",
    );
  }

  const found = await measureStored(body, file.byte_size);

  if (
    found?.byteSize !== file.byte_size ||
    !contentMatchesType(found.marks, file.content_type)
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
    p_object_generation: generation,
  });

  if (error) {
    throw error.code === "42501"
      ? fileFault("The server may not record a checked file.")
      : fileRefusal(error);
  }
}

async function collect(body: ReadableStream<Uint8Array>, limit: number) {
  const hash = createHash("sha256");
  const chunks: Uint8Array[] = [];
  let byteSize = 0;

  try {
    for await (const chunk of body) {
      byteSize += chunk.byteLength;

      if (byteSize > limit) {
        return null;
      }

      hash.update(chunk);
      chunks.push(chunk);
    }
  } catch {
    throw storageUnavailable();
  }

  return { bytes: Buffer.concat(chunks), sha256: hash.digest("hex") };
}

export async function runReadUploadedPrivateFile(
  admin: AdminSupabaseClient,
  session: CommandClient,
  rule: FileKindRule,
  fileId: string,
): Promise<UploadedFile> {
  const file = fileAnswer(
    await session.rpc(rule.commands.pending, { p_file_id: fileId }),
    pendingSchema,
  );

  if (file.status !== "checked") {
    throw fileRefusal({
      code: "55000",
      message:
        file.status === "ready" ? "file_already_kept" : "file_not_checked",
    });
  }

  requireOwnObject(rule, fileId.toLowerCase(), file);

  const body = await openBytes(admin, file);
  const found = body && (await collect(body, file.byte_size));

  if (found?.sha256 !== file.sha256) {
    throw fileRefusal({ code: "55000", message: "file_changed" });
  }

  return found;
}

export function onlyTheRecordedBytes(
  byteSize: number,
  sha256: string,
  from = 0,
  to = byteSize,
) {
  const hash = createHash("sha256");
  let received = 0;
  let held: Uint8Array | null = null;

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const at = received;
      received += chunk.byteLength;

      if (received > byteSize) {
        throw new Error("A private file is longer than its record.");
      }

      hash.update(chunk);

      const sent = chunk.subarray(Math.max(0, from - at), Math.max(0, to - at));

      if (sent.byteLength === 0) {
        return;
      }

      if (held) {
        controller.enqueue(held);
      }

      held = sent;
    },
    flush(controller) {
      if (received !== byteSize || hash.digest("hex") !== sha256) {
        throw new Error("A private file differs from its record.");
      }

      if (held) {
        controller.enqueue(held);
      }
    },
  });
}

export async function runOpenPrivateFile(
  admin: AdminSupabaseClient,
  session: CommandClient,
  rule: FileKindRule,
  fileId: string,
): Promise<OpenedFile> {
  const file = fileAnswer(
    await session.rpc(rule.commands.open, { p_file_id: fileId }),
    openedSchema,
  );

  if (!file.opened) {
    throw file.refusal === "not_permitted"
      ? fileNotPermitted()
      : fileNotFound();
  }

  requireOwnObject(rule, fileId.toLowerCase(), file);

  const body = await openBytes(admin, file);

  if (!body) {
    throw new Error("The bytes of a private file are missing.");
  }

  return {
    body: body.pipeThrough(onlyTheRecordedBytes(file.byte_size, file.sha256)),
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
