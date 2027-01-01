import { z } from "zod";

import { policyBlockSchema } from "./answer";

export const connectionProviderSchema = z.enum(["quickbooks_online", "xero"]);

export type ConnectionProvider = z.infer<typeof connectionProviderSchema>;

const companySchema = z.object({
  companyName: z.string(),
  companyIdEnding: z.string(),
  country: z.string().nullable(),
  currency: z.string().nullable(),
});

const signInSchema = z.object({
  provider: connectionProviderSchema,
  environment: z.enum(["production", "sandbox"]),
});

const replacesSequence = z.int().positive().nullable().default(null);

export const connectedCompanySchema = signInSchema.extend(companySchema.shape);

export type ConnectedCompany = z.infer<typeof connectedCompanySchema>;

export const accountingConnectionSchema = z.object({
  legalEntityId: z.string(),
  legalEntityName: z.string(),
  canConnect: z.boolean(),
  providers: z.array(connectionProviderSchema),
  connection: connectedCompanySchema
    .extend({
      id: z.string(),
      attemptId: z.string(),
      connectedAt: z.string(),
      connectedByName: z.string().nullable(),
    })
    .nullable(),
  candidate: connectedCompanySchema
    .extend({
      attemptId: z.string(),
      expiresAt: z.string(),
      replacesSequence,
    })
    .nullable(),
  choice: signInSchema
    .extend({
      attemptId: z.string(),
      expiresAt: z.string(),
      replacesSequence,
      companies: z.array(companySchema.extend({ candidateId: z.string() })),
    })
    .nullable(),
});

export type CompanyChoice = NonNullable<
  z.infer<typeof accountingConnectionSchema>["choice"]
>;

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
  "books_changed",
  "change_scheduled",
  "native_books_current",
  "same_company",
  "company_used_before",
  "first_day_not_offered",
  "reason_missing",
  "reason_too_long",
  "unknown_sign_in",
  "destination_conflict",
  "declined",
  "provider_error",
  "replaced",
  "login_not_available",
  "connected_company_unreached",
  "no_company",
  "too_many_companies",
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
    "The books of this legal entity are already kept somewhere. Check “Where your books are kept” on this page.",
  books_in_preparation:
    "Books in Asym are being prepared for this legal entity. Abandon that preparation first.",
  books_changed:
    "The books of this legal entity changed after you started. Start again.",
  change_scheduled:
    "Another change of these books is already planned. The next one can be planned once its first day has come.",
  native_books_current:
    "These books are kept in Asym. Moving them to QuickBooks or Xero isn’t available yet.",
  same_company:
    "This QuickBooks company already keeps these books. Start again and choose another one.",
  company_used_before:
    "This QuickBooks company kept these books before. Going back to it isn’t available yet. Start again and choose another one.",
  first_day_not_offered:
    "Choose a first day after today and no more than 92 days ahead.",
  reason_missing: "Say why the books move.",
  reason_too_long: "Keep the reason to 500 characters.",
  unknown_sign_in:
    "This sign-in wasn’t started here, or it is over. Start again.",
  destination_conflict:
    "This QuickBooks company can’t be connected here. Choose another company, or contact support.",
  declined: "Access wasn’t allowed in QuickBooks. You can start again.",
  provider_error:
    "QuickBooks didn’t complete the sign-in. Wait a moment, then start again.",
  replaced:
    "A later sign-in replaced this one. Continue with that one, or start again.",
  login_not_available:
    "This sign-in can’t be used here. Sign in as another person who may manage that company.",
  connected_company_unreached:
    "The company connected for another legal entity is no longer reached by this sign-in. Allow both companies, then start again.",
  no_company:
    "This sign-in allowed no company that can be connected here. Start again and choose one.",
  too_many_companies:
    "This sign-in allowed more than 10 companies. Start again and allow only the one that keeps these books.",
};

const XERO_REFUSED: Record<ConnectionRefusal, string> = {
  ...CONNECTION_REFUSED,
  not_available: "Connecting Xero isn’t available yet.",
  replay:
    "This sign-in was already used. If the organization isn’t shown here, start again.",
  destination_conflict:
    "This Xero organization can’t be connected here. Choose another organization, or contact support.",
  same_company:
    "This Xero organization already keeps these books. Start again and choose another one.",
  company_used_before:
    "This Xero organization kept these books before. Going back to it isn’t available yet. Start again and choose another one.",
  declined: "Access wasn’t allowed in Xero. You can start again.",
  provider_error:
    "Xero didn’t complete the sign-in. Wait a moment, then start again.",
  login_not_available:
    "This Xero sign-in can’t be used here. Sign in to Xero as another person who may manage that organization.",
  connected_company_unreached:
    "The organization connected for another legal entity is no longer reached by this Xero sign-in. Allow both organizations in Xero, then start again.",
  no_company:
    "This sign-in allowed no Xero organization that can be connected here. Start again and choose one in Xero.",
  too_many_companies:
    "This sign-in allowed more than 10 Xero organizations. Start again and allow only the one that keeps these books.",
};

export const connectionRefusedWords = (
  provider: ConnectionProvider,
  reason: ConnectionRefusal,
  legalEntityName?: string,
) => {
  const words = (provider === "xero" ? XERO_REFUSED : CONNECTION_REFUSED)[
    reason
  ];

  return legalEntityName === undefined
    ? words
    : words.replace("another legal entity", () => legalEntityName);
};

export const CONNECT_RESULT_PARAM = "connect";

export const CONNECT_PROVIDER_PARAM = "provider";

export const connectResultSchema = z.enum([
  ...connectionRefusalSchema.options,
  "review",
  "not_permitted_or_not_found",
  "unavailable",
]);

export type ConnectResult = z.infer<typeof connectResultSchema>;
