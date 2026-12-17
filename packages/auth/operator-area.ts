import { isServeUnderPathsEnabled } from "@asym/database/app-base-path";
import {
  SESSION_CACHE_CONTROL,
  sessionCookieClient,
  sessionCookiePolicyForRequest,
} from "@asym/database/session-cookie";
import type { SessionCookieWrite } from "@asym/database/session-cookie";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import type { Database } from "@asym/database/types";
import { parseOperationsNames } from "@asym/env/operations-names";
import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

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
  checksMutationAt,
  isPolicyReportAddress,
} from "./mutation-admission";
import { isTruthValue } from "./guards";
import { isOperationsAddress } from "./operations-address";
import {
  OPERATOR_AREA_ROOT,
  operatorPathFacts,
  operatorPathReach,
} from "./operator-path";
import { anonymousRequest } from "./organization-name";
import { PAGE_SCOPE_HEADERS, PATHNAME_HEADER } from "./request-headers";
import * as tenantAddress from "./tenant-address";

export { isOperationsAddress } from "./operations-address";

export {
  EVE_API_ROOT,
  EVE_PAGE_ROOT,
  OPERATOR_API_ROOT,
  OPERATOR_AREA_ROOT,
} from "./operator-path";

const SIGN_IN_PATH = "/login";
const CALLBACK_PATH = "/auth/callback";
const SIGN_OUT_PATH = "/api/auth/signout";
const CORE_SIGN_IN_PATH = "/api/auth/sign-in";
const CORE_SESSION_PATH = "/api/auth/session";

const ASYM_HEADER_PREFIX = "x-asym-";
const AREA_CACHE_CONTROL = "private, no-store, no-transform, max-age=0";

interface HeaderReader {
  get: (name: string) => string | null;
}

interface Refresh {
  cookies: SessionCookieWrite[];
  headers: Headers;
}

const loggedProblems = new Set<string>();

export function resetOperatorAreaLogForTests(): void {
  loggedProblems.clear();
}

function logOnce(problem: string, message: string): void {
  if (loggedProblems.has(problem)) {
    return;
  }

  loggedProblems.add(problem);
  console.error(message);
}

export function isOperatorAreaPath(pathname: string): boolean {
  return operatorPathReach(pathname).area;
}

export function isOperatorApiPath(pathname: string): boolean {
  return operatorPathReach(pathname).api;
}

function isOperatorPath(
  pathname: string,
  address: typeof tenantAddress,
): boolean {
  const reach = operatorPathReach(pathname, address.addressPrefixEnds);

  return reach.area || reach.api;
}

export function isEvePath(pathname: string): boolean {
  return operatorPathReach(pathname).eve;
}

export function operationsNamesFromEnv(
  env: Record<string, string | undefined>,
): string[] {
  const { names, problem } = parseOperationsNames(env.OPERATIONS_NAMES);

  if (problem) {
    logOnce(problem, `[operator] OPERATIONS_NAMES is ${problem}`);
  }

  return names;
}

function refuseEve(
  request: NextRequest,
  env: Record<string, string | undefined>,
  parser: typeof tenantAddress,
): NextResponse | null {
  if (
    !operatorPathReach(request.nextUrl.pathname, parser.addressPrefixEnds).eve
  ) {
    return null;
  }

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

export function carriesScopeOrFrontHeader(
  headers: Pick<Headers, "has" | "keys">,
): boolean {
  if (PAGE_SCOPE_HEADERS.some((name) => headers.has(name))) {
    return true;
  }

  for (const name of headers.keys()) {
    if (name.toLowerCase().startsWith(FRONT_HEADER_PREFIX)) {
      return true;
    }
  }

  return false;
}

export function isOperationsSignIn(
  headers: HeaderReader,
  env: Record<string, string | undefined>,
): boolean {
  if (!isServeUnderPathsEnabled()) {
    return false;
  }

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

  const asymNames = [...headers.keys()].filter((name) =>
    name.toLowerCase().startsWith(ASYM_HEADER_PREFIX),
  );

  for (const name of asymNames) {
    headers.delete(name);
  }

  const cookie = request.headers.get("cookie");

  if (cookie === null) {
    headers.delete("cookie");
  } else {
    headers.set("cookie", cookie);
  }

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

  if (!policy) {
    return null;
  }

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
    supabase: createServerClient<Database>(url, key, session.options),
    settle: session.settle,
  };
}

function withoutSharedCaching<T extends NextResponse>(response: T): T {
  response.headers.set("CDN-Cache-Control", "no-store");
  response.headers.set("Vercel-CDN-Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");

  return response;
}

