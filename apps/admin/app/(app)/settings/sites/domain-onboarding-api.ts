import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

export const DOMAIN_ONBOARDING_QUERY_KEY = [
  "admin",
  "domain-onboarding",
] as const;

export const DOMAIN_SURFACES = [
  "website",
  "donor_account",
  "staff",
  "missionary",
] as const;

export type DomainSurface = (typeof DOMAIN_SURFACES)[number];

export function isWebsiteName(record: {
  surfaces: readonly DomainSurface[];
  expected_project: string;
}): boolean {
  return (
    record.surfaces.length === 1 &&
    record.surfaces[0] === "website" &&
    record.expected_project === "donor"
  );
}

const pointingRecordSchema = z.object({
  type: z.enum(["A", "CNAME"]),
  name: z.string(),
  value: z.string(),
});

const domainViewSchema = z.object({
  host: z.string(),
  generation: z.coerce.number().int().positive(),
  site_id: z.string().nullable(),
  surfaces: z.array(z.enum(DOMAIN_SURFACES)),
  expected_project: z.enum(["donor", "admin", "missionary"]),
  state: z.enum(["claimed", "ready", "active"]),
  is_home: z.boolean(),
  control_proved_at: z.string(),
  attached_at: z.string().nullable(),
  attached_by: z.string().nullable().optional().default(null),
  routing_proved_at: z.string().nullable(),
  https_proved_at: z.string().nullable(),
  sign_in_ready_at: z.string().nullable(),
  activation_proved_at: z.string().nullable(),
  claim_attempt_id: z.string().nullable().optional(),
  pointing: z.object({
    visible: z.boolean(),
    records: z.array(pointingRecordSchema),
  }),
  reviewUrl: z.string().nullable(),
});

const attemptViewSchema = z.object({
  id: z.string(),
  environment: z
    .enum(["production", "preview"])
    .optional()
    .default("production"),
  host: z.string(),
  site_id: z.string().nullable().optional().default(null),
  surfaces: z.array(z.enum(DOMAIN_SURFACES)).optional().default([]),
  expected_project: z
    .enum(["donor", "admin", "missionary"])
    .optional()
    .default("donor"),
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

const domainOnboardingListSchema = z.object({
  onboarding_enabled: z.boolean().optional().default(false),
  home_primary_domain: z.string().nullable(),
  domains: z.array(domainViewSchema),
  attempts: z.array(attemptViewSchema),
  omitted_rows: z
    .object({
      domains: z.number().int().nonnegative(),
      attempts: z.number().int().nonnegative(),
    })
    .optional()
    .default({ domains: 0, attempts: 0 }),
});

const hostingProviderVerificationSchema = z.object({
  label: z.literal("Verify with the hosting provider"),
  recordName: z.string(),
  recordValue: z.string(),
});

const checkAnswerSchema = z.object({
  ok: z.boolean(),
  phase: z.enum(["claimed", "ready"]).optional(),
  missingProof: z.string().optional(),
  message: z.string().optional(),
  code: z.string().optional(),
  hostingProviderVerification: hostingProviderVerificationSchema.optional(),
});

export type DomainView = z.infer<typeof domainViewSchema>;
export type AttemptView = z.infer<typeof attemptViewSchema>;
export type DomainOnboardingList = z.infer<typeof domainOnboardingListSchema>;
export type HostingProviderVerification = z.infer<
  typeof hostingProviderVerificationSchema
>;
export type DomainCheckAnswer = z.infer<typeof checkAnswerSchema>;

export class DomainOnboardingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    readonly hostingProviderVerification?: HostingProviderVerification,
  ) {
    super(message);
    this.name = "DomainOnboardingError";
  }
}

const UNAVAILABLE_MESSAGE =
  "Domains could not be loaded or updated right now. Try again.";

async function sendDomainRequest<T>(
  path: string,
  schema: z.ZodType<T>,
  init: { method: "GET" | "POST"; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  const response = await ownApiFetch(path, {
    method: init.method,
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(init.body === undefined
        ? {}
        : { "Content-Type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: init.signal,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const err = z
      .object({
        error: z.string().optional(),
        message: z.string().optional(),
        code: z.string().optional(),
        hostingProviderVerification:
          hostingProviderVerificationSchema.optional(),
      })
      .safeParse(payload);
    throw new DomainOnboardingError(
      response.status,
      err.success ? (err.data.code ?? null) : null,
      err.success
        ? (err.data.error ?? err.data.message ?? UNAVAILABLE_MESSAGE)
        : UNAVAILABLE_MESSAGE,
      err.success ? err.data.hostingProviderVerification : undefined,
    );
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new DomainOnboardingError(response.status, null, UNAVAILABLE_MESSAGE);
  }
  return parsed.data;
}

export function loadDomainOnboarding(
  signal?: AbortSignal,
): Promise<DomainOnboardingList> {
  return sendDomainRequest("/api/admin/domains", domainOnboardingListSchema, {
    method: "GET",
    signal,
  });
}

export function addDomainVerification(input: {
  host: string;
  siteId: string | null;
  environment?: "production" | "preview";
}): Promise<unknown> {
  return sendDomainRequest("/api/admin/domains", z.unknown(), {
    method: "POST",
    body: {
      host: input.host,
      siteId: input.siteId,
      surfaces: ["website"],
      environment: input.environment,
    },
  });
}

export function checkDomainVerification(input: {
  host?: string;
  attemptId?: string;
  generation?: number;
}): Promise<DomainCheckAnswer> {
  return sendDomainRequest("/api/admin/domains/check", checkAnswerSchema, {
    method: "POST",
    body: input,
  });
}

export function cancelDomainVerification(attemptId: string): Promise<unknown> {
  return sendDomainRequest("/api/admin/domains/cancel", z.unknown(), {
    method: "POST",
    body: { attemptId },
  });
}

export function activateDomain(host: string): Promise<unknown> {
  return sendDomainRequest("/api/admin/domains/activate", z.unknown(), {
    method: "POST",
    body: { host },
  });
}
