import { z } from "zod";

export const startReceiptSchema = z.strictObject({
  commandId: z.guid(),
  legalEntityId: z.guid(),
  currency: z.string().regex(/^[a-z]{3}$/u),
  throughDate: z.iso.date(),
  timeZone: z.string().min(1),
  startedAt: z.iso.datetime({ offset: true }),
  recordedAt: z.iso.datetime({ offset: true }),
  readinessId: z.guid(),
  proofClass: z.literal("synthetic"),
});

export const startFoundSchema = z.strictObject({
  outcome: z.literal("found"),
  receipt: startReceiptSchema,
});

export const startRecordedSchema = z.strictObject({
  outcome: z.enum(["applied", "exact_replay"]),
  receipt: startReceiptSchema,
});

export const startBlockedSchema = z.strictObject({
  outcome: z.literal("blocked"),
  cause: z.string().regex(/^[a-z][a-z_]{1,79}$/u),
});
