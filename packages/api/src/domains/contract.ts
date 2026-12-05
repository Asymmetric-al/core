import { NextResponse } from "next/server";
import { z } from "zod";

import { expectedPointingRecords } from "./host-validator";
import { isWebsiteName } from "./website-name";

export const DOMAIN_SURFACES = [
  "website",
  "donor_account",
  "staff",
  "missionary",
] as const;

export type DomainSurface = (typeof DOMAIN_SURFACES)[number];

export const DOMAIN_ENVIRONMENTS = ["production", "preview"] as const;
export const DOMAIN_EXPECTED_PROJECTS = [
  "donor",
  "admin",
  "missionary",
] as const;
export type DomainExpectedProject = (typeof DOMAIN_EXPECTED_PROJECTS)[number];
export const domainSurfaceSchema = z.enum(DOMAIN_SURFACES);
export const WEBSITE_SURFACES = ["website"] as const;
export const websiteSurfacesSchema = z.tuple([z.literal("website")]);

export { isWebsiteName };
export const domainEnvironmentSchema = z.enum(DOMAIN_ENVIRONMENTS);
export const domainExpectedProjectSchema = z.enum(DOMAIN_EXPECTED_PROJECTS);
export const uuidSchema = z.guid();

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
  state: z.enum(["claimed", "ready", "active"]),
  is_home: z.boolean(),
  control_proved_at: z.string(),
  attached_at: z.string().nullable(),
  attached_by: uuidSchema.nullable().optional().default(null),
  routing_proved_at: z.string().nullable(),
  https_proved_at: z.string().nullable(),
  sign_in_ready_at: z.string().nullable(),
  refusals_check: refusalsCheckSchema,
  activation_proved_at: z.string().nullable(),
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

export const tenantDomainOnboardingRpcSchema = z.object({
  onboarding_enabled: z.boolean().optional().default(false),
  home_primary_domain: z.string().nullable(),
  domains: z.array(domainRecordSchema),
  attempts: z.array(domainAttemptRecordSchema),
});

export const operatorSiteSummarySchema = z.object({
  id: uuidSchema,
  name: z.string(),
  is_default: z.boolean(),
  status: z.enum(["active", "inactive"]),
  primary_domain: z.string().nullable(),
});

export const operatorDomainOnboardingRpcSchema = z.object({
  onboarding_enabled: z.boolean().optional().default(false),
  tenant_status: z.string(),
  home_primary_domain: z.string().nullable(),
  sites: z.array(operatorSiteSummarySchema),
  domains: z.array(domainRecordSchema),
  attempts: z.array(domainAttemptRecordSchema),
});

const tenantOnboardingEnvelopeSchema = z.object({
  onboarding_enabled: z.boolean().optional().default(false),
  home_primary_domain: z.string().nullable(),
  domains: z.array(z.unknown()),
  attempts: z.array(z.unknown()),
});

const operatorOnboardingEnvelopeSchema = z.object({
  onboarding_enabled: z.boolean().optional().default(false),
  tenant_status: z.string(),
  home_primary_domain: z.string().nullable(),
  sites: z.array(operatorSiteSummarySchema),
  domains: z.array(z.unknown()),
  attempts: z.array(z.unknown()),
});

function parseArrayItemsResiliently<T>(
  rawItems: readonly unknown[],
  schema: z.ZodType<T>,
): { items: T[]; omitted: number } {
  const items: T[] = [];
  let omitted = 0;
  for (const item of rawItems) {
    const parsed = schema.safeParse(item);
    if (parsed.success) {
      items.push(parsed.data);
    } else {
      omitted += 1;
    }
  }
  return { items, omitted };
}

export type ParsedTenantOnboarding = z.infer<
  typeof tenantDomainOnboardingRpcSchema
> & {
  omitted_rows: OmittedRowsCount;
};

export type ParsedOperatorOnboarding = z.infer<
  typeof operatorDomainOnboardingRpcSchema
> & {
  omitted_rows: OmittedRowsCount;
};

export function parseTenantOnboardingPayload(
  raw: unknown,
): { ok: true; data: ParsedTenantOnboarding } | { ok: false } {
  const envelope = tenantOnboardingEnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    return { ok: false };
  }
  const domains = parseArrayItemsResiliently(
    envelope.data.domains,
    domainRecordSchema,
  );
  const attempts = parseArrayItemsResiliently(
    envelope.data.attempts,
    domainAttemptRecordSchema,
  );
  return {
    ok: true,
    data: {
      onboarding_enabled: envelope.data.onboarding_enabled,
      home_primary_domain: envelope.data.home_primary_domain,
      domains: domains.items,
      attempts: attempts.items,
      omitted_rows: {
        domains: domains.omitted,
        attempts: attempts.omitted,
      },
    },
  };
}

