import { APP_BASE_PATHS } from "@asym/database/document-reload";
import { STAFF_DEADLINES_HEADER } from "@asym/database/session-activity";
import {
  canonicalOrigin,
  canonicalUpstreamOrigin,
} from "@asym/env/front-origin";
import { NextRequest, NextResponse } from "next/server";

import { isCoreName } from "./core-names";
import {
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  FRONT_VISITOR_HEADER,
  hasValidStampKey,
  signFrontStamp,
  verifyFrontStamp,
} from "./front-stamp";
import { isText } from "./guards";
import { admitApiMutation } from "./mutation-admission";
import {
  PATHNAME_HEADER,
  ROLE_CLASS_HEADER,
  stripTrustedProxyHeaders,
} from "./request-headers";
import { isStaffExpiryRedirect } from "./staff-session";

export {
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  FRONT_VISITOR_HEADER,
  hasValidStampKey,
  signFrontStamp,
  verifyFrontStamp,
} from "./front-stamp";

export type { VerifyStampKeys } from "./front-stamp";

export const FRONT_HEADER_PREFIX = "x-asym-front-";

const PROTECTION_BYPASS_HEADERS = [
  "x-vercel-protection-bypass",
  "x-vercel-set-bypass-cookie",
] as const;

export const STAFF_EXEMPT_PATHS = [
  "/api/health/migrations",
  "/api/webhooks/stripe-connect",
  "/api/webhooks/stripe-payment-events",
  "/api/email/webhooks/resend",
  "/api/email/webhooks/resend/connection",
  "/api/inngest",
  "/eve/v1/github",
] as const;

export const STAFF_READ_ONLY_EXEMPT_PREFIXES = [] as const;

export const MISSIONARY_EXEMPT_PATHS = ["/api/health/migrations"] as const;

export interface FrontDashboard {
  prefix: string;
  origin: string;
  key: string;
}

export interface AdmissionOptions {
  prefix: string;
  key: string | undefined;
  previousKey?: string | undefined;
  exempt: readonly string[];
  readOnlyPrefixes?: readonly string[];
}

export type FrontAdmission =
  | { kind: "stamped"; origin: string; visitor: string | null }
  | { kind: "exempt"; pathname: string }
  | { kind: "refused" };

export {
  canonicalOrigin,
  canonicalUpstreamOrigin,
} from "@asym/env/front-origin";

const loggedFrontConfigIssues = new Set<string>();

export function resetFrontConfigLogForTests(): void {
  loggedFrontConfigIssues.clear();
}

function logFrontConfigIssueOnce(
  variable: string,
  reason: "missing" | "invalid",
): void {
  if (loggedFrontConfigIssues.has(variable)) {
    return;
  }

  loggedFrontConfigIssues.add(variable);
  console.error(
    `[front] ${variable} is ${reason}; refusing request while CORE_SERVE_UNDER_PATHS=1.`,
  );
}

function stampKeyIssue(value: string | undefined): "missing" | "invalid" {
  return value === undefined || value === "" ? "missing" : "invalid";
}

export function stripFrontHeaders(headers: Headers): boolean {
  let changed = false;

  const names = [...headers.keys()];

  for (const name of names) {
    if (name.toLowerCase().startsWith(FRONT_HEADER_PREFIX)) {
      headers.delete(name);
      changed = true;
    }
  }

  return changed;
}

function cloneNextRequest(request: NextRequest, headers: Headers): NextRequest {
  const hasBody =
    request.method !== "GET" &&
    request.method !== "HEAD" &&
    request.body !== null;

  const init: ConstructorParameters<typeof NextRequest>[1] = {
    method: request.method,
    headers,
    nextConfig: { basePath: request.nextUrl.basePath },
  };

  if (hasBody) {
    init.body = request.body;
    init.duplex = "half";
  }

  return new NextRequest(request.url, init);
}

export function withoutFrontHeaders(
  request: NextRequest,
  options: { stripForwardedHost?: boolean } = {},
): NextRequest {
  const headers = new Headers(request.headers);
  let changed = stripFrontHeaders(headers);

  if (options.stripForwardedHost && headers.has("x-forwarded-host")) {
    headers.delete("x-forwarded-host");
    changed = true;
  }

  return changed ? cloneNextRequest(request, headers) : request;
}

