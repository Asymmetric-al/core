import { z } from "zod";

import {
  MEDIA_ALLOWED_MIME_TYPES,
  MEDIA_MAX_BYTES,
} from "../../storage/media-constants";

const optionalText = z
  .string()
  .trim()
  .max(500)
  .nullable()
  .transform((value) => value || null);

export const uploadDetails = z
  .object({
    alt: z.string().trim().min(1).max(500),
    credit: optionalText,
    folder: optionalText,
  })
  .strict();

export const declaration = z.object({
  byteSize: z.number().int().positive().max(MEDIA_MAX_BYTES),
  mimeType: z.enum(MEDIA_ALLOWED_MIME_TYPES),
  details: uploadDetails,
});

export const uploadReceipt = declaration.extend({
  assetId: z.guid(),
  operationId: z.guid().nullable(),
  details: uploadDetails.nullable(),
  startedAt: z.iso.datetime({ offset: true }),
  resumeUntil: z.iso.datetime({ offset: true }).nullable(),
  registered: z.boolean(),
  reason: z.enum(["size", "type", "source", "invalid", "abandoned"]).nullable(),
  status: z.enum([
    "uploading",
    "ready",
    "failed",
    "expired",
    "contained",
    "deleted",
  ]),
});

export const uploadStatus = uploadReceipt.extend({
  status: z.enum([
    "waiting",
    "uploaded",
    "unknown",
    "ready",
    "failed",
    "expired",
    "contained",
    "deleted",
  ]),
  next: z.enum(["send", "finish", "check", "library", "none"]),
});

export type UploadStatus = z.infer<typeof uploadStatus>;