function apiUnauthorized(domains: boolean, refresh: Refresh): NextResponse {
  const cacheControl = domains ? AREA_CACHE_CONTROL : SESSION_CACHE_CONTROL;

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

async function admitArea(
  request: NextRequest,
  env: Record<string, string | undefined>,
  parser: typeof tenantAddress,
): Promise<NextResponse | null> {
  const pathname = request.nextUrl.pathname;
  const address = parser.parseTenantAddress(pathname);

  if (address) {
    return isOperatorPath(address.innerPathname, parser)
      ? frontNotFound()
      : null;
  }

  const facts = operatorPathFacts(pathname, parser.addressPrefixEnds);

  if (facts.behindTenant) {
    return frontNotFound();
  }

  if (
    isServeUnderPathsEnabled() &&
    parser.subRoleStartsAnotherAuthority(pathname)
  ) {
    return frontNotFound();
  }

  const named = isServeUnderPathsEnabled()
    ? parser.parseSubRoleAddress(pathname)
    : null;

  if (named && isOperatorPath(named.innerPathname, parser)) {
    return frontNotFound();
  }

  if (isServeUnderPathsEnabled() && facts.behindSubRole) {
    return frontNotFound();
  }

  const { api, area, domains } = facts;

  if (!api && !area) {
    return null;
  }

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
    if (!checksMutationAt(pathname)) {
      return frontNotFound();
    }

    const refusal = await admitApiMutation(request, pathname);

    if (refusal) {
      return refusal;
    }
  }

  const refresh = emptyRefresh();

  try {
    const session = sessionFor(request, refresh);

    if (!session) {
      return unavailable();
    }

    const { supabase } = session;

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      await session.settle();

      return api
        ? apiUnauthorized(domains, refresh)
        : signInRedirect(request, refresh);
    }

    const { data, error } = await supabase.rpc("caller_is_platform_operator");

    if (error || !isTruthValue(data)) {
      console.error(
        `[operator] the operator list read failed (${error?.code ?? "not a boolean"}).`,
      );

      return withRefresh(unavailable(), refresh);
    }

    if (!data) {
      return withRefresh(frontNotFound(), refresh);
    }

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

    if (!session) {
      return unavailable();
    }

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

type OperationsSignInStep =
  | "sign-in"
  | "callback"
  | "sign-out"
  | "core-sign-in"
  | "session"
  | "report";

function operationsSignInStep(
  request: NextRequest,
  pathname: string,
): OperationsSignInStep | null {
  const reads = request.method === "GET" || request.method === "HEAD";

  if (pathname === SIGN_IN_PATH && reads) {
    return "sign-in";
  }

  if (pathname === CALLBACK_PATH && reads) {
    return "callback";
  }

  if (pathname === SIGN_OUT_PATH && request.method === "POST") {
    return "sign-out";
  }

  if (pathname === CORE_SIGN_IN_PATH && request.method === "POST") {
    return "core-sign-in";
  }

  if (pathname === CORE_SESSION_PATH && reads) {
    return "session";
  }

  if (isPolicyReportAddress(request)) {
    return "report";
  }

  return null;
}

export async function admitOperationsSignIn(
  request: NextRequest,
  env: Record<string, string | undefined>,
): Promise<NextResponse | null> {
  if (!isServeUnderPathsEnabled()) {
    return null;
  }

  const pathname = request.nextUrl.pathname;
  const step = operationsSignInStep(request, pathname);

  if (step === null) {
    return null;
  }

  if (!isOperationsAddress(request.headers, operationsNamesFromEnv(env))) {
    return null;
  }

  if (step === "sign-in") {
    return await signInPage(request);
  }

  if (step === "sign-out" || step === "core-sign-in") {
    const refusal = await admitApiMutation(request, pathname);

    if (refusal) {
      return refusal;
    }
  }

  if (step === "report") {
    const refusal = admitPolicyReport(request);

    if (refusal) {
      return refusal;
    }
  }

  return NextResponse.next({
    request: {
      headers: withoutAsymHeaders(
        step === "report" ? anonymousRequest(request) : request,
      ),
    },
  });
}

export function createOperatorGate(parser: typeof tenantAddress) {
  return {
    admitOperatorArea: (
      request: NextRequest,
      env: Record<string, string | undefined>,
    ) => admitArea(request, env, parser),
    refuseEveOffOperations: (
      request: NextRequest,
      env: Record<string, string | undefined>,
    ) => refuseEve(request, env, parser),
  };
}

export const { admitOperatorArea, refuseEveOffOperations } =
  createOperatorGate(tenantAddress);