export function withoutCookies(request: NextRequest): NextRequest {
  const headers = new Headers(request.headers);
  headers.delete("cookie");

  return cloneNextRequest(request, headers);
}

const DASHBOARD_PREFIXES = [
  APP_BASE_PATHS.admin,
  APP_BASE_PATHS.missionary,
] as const;

const ASSISTANT_PATH_PREFIX = `${APP_BASE_PATHS.admin}/eve/v1/`;

const ASSISTANT_ROUTES: readonly { method: string; remainder: RegExp }[] = [
  { method: "GET", remainder: /^health$/ },
  { method: "POST", remainder: /^session$/ },
  { method: "POST", remainder: /^session\/[^/]+$/ },
  { method: "GET", remainder: /^session\/[^/]+\/stream$/ },
  { method: "POST", remainder: /^session\/[^/]+\/cancel$/ },
];

export function refuseServiceWorker(request: NextRequest): NextResponse | null {
  if (!request.headers.has("service-worker")) {
    return null;
  }

  return new NextResponse(null, {
    status: 403,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

const REQUEST_META_SYMBOL = Symbol.for("NextInternalRequestMeta");

function extractRawPathname(url: string | undefined): string | null {
  if (!isText(url) || !url) {
    return null;
  }

  const withoutFragment = url.split("#", 1)[0] ?? "";
  const withoutQuery = withoutFragment.split("?", 1)[0] ?? "";

  if (withoutQuery.startsWith("/")) {
    return withoutQuery;
  }

  const schemeEnd = withoutQuery.indexOf("://");

  if (schemeEnd === -1) {
    return null;
  }

  const pathStart = withoutQuery.indexOf("/", schemeEnd + 3);

  return pathStart === -1 ? "/" : withoutQuery.slice(pathStart);
}

function carriesInitUrl(meta: unknown): meta is { initURL: string } {
  return (
    typeof meta === "object" &&
    meta !== null &&
    "initURL" in meta &&
    isText(meta.initURL)
  );
}

function requestMetaInitUrl(request: NextRequest): string | null {
  if (!(REQUEST_META_SYMBOL in request)) {
    return null;
  }

  const meta = request[REQUEST_META_SYMBOL];

  return carriesInitUrl(meta) ? meta.initURL : null;
}

export function rawCandidatePathnames(request: NextRequest): string[] {
  const candidates = [request.nextUrl.pathname];
  const fromUrl = extractRawPathname(request.url);

  if (fromUrl && !candidates.includes(fromUrl)) {
    candidates.push(fromUrl);
  }

  const initUrl = requestMetaInitUrl(request);

  if (initUrl !== null) {
    const fromInit = extractRawPathname(initUrl);

    if (fromInit && !candidates.includes(fromInit)) {
      candidates.push(fromInit);
    }
  }

  return candidates;
}

export function hasDotOrBackslashSegment(decodedPathname: string): boolean {
  if (decodedPathname.includes("\\")) {
    return true;
  }

  return decodedPathname
    .split("/")
    .some((segment) => segment === "." || segment === "..");
}

function platformVisitor(request: NextRequest): string {
  const first = request.headers.get("x-forwarded-for")?.split(",")[0] ?? "";

  return first.trim().slice(0, 200);
}

function assistantDestination(method: string, pathname: string): string | null {
  if (
    pathname.includes("%") ||
    pathname.includes("//") ||
    hasDotOrBackslashSegment(pathname)
  ) {
    return null;
  }

  const remainder = pathname.slice(ASSISTANT_PATH_PREFIX.length);

  const allowed = ASSISTANT_ROUTES.some(
    (route) => route.method === method && route.remainder.test(remainder),
  );

  return allowed ? `/eve/v1/${remainder}` : null;
}

export function matchesDashboardPrefix(pathname: string): string | null {
  for (const prefix of DASHBOARD_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return prefix;
    }
  }

  return null;
}

export function dashboardsFromEnv(
  env: Record<string, string | undefined>,
  options: { log?: boolean } = {},
): readonly FrontDashboard[] | null {
  const adminOrigin = canonicalUpstreamOrigin(env.FRONT_ADMIN_ORIGIN);
  const missionaryOrigin = canonicalUpstreamOrigin(env.FRONT_MISSIONARY_ORIGIN);
  const adminKey = env.FRONT_STAMP_KEY_ADMIN;
  const missionaryKey = env.FRONT_STAMP_KEY_MISSIONARY;

  if (options.log) {
    if (!adminOrigin) {
      logFrontConfigIssueOnce(
        "FRONT_ADMIN_ORIGIN",
        env.FRONT_ADMIN_ORIGIN ? "invalid" : "missing",
      );
    }

    if (!missionaryOrigin) {
      logFrontConfigIssueOnce(
        "FRONT_MISSIONARY_ORIGIN",
        env.FRONT_MISSIONARY_ORIGIN ? "invalid" : "missing",
      );
    }

    if (!hasValidStampKey(adminKey)) {
      logFrontConfigIssueOnce("FRONT_STAMP_KEY_ADMIN", stampKeyIssue(adminKey));
    }

    if (!hasValidStampKey(missionaryKey)) {
      logFrontConfigIssueOnce(
        "FRONT_STAMP_KEY_MISSIONARY",
        stampKeyIssue(missionaryKey),
      );
    }
  }

  if (
    !adminOrigin ||
    !missionaryOrigin ||
    !hasValidStampKey(adminKey) ||
    !hasValidStampKey(missionaryKey)
  ) {
    return null;
  }

  return [
    { prefix: APP_BASE_PATHS.admin, origin: adminOrigin, key: adminKey },
    {
      prefix: APP_BASE_PATHS.missionary,
      origin: missionaryOrigin,
      key: missionaryKey,
    },
  ];
}

export function frontOrigin(request: NextRequest): string | null {
  const host = request.headers.get("host")?.trim().toLowerCase() ?? "";

  if (!host) {
    return null;
  }

  return canonicalOrigin(`${request.nextUrl.protocol}//${host}`);
}

export function frontNotFound(): NextResponse {
  return new NextResponse(null, {
    status: 404,
    headers: { "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

export async function routeToDashboard(
  request: NextRequest,
  env: Record<string, string | undefined>,
  now: number = Date.now(),
): Promise<NextResponse | null> {
  const pathname = request.nextUrl.pathname;
  const prefix = matchesDashboardPrefix(pathname);

  if (!prefix) {
    return null;
  }

  const dashboards = dashboardsFromEnv(env, { log: true });
  const dashboard = dashboards?.find((entry) => entry.prefix === prefix);
  const origin = frontOrigin(request);

  if (!dashboard || !origin) {
    return frontNotFound();
  }

  const destination = pathname.startsWith(ASSISTANT_PATH_PREFIX)
    ? assistantDestination(request.method, pathname)
    : pathname;

  if (destination === null) {
    return frontNotFound();
  }

  if (!isCoreName(new URL(origin).host, env)) {
    return frontNotFound();
  }

  const headers = new Headers(request.headers);
  stripFrontHeaders(headers);
  headers.delete("x-forwarded-host");
  stripTrustedProxyHeaders(headers, { keepApiScopeClaims: true });
  headers.delete(STAFF_DEADLINES_HEADER);

  for (const name of PROTECTION_BYPASS_HEADERS) {
    headers.delete(name);
  }

  const visitor = platformVisitor(request);
  headers.set(FRONT_ORIGIN_HEADER, origin);

  if (visitor) {
    headers.set(FRONT_VISITOR_HEADER, visitor);
  }

  headers.set(
    FRONT_STAMP_HEADER,
    await signFrontStamp(origin, dashboard.prefix, dashboard.key, now, visitor),
  );

  return NextResponse.rewrite(
    new URL(`${destination}${request.nextUrl.search}`, dashboard.origin),
    { request: { headers } },
  );
}

export async function admitFromFront(
  request: NextRequest,
  options: AdmissionOptions,
  now: number = Date.now(),
): Promise<FrontAdmission> {
  let decoded: string;

  try {
    decoded = decodeURIComponent(request.nextUrl.pathname);
  } catch {
    return { kind: "refused" };
  }

  const origin = request.headers.get(FRONT_ORIGIN_HEADER);
  const visitor = request.headers.get(FRONT_VISITOR_HEADER);

  const stamped = await verifyFrontStamp(
    origin,
    options.prefix,
    request.headers.get(FRONT_STAMP_HEADER),
    { key: options.key, previousKey: options.previousKey },
    now,
    visitor,
  );

  if (stamped && origin) {
    const forwarded = request.headers
      .get("x-forwarded-host")
      ?.trim()
      .toLowerCase();

    const own = request.headers.get("host")?.trim().toLowerCase();
    const stampedHost = new URL(origin).host;

    if (
      forwarded === undefined ||
      forwarded === stampedHost ||
      (Boolean(own) && forwarded === own)
    ) {
      return { kind: "stamped", origin, visitor: visitor || null };
    }

    return { kind: "refused" };
  }

  if (hasDotOrBackslashSegment(decoded)) {
    return { kind: "refused" };
  }

  const normalized =
    decoded.length > 1 && decoded.endsWith("/")
      ? decoded.slice(0, -1)
      : decoded;

  if (options.exempt.includes(normalized)) {
    return { kind: "exempt", pathname: normalized };
  }

  const method = request.method.toUpperCase();

  if (
    (method === "GET" || method === "HEAD") &&
    (options.readOnlyPrefixes ?? []).some((prefix) =>
      decoded.startsWith(prefix),
    )
  ) {
    return { kind: "exempt", pathname: normalized };
  }

  if (!hasValidStampKey(options.key)) {
    logFrontConfigIssueOnce("FRONT_STAMP_KEY", stampKeyIssue(options.key));
  }

  return { kind: "refused" };
}

export function asStampedRequest(
  request: NextRequest,
  origin: string,
  visitor: string | null = null,
): NextRequest {
  const headers = new Headers(request.headers);
  const host = new URL(origin).host;
  stripFrontHeaders(headers);

  if (visitor) {
    headers.set(FRONT_VISITOR_HEADER, visitor);
  }

  for (const name of PROTECTION_BYPASS_HEADERS) {
    headers.delete(name);
  }

  headers.set("host", host);
  headers.set("x-forwarded-host", host);

  return cloneNextRequest(request, headers);
}

export function rebaseLocation<T extends Response>(
  response: T,
  ownOrigin: string,
  publicOrigin: string,
): T {
  if (isStaffExpiryRedirect(response)) {
    return response;
  }

  const location = response.headers.get("location");

  if (!location) {
    return response;
  }

  let url: URL;

  try {
    url = new URL(location, ownOrigin);
  } catch {
    return response;
  }

  if (url.origin !== ownOrigin) {
    return response;
  }

  response.headers.set(
    "location",
    `${publicOrigin}${url.pathname}${url.search}${url.hash}`,
  );

  return response;
}

export function carriesFrontStamp(request: NextRequest): boolean {
  return (
    request.headers.has(FRONT_STAMP_HEADER) ||
    request.headers.has(FRONT_ORIGIN_HEADER)
  );
}

export function frontRefusal(): NextResponse {
  return new NextResponse(null, {
    status: 403,
    headers: { "cache-control": "no-store" },
  });
}

export async function admitExemptRequest(
  request: NextRequest,
  pathname: string,
  roleClass: "staff" | "missionary" | null,
): Promise<NextResponse> {
  const cleaned = withoutFrontHeaders(request);
  const refusal = await admitApiMutation(cleaned, pathname, roleClass);

  if (refusal) {
    return refusal;
  }

  const headers = new Headers(cleaned.headers);
  const isApi = pathname.startsWith("/api/");
  stripTrustedProxyHeaders(headers, { keepApiScopeClaims: isApi });
  headers.delete(STAFF_DEADLINES_HEADER);

  if (isApi) {
    headers.set(PATHNAME_HEADER, pathname);

    if (roleClass) {
      headers.set(ROLE_CLASS_HEADER, roleClass);
    } else {
      headers.delete(ROLE_CLASS_HEADER);
    }
  } else {
    headers.delete(ROLE_CLASS_HEADER);
  }

  return NextResponse.next({ request: { headers } });
}
