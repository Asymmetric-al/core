import { z } from "zod";

const DOMAIN_SURFACES = [
  "website",
  "donor_account",
  "staff",
  "missionary",
] as const;

export type DomainSurface = (typeof DOMAIN_SURFACES)[number];

const DOMAIN_ENVIRONMENTS = ["production", "preview"] as const;

const DOMAIN_EXPECTED_PROJECTS = ["donor", "admin", "missionary"] as const;

export type DomainExpectedProject = (typeof DOMAIN_EXPECTED_PROJECTS)[number];

export const domainSurfaceSchema = z.enum(DOMAIN_SURFACES);
export const domainEnvironmentSchema = z.enum(DOMAIN_ENVIRONMENTS);
export const domainExpectedProjectSchema = z.enum(DOMAIN_EXPECTED_PROJECTS);
export const uuidSchema = z.guid();

export const ownFenceKindSchema = z.enum(["replacement", "loss"]);

export const domainFenceKindSchema = z.enum([
  ...ownFenceKindSchema.options,
  "stranger_control",
  "operator",
]);

export const omittedRowsSchema = z.object({
  domains: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
});

export type OmittedRowsCount = z.infer<typeof omittedRowsSchema>;

export const refusalsCheckSchema = z
  .object({
    result: z.enum(["passed", "failed"]),
    observed_at: z.string(),
  })
  .nullable()
  .optional()
  .default(null);

export type RefusalsCheck = z.infer<typeof refusalsCheckSchema>;

export const domainRecordSchema = z.object({
  host: z.string(),
  generation: z.coerce.number().int().positive(),
  site_id: uuidSchema.nullable(),
  surfaces: z.array(domainSurfaceSchema),
  expected_project: domainExpectedProjectSchema,
  state: z.enum(["claimed", "ready", "active", "fenced"]),
  is_home: z.boolean(),
  control_proved_at: z.string(),
  attached_at: z.string().nullable(),
  attached_by: uuidSchema.nullable().optional().default(null),
  routing_proved_at: z.string().nullable(),
  https_proved_at: z.string().nullable(),
  sign_in_ready_at: z.string().nullable(),
  refusals_check: refusalsCheckSchema,
  activation_proved_at: z.string().nullable(),
  fenced_at: z.string().nullable().optional().default(null),
  fenced_by: uuidSchema.nullable().optional().default(null),
  fenced_kind: domainFenceKindSchema.nullable().optional().default(null),
  fenced_reason: z.string().nullable().optional().default(null),
  claim_attempt_id: uuidSchema.nullable().optional(),
  claim_challenge_record_name: z.string().nullable().optional().default(null),
  claim_challenge_sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
    .optional()
    .default(null),
});

export type DomainRecord = z.infer<typeof domainRecordSchema>;

export const domainAttemptRecordSchema = z.object({
  id: uuidSchema,
  environment: domainEnvironmentSchema.optional().default("production"),
  host: z.string(),
  site_id: uuidSchema.nullable().optional().default(null),
  surfaces: z.array(domainSurfaceSchema).optional().default([]),
  expected_project: domainExpectedProjectSchema.optional(),
  challenge_record_name: z.string(),
  challenge_token: z.string().nullable(),
  attempt_status: z.enum([
    "pending",
    "claimed",
    "cancelled",
    "superseded",
    "expired",
  ]),
  last_checked_at: z.string().nullable().optional().default(null),
  expires_at: z.string(),
  created_at: z.string(),
});

export type DomainAttemptRecord = z.infer<typeof domainAttemptRecordSchema>;

export const operatorSiteSummarySchema = z.object({
  id: uuidSchema,
  name: z.string(),
  is_default: z.boolean(),
  status: z.enum(["active", "inactive"]),
  primary_domain: z.string().nullable(),
});

export const domainPointingRecordSchema = z.object({
  type: z.enum(["A", "CNAME"]),
  name: z.string(),
  value: z.string(),
});

export type DomainPointingRecord = z.infer<typeof domainPointingRecordSchema>;

export const decoratedDomainViewSchema = domainRecordSchema
  .omit({ claim_challenge_record_name: true, claim_challenge_sha256: true })
  .extend({
    pointing: z.object({
      visible: z.boolean(),
      records: z.array(domainPointingRecordSchema),
    }),
    reviewUrl: z.string().nullable(),
  });

export type DecoratedDomainView = z.infer<typeof decoratedDomainViewSchema>;
