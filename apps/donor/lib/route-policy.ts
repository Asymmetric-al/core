import { isGuestGivingOpen } from "@asym/api/donate/guest/giving-open";
import {
  hasDotOrBackslashSegment,
  matchesDashboardPrefix,
} from "@asym/auth/front";
import {
  isReservedPublicPageSlug,
  publicPageFirstSegment,
} from "@asym/lib/cms/public-page";

export const DONOR_ROUTED_FIRST_SEGMENTS = [
  "api",
  "auth",
  "checkout",
  "cookies",
  "donor-dashboard",
  "forgot-password",
  "help",
  "login",
  "no-access",
  "privacy",
  "register",
  "terms",
] as const;

export const DONOR_CODE_ROUTE_PATHS = [
  "/checkout",
  "/cookies",
  "/donor-dashboard",
  "/donor-dashboard/feed",
  "/donor-dashboard/history",
  "/donor-dashboard/pledges",
  "/donor-dashboard/settings",
  "/donor-dashboard/wallet",
  "/forgot-password",
  "/forgot-password/callback",
  "/forgot-password/reset",
  "/help/about",
  "/help/not-found",
  "/help/site-not-found",
  "/login",
  "/no-access",
  "/privacy",
  "/register",
  "/terms",
] as const;

export const DONOR_CODE_ROUTE_PREFIXES = ["/api/", "/auth/"] as const;

export const DONOR_NOT_FOUND_ROUTE = "/help/not-found";

export const SITE_NOT_FOUND_ROUTE = "/help/site-not-found";

export const HOME_ALIAS_PATH = "/home";

export const DONOR_EXEMPT_PATHS = [
  "/api/health",
  "/api/health/migrations",
  "/api/playwright-ready",
] as const;

export const DONOR_ACCOUNT_ROOTS = [
  "/donor-dashboard",
  "/login",
  "/register",
  "/forgot-password",
  "/auth/callback",
  "/auth/link",
  "/checkout",
  "/no-access",
  "/api",
] as const;

export const DONOR_BOTH_ROOTS = [
  "/privacy",
  "/terms",
  "/cookies",
  "/help/about",
] as const;

export const DONOR_GIVING_PATHS = [
  "/checkout",
  "/api/checkout/config",
  "/api/donate",
] as const;

export type DonorPathClass = "account" | "both" | "giving" | "website";

export type DonorPathTransport = "none" | "rsc" | "segment";

export interface ResolvedDonorPath {
  readonly pathname: string;
  readonly transport: DonorPathTransport;
}

export const NEXT_RSC_SEGMENTS_DIR_SUFFIX = ".segments";
export const NEXT_RSC_SEGMENT_SUFFIX = ".segment.rsc";
export const NEXT_RSC_SUFFIX = ".rsc";

export const NEXT_RSC_SEGMENT_STRIPPED_SUFFIX = NEXT_RSC_SEGMENT_SUFFIX.slice(
  0,
  -NEXT_RSC_SUFFIX.length,
);

export const NEXT_ROOT_TRANSPORT_PATH = "/index";

const INDEX_ADDRESS = /^\/index(?:\/?$|\.rsc$|\.segments\/)/i;

const SEGMENTS_MARKER = `${NEXT_RSC_SEGMENTS_DIR_SUFFIX}/`;

function matchesRoot(pathname: string, root: string): boolean {
  return pathname === root || pathname.startsWith(`${root}/`);
}

function denormalizeTransportPagePath(pagePath: string): string {
  return pagePath === NEXT_ROOT_TRANSPORT_PATH ? "/" : pagePath;
}

export function carriesNameGeneration(normalizedPathname: string): boolean {
  return (
    normalizedPathname === "/api/auth/recovery" ||
    normalizedPathname === "/api/auth/registration" ||
    normalizedPathname === "/api/auth/email-change" ||
    normalizedPathname.startsWith("/auth/link/")
  );
}

