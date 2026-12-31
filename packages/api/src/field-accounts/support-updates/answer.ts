import { z } from "zod";

const channelsSchema = z.strictObject({
  inApp: z.boolean(),
  email: z.boolean(),
});

export const supportUpdatesSchema = z.strictObject({
  gift: channelsSchema,
  giftReversal: channelsSchema,
});

export type SupportUpdates = z.infer<typeof supportUpdatesSchema>;

const choiceSchema = z.strictObject({
  membershipId: z.guid(),
  version: z.int().nonnegative(),
  updates: supportUpdatesSchema,
  changedAt: z.iso.datetime({ offset: true }).nullable(),
});

export type SupportUpdatesChoice = z.infer<typeof choiceSchema>;

export const supportUpdatesAnswerSchema = z.strictObject({
  offered: supportUpdatesSchema,
  choices: z.array(choiceSchema),
  observedAt: z.iso.datetime({ offset: true }),
});

export type SupportUpdatesAnswer = z.infer<typeof supportUpdatesAnswerSchema>;

export const supportUpdatesSavedSchema = z.strictObject({
  outcome: z.enum(["applied", "exact_replay"]),
  version: z.int().positive(),
  superseded: z.boolean(),
});

export type SupportUpdatesSaved = z.infer<typeof supportUpdatesSavedSchema>;