export function parseOperatorOnboardingPayload(
  raw: unknown,
): { ok: true; data: ParsedOperatorOnboarding } | { ok: false } {
  const envelope = operatorOnboardingEnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    return { ok: false };
  }
  const domains = parseArrayItemsResiliently(
    envelope.data.domains,
    domainRecordSchema,
  );
  const attempts = parseArrayItemsResiliently(
    envelope.data.attempts,
    domainAttemptRecordSchema,
  );
  return {
    ok: true,
    data: {
      onboarding_enabled: envelope.data.onboarding_enabled,
      tenant_status: envelope.data.tenant_status,
      home_primary_domain: envelope.data.home_primary_domain,
      sites: envelope.data.sites,
      domains: domains.items,
      attempts: attempts.items,
      omitted_rows: {
        domains: domains.omitted,
        attempts: attempts.omitted,
      },
    },
  };
}

export const adminAddDomainBodySchema = z.object({
  host: z.string().min(1).max(300),
  siteId: uuidSchema.nullable().optional(),
  surfaces: websiteSurfacesSchema,
  environment: domainEnvironmentSchema.optional().default("production"),
});

export const adminCheckDomainBodySchema = z.object({
  host: z.string().min(1).max(300).optional(),
  attemptId: uuidSchema.optional(),
  generation: z.coerce.number().int().positive().optional(),
});

export const adminCancelAttemptBodySchema = z.object({
  attemptId: uuidSchema,
});

export const adminActivateDomainBodySchema = z.object({
  host: z.string().min(1).max(300),
});

export const operatorStartFirstBodySchema = z.object({
  tenantId: uuidSchema,
  host: z.string().min(1).max(300),
  siteId: uuidSchema.nullable().optional(),
  surfaces: websiteSurfacesSchema,
  reason: z.string().max(500),
  environment: domainEnvironmentSchema.optional().default("production"),
});

export const operatorAttachBodySchema = z.object({
  tenantId: uuidSchema,
  host: z.string().min(1).max(300),
  reason: z.string().max(500),
});

export const operatorCheckBodySchema = z.object({
  tenantId: uuidSchema,
  host: z.string().min(1).max(300).optional(),
  attemptId: uuidSchema.optional(),
  generation: z.coerce.number().int().positive().optional(),
});

export interface DomainPointingRecord {
  type: "A" | "CNAME";
  name: string;
  value: string;
}

export type DecoratedDomainView = Omit<
  DomainRecord,
  "claim_challenge_record_name" | "claim_challenge_sha256"
> & {
  pointing: {
    visible: boolean;
    records: DomainPointingRecord[];
  };
  reviewUrl: string | null;
};

export function decorateDomainView(domain: DomainRecord): DecoratedDomainView {
  const {
    claim_challenge_record_name: _claimRecordName,
    claim_challenge_sha256: _claimChallengeSha256,
    ...publicDomain
  } = domain;
  const isDonorFront = publicDomain.expected_project === "donor";
  const attached = publicDomain.attached_at !== null;
  const pointing =
    isDonorFront && attached
      ? { visible: true, records: expectedPointingRecords(publicDomain.host) }
      : { visible: false, records: [] };

  const reviewUrl =
    publicDomain.state === "active" && isWebsiteName(publicDomain)
      ? `https://${publicDomain.host}/`
      : null;

  return {
    ...publicDomain,
    pointing,
    reviewUrl,
  };
}

export interface DomainRpcClient {
  rpc(
    fn: string,
    args?: Record<string, unknown>,
  ): PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
}

export async function parseJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  requestId: string,
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Request body must be valid JSON.",
          code: "INVALID_BODY",
          requestId,
        },
        { status: 400, headers: { "cache-control": "no-store" } },
      ),
    };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "One or more request fields are invalid.",
          code: "INVALID_INPUT",
          requestId,
        },
        { status: 400, headers: { "cache-control": "no-store" } },
      ),
    };
  }
  return { ok: true, data: parsed.data };
}

export function homeDesignationClosed(requestId: string): NextResponse {
  return NextResponse.json(
    {
      error: "Core does not designate an organization's name as its home.",
      code: "HOME_DESIGNATION_CLOSED",
      requestId,
    },
    { status: 403, headers: { "cache-control": "no-store" } },
  );
}

export function withDomainNoStore<TArgs extends unknown[]>(
  handler: (...args: TArgs) => Promise<NextResponse>,
): (...args: TArgs) => Promise<NextResponse> {
  return async (...args: TArgs) => {
    const response = await handler(...args);
    response.headers.set("Cache-Control", "no-store");
    return response;
  };
}
