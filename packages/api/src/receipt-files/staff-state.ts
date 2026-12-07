import { z } from "zod";

export const RECEIPT_FILE_PENDING_REASONS = [
  "awaiting_render",
  "awaiting_safe_reissue",
  "renderer_not_configured",
  "render_failed",
  "template_unknown",
] as const;

export type ReceiptFilePendingReason =
  (typeof RECEIPT_FILE_PENDING_REASONS)[number];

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
]);

export type ReceiptFileState = z.infer<typeof receiptFileStateSchema>;
