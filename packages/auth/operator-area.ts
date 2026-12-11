import { isServeUnderPathsEnabled } from "@asym/database/app-base-path";
import {
  SESSION_CACHE_CONTROL,
  sessionCookieClient,
  sessionCookiePolicyForRequest,
} from "@asym/database/session-cookie";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { parseOperationsNames } from "@asym/env/operations-names";
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import {
  FRONT_HEADER_PREFIX,
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  FRONT_VISITOR_HEADER,
  frontNotFound,
  frontRefusal,
} from "./front";
import {
  admitApiMutation,
  admitPolicyReport,
  isPolicyReportAddress,
} from "./mutation-admission";
import { isOperationsAddress } from "./operations-address";
import { anonymousRequest } from "./organization-name";
import { PAGE_SCOPE_HEADERS, PATHNAME_HEADER } from "./request-headers";
import {
  parseSubRoleAddress,
  parseTenantAddress,
  subRoleStartsAnotherAuthority,
} from "./tenant-address";

export { isOperationsAddress };

export const OPERATOR_AREA_ROOT = "/operator";
export const OPERATOR_API_ROOT = "/api/operator";

const SIGN_IN_PATH = "/login";
const CALLBACK_PATH = "/auth/callback";
const SIGN_OUT_PATH = "/api/auth/signout";
const CORE_SIGN_IN_PATH = "/api/auth/sign-in";
const CORE_SESSION_PATH = "/api/auth/session";

const ASYM_HEADER_PREFIX = "x-asym-";
const AREA_CACHE_CONTROL = "private, no-store, no-transform, max-age=0";

interface HeaderReader {
  get(name: string): string | null;
}

interface RefreshedCookie {
  name: string;
  value: string;
  options?: Record<string, unknown>;
}

interface Refresh {
  cookies: RefreshedCookie[];
  headers: Headers;
}

const loggedProblems = new Set<string>();

export function resetOperatorAreaLogForTests(): void {
  loggedProblems.clear();
}

function logOnce(problem: string, message: string): void {
  if (loggedProblems.has(problem)) return;
  loggedProblems.add(problem);
  console.error(message);
}

function underRoot(pathname: string, root: string): boolean {
  return pathname === root || pathname.startsWith(`${root}/`);
}

