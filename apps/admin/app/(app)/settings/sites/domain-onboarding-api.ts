import "@asym/api/domains/website-name";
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

export { isWebsiteName } from "@asym/api/domains/website-name";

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
  state: z.enum(["claimed", "ready", "active", "fenced"]),
  is_home: z.boolean(),
  control_proved_at: z.string(),
  attached_at: z.string().nullable(),
  attached_by: z.string().nullable().optional().default(null),
  routing_proved_at: z.string().nullable(),
  https_proved_at: z.string().nullable(),
  sign_in_ready_at: z.string().nullable(),
  refusals_check: z
    .object({
      result: z.enum(["passed", "failed"]),
      observed_at: z.string(),
    })
    .nullable()
    .optional()
    .default(null),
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
  expected_project: z.enum(["donor", "admin", "missionary"]).optional(),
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
  readonly status: number;
  readonly code: string | null;
  readonly hostingProviderVerification?: HostingProviderVerification;

  constructor(
    status: number,
    code: string | null,
    message: string,
    hostingProviderVerification?: HostingProviderVerification,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "DomainOnboardingError";
    this.status = status;
    this.code = code;
    this.hostingProviderVerification = hostingProviderVerification;
  }
}

const UNAVAILABLE_MESSAGE =
  "Domains could not be loaded or updated right now. Try again.";

type DomainRequestBody =
  | {
      host: string;
      siteId: string | null;
      surfaces: ["website"];
      environment?: "production" | "preview";
    }
  | {
      host?: string;
      attemptId?: string;
      generation?: number;
    }
  | { attemptId: string }
  | { host: string };

async function fetchDomainPayload(
  path: string,
  init: {
    method: "GET" | "POST";
    body?: DomainRequestBody;
    signal?: AbortSignal;
  },
): Promise<{ status: number; payload: unknown }> {
  const headers: HeadersInit =
    init.body === undefined
      ? { Accept: "application/json" }
      : { Accept: "application/json", "Content-Type": "application/json" };

  const response = await ownApiFetch(path, {
    method: init.method,
    credentials: "same-origin",
    headers,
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

  return { status: response.status, payload };
}

async function sendDomainRequest<T>(
  path: string,
  schema: z.ZodType<T>,
  init: {
    method: "GET" | "POST";
    body?: DomainRequestBody;
    signal?: AbortSignal;
  },
): Promise<T> {
  const { status, payload } = await fetchDomainPayload(path, init);
  const parsed = schema.safeParse(payload);

  if (!parsed.success) {
    throw new DomainOnboardingError(
      status,
      null,
      UNAVAILABLE_MESSAGE,
      undefined,
      { cause: parsed.error },
    );
  }

  return parsed.data;
}

async function sendDomainMutation(
  path: string,
  body: DomainRequestBody,
): Promise<void> {
  await fetchDomainPayload(path, { method: "POST", body });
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
}): Promise<void> {
  return sendDomainMutation("/api/admin/domains", {
    host: input.host,
    siteId: input.siteId,
    surfaces: ["website"],
    environment: input.environment,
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

export function cancelDomainVerification(attemptId: string): Promise<void> {
  return sendDomainMutation("/api/admin/domains/cancel", { attemptId });
}

export function activateDomain(host: string): Promise<void> {
  return sendDomainMutation("/api/admin/domains/activate", { host });
}
