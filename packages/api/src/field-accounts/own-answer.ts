import { z } from "zod";

const ownSupportAccountSchema = z.object({
  fieldAccountId: z.string(),
  legalEntityName: z.string(),
  currency: z.string(),
  status: z.literal("not_started"),
});

export type OwnSupportAccount = z.infer<typeof ownSupportAccountSchema>;

export const ownSupportAccountsSchema = z.object({
  state: z.literal("found"),
  accounts: z.array(ownSupportAccountSchema).length(1),
  observedAt: z.string(),
});

export type OwnSupportAccounts = z.infer<typeof ownSupportAccountsSchema>;

export const ownSupportAccountsAnswerSchema = z.discriminatedUnion("state", [
  ownSupportAccountsSchema,
  z.object({ state: z.literal("multiple") }),
  z.object({ state: z.literal("not_found") }),
]);

export type OwnSupportAccountsAnswer = z.infer<
  typeof ownSupportAccountsAnswerSchema
>;
