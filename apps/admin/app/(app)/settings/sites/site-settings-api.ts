import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

export const SITE_SETTINGS_QUERY_KEY = ["admin", "site-settings"] as const;

export const PUBLICATION_REACH_DEFAULT_QUERY_KEY = [
  "admin",
  "publication-reach-default",
] as const;

export type PublicationReachValue = "listed" | "link_only";

const publicationReachDefaultSchema = z.object({
  defaultReach: z.enum(["listed", "link_only"]).nullable(),
  reason: z.string().nullable(),
  setAt: z.string().nullable(),
});

const publicationReachDefaultSavedSchema = z.object({
  defaultReach: z.enum(["listed", "link_only"]),
  setAt: z.string(),
});

export type PublicationReachDefault = z.infer<
  typeof publicationReachDefaultSchema
>;

const siteCommandSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  is_default: z.boolean(),
  status: z.enum(["active", "inactive"]),
  primary_domain: z.string().nullable(),
});

const siteSummarySchema = siteCommandSummarySchema.extend({
  footer_credit: z.boolean(),
});

const donorAccountBrandSchema = z.object({ display_name: z.string() });

const siteSettingsSchema = z.object({
  sites: z.array(siteSummarySchema),
  brand: donorAccountBrandSchema.nullable(),
});

const siteCommandAnswerSchema = z.object({ site: siteCommandSummarySchema });

const siteAnswerSchema = z.object({ site: siteSummarySchema });

const brandAnswerSchema = z.object({ brand: donorAccountBrandSchema });

export type SiteCommandSummary = z.infer<typeof siteCommandSummarySchema>;

export type SiteSummary = z.infer<typeof siteSummarySchema>;

export type SiteStatus = SiteSummary["status"];

export type DonorAccountBrand = z.infer<typeof donorAccountBrandSchema>;

export type SiteSettings = z.infer<typeof siteSettingsSchema>;

export const UNAVAILABLE_TEXT =
  "Sites can't be loaded or changed right now. Try again.";

export class SiteSettingsError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.name = "SiteSettingsError";
    this.status = status;
    this.code = code;
  }
}

export function isNoAccessError(cause: unknown): boolean {
  return cause instanceof SiteSettingsError && cause.status === 403;
}

export function isInvalidNameError(cause: unknown): boolean {
  return cause instanceof SiteSettingsError && cause.code === "INVALID_NAME";
}

export function errorText(cause: unknown): string {
  return cause instanceof SiteSettingsError ? cause.message : UNAVAILABLE_TEXT;
}

const NAME_EDGES = /^[\p{White_Space}\p{Cf}]+|[\p{White_Space}\p{Cf}]+$/gu;

export function stripNameEdges(value: string): string {
  return value.replaceAll(NAME_EDGES, "");
}

async function send<T>(
  path: string,
  answer: z.ZodType<T>,
  init: {
    method: "GET" | "POST" | "PUT";
    body?: unknown;
    signal?: AbortSignal;
  },
): Promise<T> {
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
    const refusal = z
      .object({ error: z.string(), code: z.string() })
      .safeParse(payload);

    throw refusal.success
      ? new SiteSettingsError(
          response.status,
          refusal.data.code,
          refusal.data.error,
        )
      : new SiteSettingsError(response.status, null, UNAVAILABLE_TEXT);
  }

  const parsed = answer.safeParse(payload);

  if (!parsed.success) {
    throw new SiteSettingsError(response.status, null, UNAVAILABLE_TEXT);
  }

  return parsed.data;
}

export function loadSiteSettings(signal?: AbortSignal): Promise<SiteSettings> {
  return send("/api/admin/sites", siteSettingsSchema, {
    method: "GET",
    signal,
  });
}

export async function createSite(name: string): Promise<SiteCommandSummary> {
  const { site } = await send("/api/admin/sites", siteCommandAnswerSchema, {
    method: "POST",
    body: { name },
  });

  return site;
}

export async function setSiteStatus(
  siteId: string,
  status: SiteStatus,
): Promise<SiteCommandSummary> {
  const { site } = await send(
    "/api/admin/sites/status",
    siteCommandAnswerSchema,
    {
      method: "POST",
      body: { siteId, status },
    },
  );

  return site;
}

export type SiteIdentityPatch = {
  name?: string;
  footerCredit?: boolean;
};

export async function setSiteIdentity(
  siteId: string,
  patch: SiteIdentityPatch,
): Promise<SiteSummary> {
  const { site } = await send("/api/admin/sites/identity", siteAnswerSchema, {
    method: "POST",
    body: { siteId, ...patch },
  });

  return site;
}

export async function setDonorAccountName(
  displayName: string,
): Promise<DonorAccountBrand> {
  const { brand } = await send("/api/admin/sites/brand", brandAnswerSchema, {
    method: "POST",
    body: { displayName },
  });

  return brand;
}

export function loadPublicationReachDefault(
  signal?: AbortSignal,
): Promise<PublicationReachDefault> {
  return send(
    "/api/admin/publication-reach-default",
    publicationReachDefaultSchema,
    {
      method: "GET",
      signal,
    },
  );
}

export function setPublicationReachDefault(
  defaultReach: PublicationReachValue,
  reason: string,
): Promise<{ defaultReach: PublicationReachValue; setAt: string }> {
  return send(
    "/api/admin/publication-reach-default",
    publicationReachDefaultSavedSchema,
    {
      method: "PUT",
      body: { defaultReach, reason },
    },
  );
}
