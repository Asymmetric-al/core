import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { z } from "zod";

import {
  MEDIA_ALLOWED_MIME_TYPES,
  MEDIA_MAX_BYTES,
} from "../../storage/media-constants";

const optionalText = z
  .string()
  .trim()
  .max(budgetLimit("picture.textCharacters"))
  .nullable()
  .transform((value) => value || null);

export const uploadDetails = z
  .object({
    alt: z.string().trim().min(1).max(budgetLimit("picture.textCharacters")),
    credit: optionalText,
    folder: optionalText,
  })
  .strict();

const libraryText = z
  .string()
  .trim()
  .nullish()
  .transform((value) => value || null);

export const libraryDetails = z
  .object({
    alt: z.string().trim(),
    credit: libraryText,
    folder: libraryText,
  })
  .strict();

export const declaration = z.object({
  byteSize: z.number().int().positive().max(MEDIA_MAX_BYTES),
  mimeType: z.enum(MEDIA_ALLOWED_MIME_TYPES),
  details: uploadDetails,
});

export const preparationState = z.object({
  since: z.iso.datetime({ offset: true }).nullable().optional(),
  reason: z
    .enum([
      "size",
      "output_size",
      "type",
      "source",
      "invalid",
      "abandoned",
      "animated",
      "pixels",
      "unsupported",
      "service",
    ])
    .nullable(),
  status: z.enum([
    "uploading",
    "preparing",
    "delayed",
    "retry",
    "support",
    "ready",
    "failed",
    "expired",
    "contained",
    "deleted",
  ]),
});

export function preparationAction(
  status: z.infer<typeof preparationState>["status"],
) {
  const actions = {
    uploading: "check",
    preparing: "check",
    delayed: "finish",
    retry: "finish",
    support: "support",
    ready: "library",
    failed: "choose",
    expired: "choose",
    contained: "none",
    deleted: "none",
  } as const;

  return actions[status];
}

export const uploadReceipt = declaration.extend({
  assetId: z.guid(),
  operationId: z.guid().nullable(),
  details: uploadDetails.nullable(),
  startedAt: z.iso.datetime({ offset: true }),
  resumeUntil: z.iso.datetime({ offset: true }).nullable(),
  registered: z.boolean(),
  ...preparationState.shape,
});

export const uploadStatus = uploadReceipt.extend({
  status: preparationState.shape.status
    .exclude(["uploading"])
    .or(z.enum(["waiting", "uploaded", "unknown"])),
  next: z.enum([
    "send",
    "finish",
    "check",
    "library",
    "none",
    "choose",
    "support",
  ]),
});

export type UploadStatus = z.infer<typeof uploadStatus>;