function decodeAsciiEscapes(pathname: string): string {
  return pathname.replace(/%([0-7][0-9A-Fa-f])/g, (_escape, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function decodedPath(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return decodeAsciiEscapes(pathname);
  }
}

const SEGMENTS_MARKER = /\.segments\//gi;
const RSC_SUFFIX = /\.rsc$/i;
const DATA_ROUTE = /^\/_next\/data\/[^/]+(\/.+)\.json$/;
const REPEATED_SLASHES = /\/{2,}/g;
const SEGMENT_PARAMETERS = /;[^/]*/g;
const NORMALIZE_ROUNDS = 4;

export const EVE_API_ROOT = "/api/admin/eve";
export const EVE_PAGE_ROOT = "/settings/eve";

function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function canonicalPath(pathname: string): string {
  return asciiLower(
    pathname.replace(SEGMENT_PARAMETERS, "").replace(REPEATED_SLASHES, "/"),
  );
}

function transportTargets(pathname: string): string[] {
  const targets = [pathname];
  const data = DATA_ROUTE.exec(pathname);
  if (data) targets.push(data[1]!);
  for (const marker of pathname.matchAll(SEGMENTS_MARKER)) {
    targets.push(pathname.slice(0, marker.index));
  }
  let stripped = pathname;
  while (RSC_SUFFIX.test(stripped)) {
    stripped = stripped.replace(RSC_SUFFIX, "");
    targets.push(stripped);
  }
  return targets;
}

function decodedForms(pathname: string): string[] {
  const forms = [pathname];
  let current = pathname;
  for (let round = 0; round < NORMALIZE_ROUNDS; round += 1) {
    const next = decodedPath(current);
    if (next === current) break;
    forms.push(next);
    current = next;
  }
  return forms;
}

function innerForms(pathname: string): string[] {
  const tenant = parseTenantAddress(pathname);
  const named = parseSubRoleAddress(pathname);
  return [
    pathname,
    ...(tenant ? [tenant.innerPathname] : []),
    ...(named ? [named.innerPathname] : []),
  ];
}

function protectedForms(pathname: string): string[] {
  return decodedForms(pathname)
    .map(canonicalPath)
    .flatMap(transportTargets)
    .flatMap(innerForms);
}

function isUnderAny(pathname: string, roots: readonly string[]): boolean {
  return protectedForms(pathname).some((form) =>
    roots.some((root) => underRoot(form, root)),
  );
}

export function isOperatorAreaPath(pathname: string): boolean {
  return isUnderAny(pathname, [OPERATOR_AREA_ROOT]);
}

export function isOperatorApiPath(pathname: string): boolean {
  return isUnderAny(pathname, [OPERATOR_API_ROOT]);
}

function isOperatorPath(pathname: string): boolean {
  return isOperatorAreaPath(pathname) || isOperatorApiPath(pathname);
}

function isTenantContainedOperatorPath(pathname: string): boolean {
  return decodedForms(pathname)
    .map(canonicalPath)
    .flatMap(transportTargets)
    .some((form) => {
      const tenant = parseTenantAddress(form);
      return tenant !== null && isOperatorPath(tenant.innerPathname);
    });
}

export function isEvePath(pathname: string): boolean {
  return isUnderAny(pathname, [EVE_API_ROOT, EVE_PAGE_ROOT]);
}

export function refuseEveOffOperations(
  request: NextRequest,
  env: Record<string, string | undefined>,
): NextResponse | null {
  if (!isEvePath(request.nextUrl.pathname)) return null;
  if (
    request.headers.has(FRONT_STAMP_HEADER) ||
    request.headers.has(FRONT_ORIGIN_HEADER) ||
    request.headers.has(FRONT_VISITOR_HEADER)
  ) {
    return frontNotFound();
  }
  if (!isOperationsAddress(request.headers, operationsNamesFromEnv(env))) {
    return isServeUnderPathsEnabled() ? frontRefusal() : frontNotFound();
  }
  return null;
}

export function operationsNamesFromEnv(
  env: Record<string, string | undefined>,
): string[] {
  const { names, problem } = parseOperationsNames(env.OPERATIONS_NAMES);
  if (problem) logOnce(problem, `[operator] OPERATIONS_NAMES is ${problem}`);
  return names;
}

export function carriesScopeOrFrontHeader(
  headers: Pick<Headers, "has" | "keys">,
): boolean {
  if (PAGE_SCOPE_HEADERS.some((name) => headers.has(name))) return true;
  for (const name of headers.keys()) {
    if (name.toLowerCase().startsWith(FRONT_HEADER_PREFIX)) return true;
  }
  return false;
}

export function isOperationsSignIn(
  headers: HeaderReader,
  env: Record<string, string | undefined>,
): boolean {
  if (!isServeUnderPathsEnabled()) return false;
  if (
    PAGE_SCOPE_HEADERS.some(
      (name) => name !== PATHNAME_HEADER && headers.get(name) !== null,
    )
  ) {
    return false;
  }
  return isOperationsAddress(headers, operationsNamesFromEnv(env));
}

function unavailable(): NextResponse {
  return new NextResponse(null, {
    status: 503,
    headers: { "cache-control": "no-store" },
  });
}

function withRefresh<T extends NextResponse>(response: T, refresh: Refresh): T {
  for (const { name, value, options } of refresh.cookies) {
    response.cookies.set(name, value, options);
  }
  refresh.headers.forEach((value, name) => {
    response.headers.set(name, value);
  });
  return response;
}

function signInRedirect(request: NextRequest, refresh: Refresh): NextResponse {
  const target = new URL(
    `${request.nextUrl.basePath}/login`,
    request.nextUrl.origin,
  );
  target.searchParams.set("next", OPERATOR_AREA_ROOT);
  const response = withRefresh(NextResponse.redirect(target, 307), refresh);
  response.headers.set("Cache-Control", SESSION_CACHE_CONTROL);
  return response;
}

function withoutAsymHeaders(request: NextRequest): Headers {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    if (name.toLowerCase().startsWith(ASYM_HEADER_PREFIX)) headers.delete(name);
  }
  const cookie = request.headers.get("cookie");
  if (cookie === null) headers.delete("cookie");
  else headers.set("cookie", cookie);
  return headers;
}

function emptyRefresh(): Refresh {
  return { cookies: [], headers: new Headers() };
}

function sessionFor(request: NextRequest, refresh: Refresh) {
  const { url, key } = getSupabasePublicConfig();
  if (!url || !key) {
    logOnce(
      "config",
      "[operator] Supabase auth config is missing; the operator area answers 503.",
    );
    return null;
  }
  const policy = sessionCookiePolicyForRequest(request, { url });
  if (!policy) return null;
  const session = sessionCookieClient(policy, {
    getAll() {
      return request.cookies.getAll();
    },
    setAll(cookiesToSet, cacheHeaders) {
      for (const cookie of cookiesToSet) {
        request.cookies.set(cookie.name, cookie.value);
        refresh.cookies.push(cookie);
      }
      for (const [name, value] of Object.entries(cacheHeaders)) {
        refresh.headers.set(name, value);
      }
    },
  });
  return {
    supabase: createServerClient(url, key, session.options),
    settle: session.settle,
  };
}

function withoutSharedCaching<T extends NextResponse>(response: T): T {
  response.headers.set("CDN-Cache-Control", "no-store");
  response.headers.set("Vercel-CDN-Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

function apiUnauthorized(pathname: string, refresh: Refresh): NextResponse {
  const cacheControl = isUnderAny(pathname, [`${OPERATOR_API_ROOT}/domains`])
    ? AREA_CACHE_CONTROL
    : SESSION_CACHE_CONTROL;
  return withoutSharedCaching(
    withRefresh(
      NextResponse.json(
        {
          error: "Operator authentication is required.",
          code: "UNAUTHENTICATED",
        },
        { status: 401, headers: { "Cache-Control": cacheControl } },
      ),
      refresh,
    ),
  );
}

function admitted(request: NextRequest, refresh: Refresh): NextResponse {
  const response = withRefresh(
    NextResponse.next({ request: { headers: withoutAsymHeaders(request) } }),
    refresh,
  );
  response.headers.set("Cache-Control", AREA_CACHE_CONTROL);
  return withoutSharedCaching(response);
}

export async function admitOperatorArea(
  request: NextRequest,
  env: Record<string, string | undefined>,
): Promise<NextResponse | null> {
  const pathname = request.nextUrl.pathname;
  const address = parseTenantAddress(pathname);
  if (address) {
    return isOperatorPath(address.innerPathname) ? frontNotFound() : null;
  }
  if (isTenantContainedOperatorPath(pathname)) return frontNotFound();
  if (isServeUnderPathsEnabled() && subRoleStartsAnotherAuthority(pathname)) {
    return frontNotFound();
  }
  const named = isServeUnderPathsEnabled()
    ? parseSubRoleAddress(pathname)
    : null;
  if (named && isOperatorPath(named.innerPathname)) return frontNotFound();
  const api = isOperatorApiPath(pathname);
  if (!api && !isOperatorAreaPath(pathname)) return null;
  if (
    request.headers.has(FRONT_STAMP_HEADER) ||
    request.headers.has(FRONT_ORIGIN_HEADER) ||
    request.headers.has(FRONT_VISITOR_HEADER)
  ) {
    return frontNotFound();
  }
  if (!isOperationsAddress(request.headers, operationsNamesFromEnv(env))) {
    return isServeUnderPathsEnabled() ? frontRefusal() : frontNotFound();
  }
  const reads = request.method === "GET" || request.method === "HEAD";
  if (!reads && !(api && request.method === "POST")) {
    return frontNotFound();
  }
  if (!reads) {
    const refusal = await admitApiMutation(request, pathname);
    if (refusal) return refusal;
  }

  const refresh = emptyRefresh();
  try {
    const session = sessionFor(request, refresh);
    if (!session) return unavailable();
    const { supabase } = session;
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      await session.settle();
      return api
        ? apiUnauthorized(pathname, refresh)
        : signInRedirect(request, refresh);
    }
    const { data, error } = await supabase.rpc("caller_is_platform_operator");
    if (error || typeof data !== "boolean") {
      console.error(
        `[operator] the operator list read failed (${error?.code ?? "not a boolean"}).`,
      );
      return withRefresh(unavailable(), refresh);
    }
    if (!data) return withRefresh(frontNotFound(), refresh);
    return admitted(request, refresh);
  } catch {
    console.error("[operator] the operator area's session read failed.");
    return withRefresh(unavailable(), refresh);
  }
}

async function signInPage(request: NextRequest): Promise<NextResponse> {
  const refresh = emptyRefresh();
  try {
    const session = sessionFor(request, refresh);
    if (!session) return unavailable();
    const {
      data: { user },
    } = await session.supabase.auth.getUser();
    await session.settle();
    if (user) {
      const target = new URL(
        `${request.nextUrl.basePath}${OPERATOR_AREA_ROOT}`,
        request.nextUrl.origin,
      );
      const response = withRefresh(NextResponse.redirect(target, 307), refresh);
      response.headers.set("Cache-Control", AREA_CACHE_CONTROL);
      return response;
    }
    return withRefresh(
      NextResponse.next({ request: { headers: withoutAsymHeaders(request) } }),
      refresh,
    );
  } catch {
    console.error("[operator] the operations sign-in's session read failed.");
    return withRefresh(unavailable(), refresh);
  }
}

export async function admitOperationsSignIn(
  request: NextRequest,
  env: Record<string, string | undefined>,
): Promise<NextResponse | null> {
  if (!isServeUnderPathsEnabled()) return null;
  const pathname = request.nextUrl.pathname;
  const reads = request.method === "GET" || request.method === "HEAD";
  const step =
    pathname === SIGN_IN_PATH && reads
      ? "sign-in"
      : pathname === CALLBACK_PATH && reads
        ? "callback"
        : pathname === SIGN_OUT_PATH && request.method === "POST"
          ? "sign-out"
          : pathname === CORE_SIGN_IN_PATH && request.method === "POST"
            ? "core-sign-in"
            : pathname === CORE_SESSION_PATH && reads
              ? "session"
              : isPolicyReportAddress(request)
                ? "report"
                : null;
  if (step === null) return null;
  if (!isOperationsAddress(request.headers, operationsNamesFromEnv(env))) {
    return null;
  }
  if (step === "sign-in") return signInPage(request);
  if (step === "sign-out" || step === "core-sign-in") {
    const refusal = await admitApiMutation(request, pathname);
    if (refusal) return refusal;
  }
  if (step === "report") {
    const refusal = admitPolicyReport(request);
    if (refusal) return refusal;
  }
  return NextResponse.next({
    request: {
      headers: withoutAsymHeaders(
        step === "report" ? anonymousRequest(request) : request,
      ),
    },
  });
}
