import type { Json, JsonObject, RpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { expectedPointingRecords, isBlankDomainReason } from "./host-validator";
import {
  domainAttemptRecordSchema,
  domainEnvironmentSchema,
  domainFenceKindSchema,
  domainRecordSchema,
  operatorSiteSummarySchema,
  ownFenceKindSchema,
  uuidSchema,
} from "./records";
import type {
  DecoratedDomainView,
  DomainAttemptRecord,
  DomainRecord,
  OmittedRowsCount,
} from "./records";
import { isWebsiteName } from "./website-name";

export {
  domainAttemptRecordSchema,
  domainEnvironmentSchema,
  domainExpectedProjectSchema,
  domainRecordSchema,
  domainSurfaceSchema,
  operatorSiteSummarySchema,
  refusalsCheckSchema,
  uuidSchema,
  type DecoratedDomainView,
  type DomainAttemptRecord,
  type DomainExpectedProject,
  type DomainPointingRecord,
  type DomainRecord,
  type DomainSurface,
  type OmittedRowsCount,
  type RefusalsCheck,
} from "./records";

export const websiteSurfacesSchema = z.tuple([z.literal("website")]);

export { isWebsiteName } from "./website-name";

export const tenantDomainOnboardingRpcSchema = z.object({
  onboarding_enabled: z.boolean().optional().default(false),
  home_primary_domain: z.string().nullable(),
  domains: z.array(domainRecordSchema),
  attempts: z.array(domainAttemptRecordSchema),
});

export const operatorDomainOnboardingRpcSchema = z.object({
  onboarding_enabled: z.boolean().optional().default(false),
  tenant_status: z.string(),
  home_primary_domain: z.string().nullable(),
  sites: z.array(operatorSiteSummarySchema),
  domains: z.array(domainRecordSchema),
  attempts: z.array(domainAttemptRecordSchema),
});

export const tenantOnboardingEnvelopeSchema = z.object({
  onboarding_enabled: z.boolean().optional().default(false),
  home_primary_domain: z.string().nullable(),
  domains: z.array(z.unknown()),
  attempts: z.array(z.unknown()),
});

export type TenantOnboardingEnvelope = z.output<
  typeof tenantOnboardingEnvelopeSchema
>;

const operatorOnboardingEnvelopeSchema = z.object({
  onboarding_enabled: z.boolean().optional().default(false),
  tenant_status: z.string(),
  home_primary_domain: z.string().nullable(),
  sites: z.array(operatorSiteSummarySchema),
  domains: z.array(z.unknown()),
  attempts: z.array(z.unknown()),
});

export function findMatchingAttempt(
  attempts: readonly DomainAttemptRecord[],
  attemptId: string | undefined,
  host: string | null,
): DomainAttemptRecord | undefined {
  if (attemptId) {
    return attempts.find(
      (item) => item.id === attemptId && (host === null || item.host === host),
    );
  }

  if (host) {
    return attempts.find(
      (item) => item.host === host && item.attempt_status === "pending",
    );
  }

  return undefined;
}

interface ResilientParseResult<T> {
  items: T[];
  omitted: number;
}

function parseArrayItemsResiliently<T>(
  rawItems: readonly unknown[],
  schema: z.ZodType<T>,
): ResilientParseResult<T> {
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

export function parseTenantOnboardingEnvelope(
  envelope: TenantOnboardingEnvelope,
): ParsedTenantOnboarding {
  const domains = parseArrayItemsResiliently(
    envelope.domains,
    domainRecordSchema,
  );

  const attempts = parseArrayItemsResiliently(
    envelope.attempts,
    domainAttemptRecordSchema,
  );

  return {
    onboarding_enabled: envelope.onboarding_enabled,
    home_primary_domain: envelope.home_primary_domain,
    domains: domains.items,
    attempts: attempts.items,
    omitted_rows: {
      domains: domains.omitted,
      attempts: attempts.omitted,
    },
  };
}

export function parseTenantOnboardingPayload(
  raw: Json,
): { ok: true; data: ParsedTenantOnboarding } | { ok: false } {
  const envelope = tenantOnboardingEnvelopeSchema.safeParse(raw);

  if (!envelope.success) {
    return { ok: false };
  }

  return {
    ok: true,
    data: parseTenantOnboardingEnvelope(envelope.data),
  };
}

export function parseOperatorOnboardingPayload(
  raw: Json,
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

const claimedNameSchema = z.object({
  host: z.string().trim().min(1).max(300),
  generation: z.coerce.number().int().positive(),
});

const reasonSchema = z
  .string()
  .max(500)
  .refine((reason) => !isBlankDomainReason(reason));

export const adminFenceBodySchema = claimedNameSchema.extend({
  kind: ownFenceKindSchema,
  reason: reasonSchema,
});

export const operatorFenceBodySchema = claimedNameSchema.extend({
  tenantId: uuidSchema,
  kind: domainFenceKindSchema,
  reason: reasonSchema,
});

export const operatorReleaseBodySchema = claimedNameSchema.extend({
  tenantId: uuidSchema,
  reason: reasonSchema,
});

const replacePrimarySchema = claimedNameSchema.extend({
  siteId: uuidSchema,
  oldHost: z.string().trim().min(1).max(300).nullable(),
  fenceOldAs: ownFenceKindSchema.nullable(),
});

export const adminReplacePrimaryBodySchema = replacePrimarySchema
  .extend({ reason: reasonSchema.nullable().optional().default(null) })
  .refine(
    (body) =>
      body.fenceOldAs === null ||
      (body.oldHost !== null && body.reason !== null),
  );

export const operatorReplacePrimaryBodySchema = replacePrimarySchema
  .extend({ tenantId: uuidSchema, reason: reasonSchema })
  .refine((body) => body.fenceOldAs === null || body.oldHost !== null);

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

export function decorateDomainView(domain: DomainRecord): DecoratedDomainView {
  const {
    claim_challenge_record_name: _claimRecordName,
    claim_challenge_sha256: _claimChallengeSha256,
    ...publicDomain
  } = domain;

  const isDonorFront = publicDomain.expected_project === "donor";
  const attached = publicDomain.attached_at !== null;
  const fenced = publicDomain.state === "fenced";

  const pointing =
    isDonorFront && attached && !fenced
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
  rpc: (
    fn: string,
    args?: JsonObject & Partial<RpcArgs<"activate_domain">>,
  ) => PromiseLike<{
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
