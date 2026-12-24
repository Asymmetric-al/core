import { z } from "zod";

import { policyBlockSchema } from "./answer";

const connectionProviderSchema = z.enum(["quickbooks_online", "xero"]);

export type ConnectionProvider = z.infer<typeof connectionProviderSchema>;

const connectedCompanySchema = z.object({
  provider: connectionProviderSchema,
  environment: z.enum(["production", "sandbox"]),
  companyName: z.string(),
  companyIdEnding: z.string(),
  country: z.string().nullable(),
  currency: z.string().nullable(),
});

export type ConnectedCompany = z.infer<typeof connectedCompanySchema>;

export const accountingConnectionSchema = z.object({
  legalEntityId: z.string(),
  legalEntityName: z.string(),
  canConnect: z.boolean(),
  connection: connectedCompanySchema
    .extend({
      id: z.string(),
      attemptId: z.string(),
      connectedAt: z.string(),
      connectedByName: z.string().nullable(),
    })
    .nullable(),
  candidate: connectedCompanySchema
    .extend({ attemptId: z.string(), expiresAt: z.string() })
    .nullable(),
});

export type AccountingConnection = z.infer<typeof accountingConnectionSchema>;

export const accountingConnectionAnswerSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("found"),
    connection: accountingConnectionSchema,
  }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type AccountingConnectionAnswer = z.infer<
  typeof accountingConnectionAnswerSchema
>;

export const connectionBegunSchema = z.object({
  outcome: z.literal("applied"),
  authorizationUrl: z.url({ protocol: /^https$/u }),
});

export type ConnectionBegun = z.infer<typeof connectionBegunSchema>;

export const connectionConfirmedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  connectionId: z.string(),
});

export type ConnectionConfirmed = z.infer<typeof connectionConfirmedSchema>;

export const connectionRefusalSchema = z.enum([
  "not_available",
  "replay",
  "expired",
  "wrong_session",
  "wrong_scope",
  "books_exist",
  "books_in_preparation",
  "unknown_sign_in",
  "destination_conflict",
  "declined",
  "provider_error",
]);

export type ConnectionRefusal = z.infer<typeof connectionRefusalSchema>;

export const CONNECTION_REFUSED: Record<ConnectionRefusal, string> = {
  not_available: "Connecting QuickBooks Online isn’t available yet.",
  replay:
    "This sign-in was already used. If the company isn’t shown here, start again.",
  expired: "This took too long, so the sign-in ended. Start again.",
  wrong_session:
    "This sign-in was started by someone else or before you last signed in to Asym. Start again.",
  wrong_scope:
    "Your role or the accounting setup changed after you started. Start again.",
  books_exist:
    "The books of this legal entity are already kept somewhere. Changing that isn’t available yet.",
  books_in_preparation:
    "Books in Asym are being prepared for this legal entity. Abandon that preparation first.",
  unknown_sign_in:
    "This sign-in wasn’t started here, or it is over. Start again.",
  destination_conflict:
    "This QuickBooks company can’t be connected here. Choose another company, or contact support.",
  declined: "Access wasn’t allowed in QuickBooks. You can start again.",
  provider_error:
    "QuickBooks didn’t complete the sign-in. Wait a moment, then start again.",
};

export const CONNECT_RESULT_PARAM = "connect";

export const connectResultSchema = z.enum([
  ...connectionRefusalSchema.options,
  "review",
  "not_permitted_or_not_found",
  "unavailable",
]);

export type ConnectResult = z.infer<typeof connectResultSchema>;
