/**
 * JSON shape for `page` in public CMS read APIs (`/api/cms/public/pages/*`, etc.).
 * Keep additive fields backward compatible for donor consumers.
 */
export type PublicCmsPage = {
  id: string;
  title: string;
  slug: string;
  summary?: string | null;
  content?: unknown;
  layout?: unknown;
  pageType?: string | null;
  missionaryId?: string | null;
  fundId?: string | null;
  legacyContentFallback?: boolean | null;
  updatedAt?: string;
};

export type PublicCmsField =
  | boolean
  | number
  | string
  | null
  | undefined
  | readonly PublicCmsField[]
  | { readonly [key: string]: PublicCmsField };

export type PublicCmsPageDescriptor =
  | {
      kind: "page";
      slugSegments?: readonly string[];
    }
  | {
      kind: "missionary-giving-page";
      missionaryId: string;
    }
  | {
      kind: "project-page";
      slug: string;
    };

export type PublicCmsTenantSummary = {
  slug: string | null;
};

export type PublicCmsPublishedPagePayload = {
  page: PublicCmsPage;
  tenant: PublicCmsTenantSummary;
};

export type PublicCmsPageReadResult =
  | (PublicCmsPublishedPagePayload & {
      status: "found";
      statusCode: 200;
    })
  | {
      status: "bad-request";
      statusCode: 400;
      error: string;
    }
  | {
      status: "not-found" | "tenant-not-found";
      statusCode: 404;
      error: string;
    }
  | {
      status: "unavailable";
      statusCode: number;
      error: string;
    };

export type PublicCmsReadCachePolicy = {
  revalidate: 60;
  tags: string[];
};

const SEGMENTS_THE_LINK_PARSERS_NEVER_READ_AS_PAGES = [
  "care",
  "funds",
  "missionaries",
  "projects",
  "workers",
] as const;

export const PERMANENT_PUBLIC_PAGE_SEGMENTS = [
  "_next",
  "admin",
  "api",
  "auth",
  "checkout",
  "cookies",
  "donor-dashboard",
  "forgot-password",
  "help",
  "home",
  "invite",
  "lang",
  "login",
  "maplibre",
  "missionary",
  "no-access",
  "privacy",
  "register",
  "sign",
  "terms",
  "web-studio",
  ...SEGMENTS_THE_LINK_PARSERS_NEVER_READ_AS_PAGES,
] as const;

const reservedPublicPageSegments = new Set<string>(
  PERMANENT_PUBLIC_PAGE_SEGMENTS,
);

const PUBLIC_CMS_REVALIDATE_SECONDS = 60;

const SAFE_PUBLIC_CMS_HREF_PROTOCOLS = new Set([
  "http:",
  "https:",
  "mailto:",
  "tel:",
]);

function isCmsString(value: PublicCmsField): value is string {
  return typeof value === "string";
}

function isNumberAmount(
  value: string | number | null | undefined,
): value is number {
  return typeof value === "number";
}

function isStringAmount(
  value: string | number | null | undefined,
): value is string {
  return typeof value === "string";
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.codePointAt(index);

    if (code !== undefined && (code <= 0x1f || code === 0x7f)) {
      return true;
    }
  }

  return false;
}

function encodePathSegments(path: string) {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function normalizePublicCmsHost(host: string | null | undefined) {
  if (!host) {
    return null;
  }

  return host.replace(/:\d+$/, "").toLowerCase();
}

export function normalizePublicCmsLookupValue(value = "") {
  try {
    return decodeURIComponent(value).trim();
  } catch {
    return value.trim();
  }
}

export function normalizePublicCmsPageSlug(segments: readonly string[] = []) {
  const normalizedSegments = segments.flatMap((segment) => {
    const mappedValue = normalizePublicCmsLookupValue(segment);

    return mappedValue ? [mappedValue] : [];
  });

  return normalizedSegments.join("/") || "home";
}

function descriptorCacheToken(descriptor: PublicCmsPageDescriptor) {
  switch (descriptor.kind) {
    case "page": {
      return encodeURIComponent(
        normalizePublicCmsPageSlug(descriptor.slugSegments),
      );
    }

    case "missionary-giving-page": {
      return encodeURIComponent(
        normalizePublicCmsLookupValue(descriptor.missionaryId),
      );
    }

    case "project-page": {
      return encodeURIComponent(normalizePublicCmsLookupValue(descriptor.slug));
    }

    default: {
      const exhaustive: never = descriptor;
      throw new Error(`Unhandled public CMS descriptor: ${String(exhaustive)}`);
    }
  }
}

function readPublicPageSlug(slug: string) {
  const [first = "", ...rest] = normalizePublicCmsPageSlug(
    slug.split("/"),
  ).split("/");

  return {
    first: first.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase()),
    deeper: rest.length > 0,
  };
}

export function publicPageFirstSegment(slug: string): string {
  return readPublicPageSlug(slug).first;
}

export function isReservedPublicPageSlug(slug: string): boolean {
  const { first, deeper } = readPublicPageSlug(slug);

  return (
    (!deeper && first === "index") ||
    reservedPublicPageSegments.has(first) ||
    (first === "give" && deeper)
  );
}

