import { DONOR_ROOT_STATIC_FILES } from "@asym/lib/cms/public-page";
import { NEXT_ROOT_TRANSPORT_PATH, resolveDonorPath } from "./route-policy";

const DASHBOARD_ASSET_PARTS =
  "(?:(?:(?:\\.?(?:[^/.%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))|\\.\\.(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd])))(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))*)(?:/|$))*$";

export { DONOR_ROOT_STATIC_FILES } from "@asym/lib/cms/public-page";

const ROOT_STATIC_FILES = DONOR_ROOT_STATIC_FILES.map((name) =>
  name.replaceAll(".", "\\."),
).join("|");

const PROXY_SKIPPED = new RegExp(
  `^/(?:_next/${DASHBOARD_ASSET_PARTS}|admin/_next/${DASHBOARD_ASSET_PARTS}|missionary/_next/${DASHBOARD_ASSET_PARTS}|api/monitoring$|maplibre/|(?:${ROOT_STATIC_FILES})$)`,
);

export function isProxySkippedPath(pathname: string): boolean {
  return PROXY_SKIPPED.test(pathname);
}

export function publicRequestHost(
  headers: Pick<Headers, "get">,
): string | null {
  return headers.get("host")?.trim() || null;
}

function isPlainSegment(segment: string): boolean {
  return (
    segment !== "" &&
    segment !== "." &&
    segment !== ".." &&
    !/[/\\%]/.test(segment)
  );
}

export function resolvePublicSitePath(pathname: string) {
  return resolveDonorPath(
    pathname === NEXT_ROOT_TRANSPORT_PATH || pathname === "/index/"
      ? "/"
      : pathname,
  );
}

export function publicPagePath(
  segments: readonly string[] | undefined,
): string | null {
  const parts = segments ?? [];

  if (!parts.every(isPlainSegment)) {
    return null;
  }

  const path = `/${parts.join("/")}`;

  if (isProxySkippedPath(path)) {
    return null;
  }

  const page = resolvePublicSitePath(path)?.pathname;

  return page && !isProxySkippedPath(page) ? page : null;
}

export const CANONICAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const POSITIVE_INTEGER = /^[1-9][0-9]*$/;

export function parsePositiveInteger(value: string | null): number | null {
  if (value === null || !POSITIVE_INTEGER.test(value)) {
    return null;
  }

  const parsed = Number(value);

  return Number.isSafeInteger(parsed) ? parsed : null;
}
