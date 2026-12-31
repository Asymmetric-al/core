export type PublicCmsPage = {
  id: string;
  articleDate?: string;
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

export function formatArticleDate(day: string) {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(day));
}

export type PublicCmsField =
  | boolean
  | number
  | string
  | null
  | undefined
  | readonly PublicCmsField[]
  | { readonly [key: string]: PublicCmsField };

const SEGMENTS_THE_LINK_PARSERS_NEVER_READ_AS_PAGES = [
  "care",
  "funds",
  "projects",
  "workers",
] as const;

export const PERMANENT_PUBLIC_PAGE_SEGMENTS = [
  ".well-known",
  "_next",
  "admin",
  "api",
  "auth",
  "checkout",
  "choose-organization",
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
  "operator",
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

export const DONOR_ROOT_STATIC_FILES = ["icon.svg", "og-image.png"] as const;

const PUBLIC_SITE_SCREENS: ReadonlySet<string> = new Set([
  "/checkout",
  "/cookies",
  "/help/about",
  "/privacy",
  "/terms",
]);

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

export function publicPageAncestorPaths(path: string): string[] {
  const ancestors: string[] = [];

  for (
    let end = path.indexOf("/", 1);
    end > 0;
    end = path.indexOf("/", end + 1)
  ) {
    ancestors.push(path.slice(0, end));
  }

  return ancestors;
}

export function isReservedPublicPageSlug(slug: string): boolean {
  const { first, deeper } = readPublicPageSlug(slug);

  return (
    (!deeper && first === "index") ||
    reservedPublicPageSegments.has(first) ||
    ((first === "give" || first === "missionaries") && deeper)
  );
}

export function hasReservedPagePrefix(slug: string): boolean {
  return publicPageAncestorPaths(`/${slug}`).some((path) =>
    isReservedPublicPageSlug(path.slice(1)),
  );
}

export function isPublicSiteScreen(address: string): boolean {
  return PUBLIC_SITE_SCREENS.has(address);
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
  label,
  rawHref,
  pageType,
  missionaryId,
  fundId,
}: {
  label?: string | null;
  rawHref?: PublicCmsField;
  pageType?: string | null;
  missionaryId?: string | null;
  fundId?: string | null;
}) {
  const href = sanitizePublicCmsHref(rawHref);

  if (label?.trim() !== "Give" || (href !== "/give" && href !== "/give/")) {
    return href;
  }

  if (pageType === "missionary_giving" && missionaryId) {
    return buildGivingCheckoutHref({ missionaryId });
  }

  if (pageType === "project" && fundId) {
    return buildGivingCheckoutHref({ fundId });
  }

  return href;
}
