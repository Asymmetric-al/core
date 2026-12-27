import { z } from "zod";

export const RECEIPT_FILE_PENDING_REASONS = [
  "awaiting_render",
  "awaiting_answer",
  "awaiting_safe_reissue",
  "renderer_not_configured",
  "render_failed",
  "template_unknown",
] as const;

export type ReceiptFilePendingReason =
  (typeof RECEIPT_FILE_PENDING_REASONS)[number];

export const RECEIPT_FILE_UNAVAILABLE_REASONS = [
  "missing_facts",
  "inconsistent",
  "storage_unavailable",
] as const;

export type ReceiptFileUnavailableReason =
  (typeof RECEIPT_FILE_UNAVAILABLE_REASONS)[number];

export function receiptFileUnavailableMessage(
  reason: ReceiptFileUnavailableReason,
) {
  return reason === "storage_unavailable"
    ? "Needs review · stored receipt file unavailable."
    : "Needs review · receipt facts disagree.";
}

export const receiptFileStateSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    receiptNumber: z.number().int().positive(),
    factsVersion: z.number().int().positive(),
    byteSize: z.number().int().positive(),
  }),
  z.object({
    state: z.literal("pending"),
    reason: z.enum(RECEIPT_FILE_PENDING_REASONS),
    receiptNumber: z.number().int().positive(),
    factsVersion: z.number().int().positive(),
  }),
  z.object({
    state: z.literal("unavailable"),
    reason: z.enum(RECEIPT_FILE_UNAVAILABLE_REASONS),
    receiptNumber: z.number().int().positive().nullable().optional(),
    factsVersion: z.number().int().positive().nullable().optional(),
  }),
]);

export type ReceiptFileState = z.infer<typeof receiptFileStateSchema>;