export function buildPublicCmsReadPath(descriptor: PublicCmsPageDescriptor) {
  switch (descriptor.kind) {
    case "page": {
      const slug = normalizePublicCmsPageSlug(descriptor.slugSegments);

      return `/api/cms/public/pages/${encodePathSegments(slug)}`;
    }

    case "missionary-giving-page": {
      return `/api/cms/public/missionary-pages/${encodeURIComponent(
        normalizePublicCmsLookupValue(descriptor.missionaryId),
      )}`;
    }

    case "project-page": {
      return `/api/cms/public/project-pages/${encodeURIComponent(
        normalizePublicCmsLookupValue(descriptor.slug),
      )}`;
    }

    default: {
      const exhaustive: never = descriptor;
      throw new Error(`Unhandled public CMS descriptor: ${String(exhaustive)}`);
    }
  }
}

export function getPublicCmsDescriptorError(
  descriptor: PublicCmsPageDescriptor,
): string | null {
  switch (descriptor.kind) {
    case "page": {
      return null;
    }

    case "missionary-giving-page": {
      return normalizePublicCmsLookupValue(descriptor.missionaryId)
        ? null
        : "Missionary id required";
    }

    case "project-page": {
      return normalizePublicCmsLookupValue(descriptor.slug)
        ? null
        : "Slug required";
    }

    default: {
      const exhaustive: never = descriptor;
      throw new Error(`Unhandled public CMS descriptor: ${String(exhaustive)}`);
    }
  }
}

export function buildPublicCmsReadCachePolicy(
  descriptor: PublicCmsPageDescriptor,
  tenantHost?: string | null,
): PublicCmsReadCachePolicy {
  const tags = ["public-cms"];
  const host = normalizePublicCmsHost(tenantHost);

  if (host) {
    tags.push(`public-cms:host:${host}`);
  }

  tags.push(
    `public-cms:${descriptor.kind}:${descriptorCacheToken(descriptor)}`,
  );

  return {
    revalidate: PUBLIC_CMS_REVALIDATE_SECONDS,
    tags,
  };
}

export function sanitizePublicCmsHref(value: PublicCmsField) {
  if (!isCmsString(value)) {
    return null;
  }

  const trimmed = value.trim();

  if (!trimmed || hasControlCharacter(trimmed)) {
    return null;
  }

  if (trimmed.startsWith("/")) {
    // A second slash, or a backslash that browsers read as one, makes the
    // address protocol-relative: it would leave the site.
    return /^\/[/\\]/.test(trimmed) ? null : trimmed;
  }

  if (trimmed.startsWith("#")) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);

    return SAFE_PUBLIC_CMS_HREF_PROTOCOLS.has(parsed.protocol) ? trimmed : null;
  } catch {
    return null;
  }
}

export function buildGivingCheckoutHref({
  missionaryId,
  fundId,
  amount,
  frequency,
}: {
  missionaryId?: string | null;
  fundId?: string | null;
  amount?: string | number | null;
  frequency?: string | null;
}) {
  const params = new URLSearchParams();

  const normalizedMissionaryId = normalizePublicCmsLookupValue(
    missionaryId ?? undefined,
  );

  const normalizedFundId = normalizePublicCmsLookupValue(fundId ?? undefined);

  if (normalizedMissionaryId) {
    params.set("missionary_id", normalizedMissionaryId);
  }

  if (normalizedFundId) {
    params.set("fund_id", normalizedFundId);
  }

  let normalizedAmount = "";

  if (isNumberAmount(amount)) {
    normalizedAmount = String(amount);
  } else if (isStringAmount(amount)) {
    normalizedAmount = amount.trim();
  }

  if (normalizedAmount) {
    params.set("amount", normalizedAmount);
  }

  const normalizedFrequency = isStringAmount(frequency) ? frequency.trim() : "";

  if (normalizedFrequency) {
    params.set("frequency", normalizedFrequency);
  }

  const suffix = params.toString();

  return suffix ? `/checkout?${suffix}` : "/checkout";
}

export function resolvePublicCmsCtaHref({
  rawHref,
  pageType,
  missionaryId,
  fundId,
}: {
  rawHref?: PublicCmsField;
  pageType?: string | null;
  missionaryId?: string | null;
  fundId?: string | null;
}) {
  if (pageType === "missionary_giving" && missionaryId) {
    return buildGivingCheckoutHref({ missionaryId });
  }

  if (pageType === "project" && fundId) {
    return buildGivingCheckoutHref({ fundId });
  }

  return sanitizePublicCmsHref(rawHref);
}

function isPublicCmsPage(value: unknown): value is PublicCmsPage {
  if (value === null || typeof value !== "object") {
    return false;
  }

  const page = value as { id?: unknown; title?: unknown; slug?: unknown };

  return (
    typeof page.id === "string" &&
    typeof page.title === "string" &&
    typeof page.slug === "string"
  );
}

function isPublicCmsTenant(value: unknown): value is PublicCmsTenantSummary {
  if (value === null || typeof value !== "object") {
    return false;
  }

  const tenant = value as { slug?: unknown };

  return tenant.slug === null || typeof tenant.slug === "string";
}

export function isPublicCmsPublishedPagePayload(
  value: unknown,
): value is PublicCmsPublishedPagePayload {
  if (value === null || typeof value !== "object") {
    return false;
  }

  const candidate = value as {
    page?: unknown;
    tenant?: unknown;
  };

  return isPublicCmsPage(candidate.page) && isPublicCmsTenant(candidate.tenant);
}
