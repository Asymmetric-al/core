import { z } from "zod";

const signedMinor = z.string().regex(/^(?:0|-?[1-9]\d*)$/u);

const activitySchema = z.strictObject({
  kind: z.enum([
    "gift",
    "gift_reversal",
    "gift_reinstated",
    "gift_correction",
    "gift_moved",
  ]),
  occurredOn: z.iso.date(),
  amountMinor: signedMinor,
  supporter: z.string().min(1).nullable(),
});

export type SupportActivity = z.infer<typeof activitySchema>;

const account = {
  fieldAccountId: z.string(),
  legalEntityName: z.string(),
  currency: z.string().regex(/^[a-z]{3}$/u),
};

const ownSupportAccountSchema = z.discriminatedUnion("status", [
  z.strictObject({ ...account, status: z.literal("not_started") }),
  z.strictObject({ ...account, status: z.literal("unavailable") }),
  z.strictObject({
    ...account,
    status: z.literal("published"),
    exponent: z.literal([0, 2, 3, 4]),
    activity: z.array(activitySchema).max(20),
    balance: z
      .strictObject({
        amountMinor: signedMinor,
        pendingCount: z.string().regex(/^(?:0|[1-9]\d*)$/u),
      })
      .nullish(),
  }),
]);

export type OwnSupportAccount = z.infer<typeof ownSupportAccountSchema>;

export const ownSupportAccountsSchema = z.strictObject({
  state: z.literal("found"),
  accounts: z.array(ownSupportAccountSchema).min(1),
  observedAt: z.string(),
});

export type OwnSupportAccounts = z.infer<typeof ownSupportAccountsSchema>;

export const ownSupportAccountsAnswerSchema = z.discriminatedUnion("state", [
  ownSupportAccountsSchema,
  z.strictObject({ state: z.literal("multiple") }),
  z.strictObject({ state: z.literal("not_found") }),
]);

export type OwnSupportAccountsAnswer = z.infer<
  typeof ownSupportAccountsAnswerSchema
>;

export const ownSupportEntrySchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("offered") }),
  z.strictObject({ state: z.literal("not_found") }),
]);
