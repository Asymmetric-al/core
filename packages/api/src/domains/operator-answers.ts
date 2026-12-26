import { z } from "zod";

import {
  decoratedDomainViewSchema,
  domainAttemptRecordSchema,
  domainRecordSchema,
  omittedRowsSchema,
  operatorSiteSummarySchema,
} from "./records";

export { uuidSchema as organizationIdSchema } from "./records";

export const operatorDomainsAnswerSchema = z.object({
  onboarding_enabled: z.boolean(),
  tenant_status: z.string(),
  home_primary_domain: z.string().nullable(),
  sites: z.array(operatorSiteSummarySchema),
  domains: z.array(decoratedDomainViewSchema),
  attempts: z.array(domainAttemptRecordSchema),
  omitted_rows: omittedRowsSchema,
});

export type OperatorDomainsAnswer = z.input<typeof operatorDomainsAnswerSchema>;

export type OperatorDomains = z.output<typeof operatorDomainsAnswerSchema>;

export const operatorFirstChallengeAnswerSchema = z.object({
  resumed: z.boolean(),
  attempt: domainAttemptRecordSchema,
});

export type OperatorFirstChallengeAnswer = z.input<
  typeof operatorFirstChallengeAnswerSchema
>;

export const operatorAttachmentAnswerSchema = z.object({
  domain: domainRecordSchema
    .omit({ is_home: true })
    .extend({ attached_at: z.string() }),
});

export type OperatorAttachmentAnswer = z.input<
  typeof operatorAttachmentAnswerSchema
>;

const failedCheckSchema = z.object({
  ok: z.literal(false),
  status: z.number().int(),
  code: z.string(),
  attemptStatus: z.literal("pending").optional(),
  missingProof: z.enum([
    "control",
    "attachment",
    "routing",
    "https",
    "refusals",
  ]),
  message: z.string(),
  hostingProviderVerification: z
    .object({
      label: z.literal("Verify with the hosting provider"),
      recordName: z.string(),
      recordValue: z.string(),
    })
    .optional(),
});

export const domainCheckAnswerSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    phase: z.enum(["claimed", "ready"]),
    domain: z.record(z.string(), z.unknown()),
  }),
  failedCheckSchema,
]);

export type DomainCheckAnswer = z.input<typeof domainCheckAnswerSchema>;

export const operatorDomainRefusalSchema = z.object({
  error: z.string(),
  code: z.enum([
    "ONBOARDING_CLOSED",
    "FORBIDDEN",
    "NOT_FOUND",
    "INVALID_INPUT",
    "CONFLICT",
    "INVALID_REASON",
  ]),
  requestId: z.string(),
});

export const CHECK_RECORD_UNCONFIRMED = "CHECK_RECORD_UNCONFIRMED";

export const domainCheckRefusalSchema = z.union([
  operatorDomainRefusalSchema,
  failedCheckSchema
    .refine((failed) => failed.code !== CHECK_RECORD_UNCONFIRMED)
    .transform((failed) => ({ ...failed, error: failed.message })),
]);
