import { resolveDonorPath } from "./route-policy";

const DASHBOARD_ASSET_PARTS =
  "(?:(?:[^/.][^/]*|\\.[^/.][^/]*|\\.\\.[^/]+)(?:/|$))*$";

const PROXY_SKIPPED = new RegExp(
  `^/(?:_next/|admin/_next/${DASHBOARD_ASSET_PARTS}|missionary/_next/${DASHBOARD_ASSET_PARTS}|maplibre/|[^/]+\\.(?:ico|svg|png|jpg|jpeg|gif|webp|webmanifest|json|txt|xml)$)`,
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

export function publicPagePath(
  segments: readonly string[] | undefined,
): string | null {
  const parts = segments ?? [];
  if (!parts.every(isPlainSegment)) return null;
  const path = `/${parts.join("/")}`;
  if (isProxySkippedPath(path)) return null;
  return resolveDonorPath(path)?.pathname === path ? path : null;
}