export function resolveDonorPath(pathname: string): ResolvedDonorPath | null {
  if (/%2f/i.test(pathname)) {
    return null;
  }

  let decoded: string;

  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  if (
    (INDEX_ADDRESS.test(decoded) && !INDEX_ADDRESS.test(pathname)) ||
    hasDotOrBackslashSegment(decoded) ||
    decoded.includes("//") ||
    decoded.includes("%") ||
    matchesDashboardPrefix(decoded) !== null
  ) {
    return null;
  }

  if (decoded.includes(SEGMENTS_MARKER)) {
    if (!pathname.includes(SEGMENTS_MARKER)) {
      return null;
    }

    const idx = decoded.indexOf(SEGMENTS_MARKER);
    const pagePart = decoded.slice(0, idx);
    const rest = decoded.slice(idx + SEGMENTS_MARKER.length);

    if (
      rest.includes(SEGMENTS_MARKER) ||
      !pagePart.startsWith("/") ||
      pagePart.length <= 1 ||
      pagePart.endsWith("/")
    ) {
      return null;
    }

    let segmentName: string;

    if (pathname.endsWith(NEXT_RSC_SEGMENT_SUFFIX)) {
      segmentName = rest.slice(0, -NEXT_RSC_SEGMENT_SUFFIX.length);
    } else if (pathname.endsWith(NEXT_RSC_SEGMENT_STRIPPED_SUFFIX)) {
      segmentName = rest.slice(0, -NEXT_RSC_SEGMENT_STRIPPED_SUFFIX.length);
    } else {
      return null;
    }

    if (
      segmentName.length === 0 ||
      segmentName.startsWith("/") ||
      segmentName.endsWith("/")
    ) {
      return null;
    }

    const mapped = denormalizeTransportPagePath(pagePart);

    if (matchesDashboardPrefix(mapped) !== null) {
      return null;
    }

    return { pathname: mapped, transport: "segment" };
  }

  if (decoded.endsWith(NEXT_RSC_SUFFIX)) {
    if (!pathname.endsWith(NEXT_RSC_SUFFIX)) {
      return null;
    }

    const pagePart = decoded.slice(0, -NEXT_RSC_SUFFIX.length);

    if (
      !pagePart.startsWith("/") ||
      pagePart.length <= 1 ||
      pagePart.endsWith("/") ||
      pagePart.endsWith(NEXT_RSC_SUFFIX)
    ) {
      return null;
    }

    const mapped = denormalizeTransportPagePath(pagePart);

    if (matchesDashboardPrefix(mapped) !== null) {
      return null;
    }

    return { pathname: mapped, transport: "rsc" };
  }

  const normalized =
    decoded.length > 1 && decoded.endsWith("/")
      ? decoded.slice(0, -1)
      : decoded;

  return { pathname: normalized, transport: "none" };
}

export function normalizeDonorPath(pathname: string): string | null {
  return resolveDonorPath(pathname)?.pathname ?? null;
}

export function isCodeOwnedPath(pathname: string): boolean {
  const segments: readonly string[] = DONOR_ROUTED_FIRST_SEGMENTS;

  return segments.includes(publicPageFirstSegment(pathname));
}

export function isUnroutedReservedPath(pathname: string): boolean {
  return (
    pathname !== "/" &&
    isReservedPublicPageSlug(pathname) &&
    !isCodeOwnedPath(pathname)
  );
}

export function isReservedPathInAnotherCase(pathname: string): boolean {
  const first = pathname.split("/")[1] ?? "";

  return first !== first.toLowerCase() && isReservedPublicPageSlug(pathname);
}

const EMPTY_NOT_FOUND_SEGMENTS = new Set(["_next", "api", "auth"]);

export function keepsEmptyNotFound(pathname: string): boolean {
  const lower = pathname.toLowerCase();

  return (
    EMPTY_NOT_FOUND_SEGMENTS.has(publicPageFirstSegment(pathname)) ||
    lower === DONOR_NOT_FOUND_ROUTE ||
    lower === SITE_NOT_FOUND_ROUTE
  );
}

const PLAIN_DASHBOARD_PATH = /^\/(?:admin|missionary)(?:\/[\w-]+)*\/?$/;

export function isPlainDashboardPath(pathname: string): boolean {
  return PLAIN_DASHBOARD_PATH.test(pathname);
}

export function isCatchAllOnlyPath(pathname: string): boolean {
  const paths: readonly string[] = DONOR_CODE_ROUTE_PATHS;

  return (
    !paths.includes(pathname) &&
    !DONOR_CODE_ROUTE_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}

export function isDonorExemptPath(normalizedPathname: string): boolean {
  const paths: readonly string[] = DONOR_EXEMPT_PATHS;

  return paths.includes(normalizedPathname);
}

export { isGuestGivingOpen } from "@asym/api/donate/guest/giving-open";

export function isGivingPath(normalizedPathname: string): boolean {
  return (
    normalizedPathname === "/api/checkout/config" ||
    normalizedPathname === "/api/donate" ||
    matchesRoot(normalizedPathname, "/checkout")
  );
}

export function classifyDonorPath(
  normalizedPathname: string,
  givingOpen = isGuestGivingOpen(),
): DonorPathClass {
  if (givingOpen && isGivingPath(normalizedPathname)) {
    return "giving";
  }

  if (
    DONOR_ACCOUNT_ROOTS.some((root) => matchesRoot(normalizedPathname, root))
  ) {
    return "account";
  }

  if (DONOR_BOTH_ROOTS.some((root) => matchesRoot(normalizedPathname, root))) {
    return "both";
  }

  return "website";
}
