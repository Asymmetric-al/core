import { isGuestGivingOpen } from "@asym/api/donate/guest/giving-open";
import { matchesDashboardPrefix } from "@asym/auth/front";
import { resolveRoutePath } from "@asym/auth/route-path";
import {
  isReservedPublicPageSlug,
  publicPageFirstSegment,
} from "@asym/lib/cms/public-page";

import { ACCOUNT_ADDRESS_PATH } from "./account-address";

import type { ResolvedRoutePath } from "@asym/auth/route-path";

export const DONOR_ROUTED_FIRST_SEGMENTS = [
  ".well-known",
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
  ACCOUNT_ADDRESS_PATH,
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

export type DonorPathClass = "account" | "both" | "giving" | "website";

export type ResolvedDonorPath = ResolvedRoutePath;

export {
  NEXT_ROOT_TRANSPORT_PATH,
  NEXT_RSC_SEGMENT_STRIPPED_SUFFIX,
  NEXT_RSC_SEGMENT_SUFFIX,
  NEXT_RSC_SEGMENTS_DIR_SUFFIX,
  NEXT_RSC_SUFFIX,
} from "@asym/auth/route-path";

function matchesRoot(pathname: string, root: string): boolean {
  return pathname === root || pathname.startsWith(`${root}/`);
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
  const resolved = resolveRoutePath(pathname);

  return resolved && matchesDashboardPrefix(resolved.pathname) === null
    ? resolved
    : null;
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
