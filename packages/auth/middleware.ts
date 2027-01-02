import { prefixPath } from "@asym/database/app-base-path";
import { STAFF_DEADLINES_HEADER } from "@asym/database/session-activity";
import {
  isSessionCookieName,
  sessionCookieClears,
  sessionCookieClient,
  sessionCookiePolicyForRequest,
  SESSION_CACHE_HEADERS,
} from "@asym/database/session-cookie";
import type { SessionCookiePolicy } from "@asym/database/session-cookie";
import { readSessionEnd } from "@asym/database/session-end";
import type { SessionEndReason } from "@asym/database/session-end";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import type { SupabasePublicConfig } from "@asym/database/supabase/config";
import type { Database, UserRole } from "@asym/database/types";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { reportAccessDiagnostic } from "./access-diagnostics";
import { getBearerToken, getUserBearerToken } from "./bearer";
import { confirmedSessionEnd } from "./confirmed-session-end";
import { safeNextParam } from "./demo-login";
import { donorRedirectSearch } from "./donor-redirect";
import {
  assertSupabaseDatasourceAllowedForE2EBypass,
  e2eAuthCookieNamesToRead,
  getE2EAuthCookieNameForProxyHost,
  isE2EAuthBypassEnabled,
  parseE2EAuthCookieValue,
} from "./e2e-auth";
import type { E2EAuthSession } from "./e2e-auth";
import { AGENT_ENDPOINT_PATH } from "./agent-paths";
import { frontNotFound, withoutCookies } from "./front";
import {
  admitApiMutation,
  admitPolicyReport,
  isPolicyReportAddress,
} from "./mutation-admission";
import {
  anonymousRequest,
  isOrganizationNameRequest,
} from "./organization-name";
import { isOperationsAddress, operationsNamesFromEnv } from "./operator-area";
import { hasAnyRole } from "./permissions";
import type { RoleSnapshot } from "./permissions";
import { readActiveAssignments } from "./principal/assignment";
import { listE2EAuthAssignments } from "./principal/e2e-assignments";
import {
  createRpcAssignmentReader,
  withReadErrorCause,
} from "./principal/reader";
import {
  applyProtectedActionHeaders,
  doorwayWithoutEndedSession,
  isProtectedActionDoorwayPath,
} from "./protected-action-doorway";
import { providerDidNotAnswer } from "./provider-answer";
import {
  ADDRESS_PREFIX_HEADER,
  ASSIGNMENT_HEADER,
  PATHNAME_HEADER,
  ROLE_CLASS_HEADER,
  setCoreNameHeader,
  setVerifiedNameHeaders,
  stripTrustedProxyHeaders,
  TENANT_HEADER,
  TENANT_REWRITE_HEADER,
} from "./request-headers";
import type { VerifiedNameFacts } from "./request-headers";
import {
  isListedOperator,
  isSuspendedTenantDonor,
  isUnassignedGiver,
} from "./resolve-user-role";
import {
  isListedRouteMatch,
  matchesListedRoute,
  matchesProtectedPrefix,
} from "./route-matching";
import { encodedPathname, resolveRoutePath } from "./route-path";
import {
  isSharedDonorHost,
  isSharedDonorPage,
  sharedDonorDestination,
} from "./shared-donor-address";
import { readBearerStaffSession } from "./staff-bearer-session";
import {
  isActivitySignal,
  isCoreSessionHost,
  isStaffExpiryRedirect,
  sessionUnavailable,
  staffSessionRefusal,
} from "./staff-session";
import {
  CHOOSER_PATH,
  isOutsideTenantSegment,
  parseSubRoleAddress,
  parseTenantAddress,
  refusesAddressOnName,
} from "./tenant-address";
import {
  decideLanding,
  decideNameAddress,
  decideTenantAddress,
} from "./tenant-address-decisions";
import {
  decideWebStudioAccess,
  isStrayWebStudioChooserPath,
  isWebStudioApiPath,
  isWebStudioPath,
  WEB_STUDIO_CHOOSER_PATH,
  WEB_STUDIO_TENANT_COOKIE,
} from "./web-studio";
import type { WebStudioCookieState } from "./web-studio";
import {
  refreshWebStudioApiSession,
  webStudioChooserUrl,
  webStudioEntryRedirect,
} from "./web-studio-proxy";

import type { ActiveAssignment, RoleClass } from "./principal/types";

export interface AuthMiddlewareOptions {
  publicRoutes?: string[];
  authRoutes?: string[];
  protectedRoutePrefixes?: string[];
  unauthenticatedRedirects?: UnauthenticatedRedirectRule[];
  loginPath?: string;
  redirectAuthenticatedTo?: string;
  unauthorizedRedirectTo?: string;
  unassignedDonorRedirectTo?: string;
  suspendedDonorRedirectTo?: string;
  donorAccountOrigin?: (tenantId: string) => Promise<string | null>;
  operatorRedirectTo?: string;
  allowedRoles?: readonly UserRole[];
  roleClass?: RoleClass;
  allowApi?: boolean;
  resolveUserRole?: (args: UserRoleLookup) => Promise<RoleSnapshot | null>;
  tenantAddress?: boolean;
  organizationChoicePaths?: readonly string[];
  designationPaths?: readonly string[];
  webStudio?: {
    readCookie: (value: string | undefined) => Promise<WebStudioCookieState>;
  };
  rootRedirect?: { signedOut: string };
  resolvePage?: (page: TenantPageRequest) => Promise<string>;
}

export interface TenantPageRequest {
  readonly pathname: string;
  readonly request: Request;
}

export type SupabaseUserRoleReader = SupabaseClient<Database>;

interface UserRoleLookup {
  userId: string;
  supabase: SupabaseUserRoleReader;
  request: NextRequest;
  roleClass: RoleClass | null;
  nameTenantId?: string;
  designationDecides?: true;
}

interface StaffDeadlines {
  deadlines?: string;
}

interface SessionUserRead {
  user: User | null;
  error: unknown;
}

function userRoleLookup(
  lookup: UserRoleLookup,
  nameTenantId: string | undefined,
  opensForDesignation = false,
): UserRoleLookup {
  if (nameTenantId) {
    lookup.nameTenantId = nameTenantId;
  } else if (opensForDesignation) {
    lookup.designationDecides = true;
  }

  return lookup;
}

async function readSessionUser(
  supabase: SupabaseUserRoleReader,
): Promise<SessionUserRead> {
  try {
    const { data, error } = await supabase.auth.getUser();

    return { user: data.user, error };
  } catch (error) {
    return { user: null, error };
  }
}

export interface UnauthenticatedRedirectRule {
  prefix: string;
  redirectTo: string;
  preserveNext?: boolean;
}

const DEFAULT_AUTH_ROUTES = ["/login", "/register"] as const;

const TENANT_REWRITE_MARKER = crypto.randomUUID();

function isPublicRoute(pathname: string, publicRoutes: string[]) {
  return isListedRouteMatch(pathname, publicRoutes, matchesListedRoute);
}

function isProtectedRoute(pathname: string, prefixes: string[]) {
  return isListedRouteMatch(pathname, prefixes, matchesProtectedPrefix);
}

function forwardedRequestHeaders(
  request: NextRequest,
  pathname: string,
  roleClass: RoleClass | null,
  isApiRequest: boolean,
  name: VerifiedNameFacts,
) {
  const requestHeaders = new Headers(request.headers);

  if (roleClass) {
    requestHeaders.set(ROLE_CLASS_HEADER, roleClass);
  } else {
    requestHeaders.delete(ROLE_CLASS_HEADER);
  }

  stripTrustedProxyHeaders(requestHeaders, {
    keepApiScopeClaims: isApiRequest,
  });
  requestHeaders.set(PATHNAME_HEADER, pathname);
  requestHeaders.delete(STAFF_DEADLINES_HEADER);
  setVerifiedNameHeaders(requestHeaders, name);

  if (!name.nameTenantId && !isOrganizationNameRequest(request)) {
    setCoreNameHeader(requestHeaders);
  }

  return requestHeaders;
}

function withPathHeader(
  request: NextRequest,
  pathname: string,
  roleClass: RoleClass | null,
  name: VerifiedNameFacts,
) {
  return NextResponse.next({
    request: {
      headers: forwardedRequestHeaders(
        request,
        pathname,
        roleClass,
        pathname.startsWith("/api/"),
        name,
      ),
    },
  });
}

export async function anonymousPassThrough(
  request: NextRequest,
  pathname: string,
  roleClass: RoleClass | null,
  name: VerifiedNameFacts = {},
): Promise<NextResponse> {
  const refusal = isPolicyReportAddress(request)
    ? admitPolicyReport(request)
    : await admitApiMutation(request, pathname, roleClass);

  if (refusal) {
    return refusal;
  }

  return NextResponse.next({
    request: {
      headers: forwardedRequestHeaders(
        anonymousRequest(request),
        pathname,
        roleClass,
        pathname.startsWith("/api/"),
        name,
      ),
    },
  });
}

export function agentPassThrough(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;

  const headers = forwardedRequestHeaders(
    withoutCookies(request),
    pathname,
    null,
    false,
    {},
  );

  if (pathname !== AGENT_ENDPOINT_PATH) {
    headers.delete("authorization");
  }

  return NextResponse.next({ request: { headers } });
}

export function appUrl(request: NextRequest, path: string): URL {
  const base = request.nextUrl.basePath || "";

  return new URL(prefixPath(base, path), request.nextUrl.origin);
}

function rootRedirectResponse(
  request: NextRequest,
  path: string,
  carrier: NextResponse,
): NextResponse {
  const response = new NextResponse(null, {
    status: 307,
    headers: {
      location: appUrl(request, path).toString(),
      "cache-control": "no-store",
    },
  });

  for (const cookie of carrier.cookies.getAll()) {
    response.cookies.set(cookie);
  }

  return response;
}

function buildRedirectUrl(
  request: NextRequest,
  path: string,
  next?: string | null,
) {
  const url = appUrl(request, path);

  if (next) {
    url.searchParams.set("next", next);
  }

  return url;
}

function findUnauthenticatedRedirectRule(
  pathname: string,
  rules: UnauthenticatedRedirectRule[],
) {
  return rules.find((rule) => matchesProtectedPrefix(pathname, rule.prefix));
}

function endedSessionReason(
  request: NextRequest,
  policy: SessionCookiePolicy,
): SessionEndReason | null {
  const end = readSessionEnd(policy, request.cookies.getAll());
  const signal = request.cookies.get(policy.signalName)?.value;

  return end && (!signal || signal === end.signal) ? end.reason : null;
}

function buildUnauthenticatedRedirectUrl(
  request: NextRequest,
  page: { pathname: string; returnPathname: string },
  loginPath: string,
  rules: UnauthenticatedRedirectRule[],
  reason: SessionEndReason | null,
) {
  const rule = findUnauthenticatedRedirectRule(page.pathname, rules);
  const redirectPath = rule?.redirectTo ?? loginPath;
  const shouldPreserveNext = rule?.preserveNext ?? true;

  const next = shouldPreserveNext
    ? safeNextParam(`${page.returnPathname}${donorRedirectSearch(request)}`)
    : null;

  const url = buildRedirectUrl(request, redirectPath, next);

  if (reason) {
    url.searchParams.set("reason", reason);
  }

  return url;
}

function withSessionFrom<T extends NextResponse>(
  response: T,
  cookieSource: NextResponse,
): T {
  for (const name of ["Cache-Control", "Expires", "Pragma"]) {
    const value = cookieSource.headers.get(name);

    if (value !== null) {
      response.headers.set(name, value);
    }
  }

  cookieSource.cookies.getAll().forEach((cookie) => {
    response.cookies.set(cookie);
  });

  return response;
}

function redirectWithCookies(url: URL, cookieSource: NextResponse) {
  return withSessionFrom(NextResponse.redirect(url), cookieSource);
}

function logMissingSupabaseConfig(
  pathname: string,
  config: SupabasePublicConfig,
) {
  const missing: string[] = [];

  if (!config.url) {
    missing.push("NEXT_PUBLIC_SUPABASE_URL");
  }

  if (!config.key) {
    missing.push(
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY|NEXT_PUBLIC_SUPABASE_ANON_KEY",
    );
  }

  const missingHint =
    missing.length > 0 ? ` Missing: ${missing.join(", ")}.` : "";

  console.error(
    `[auth] Supabase auth config missing in proxy.${missingHint} Failing closed for protected path "${pathname}".`,
  );
}

function rewriteLeftServerResponse(pathname: string) {
  const message =
    "Tenant address rewrite left the server: the proxy received its own " +
    `rewritten request for "${pathname}". Next treats a rewrite as external ` +
    "when the server is bound to a loopback IP address such as 127.0.0.1 " +
    "or ::1; " +
    "bind it to localhost (record D-19).";

  console.error(`[auth] ${message}`);

  return new NextResponse(message, {
    status: 500,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

function withSearch(request: NextRequest, pathname: string) {
  return `${pathname}${request.nextUrl.search}`;
}

export function ownOriginUrl(request: NextRequest, path: string): URL | null {
  if (!path.startsWith("/")) {
    return null;
  }

  const url = appUrl(request, path);

  return url.origin === request.nextUrl.origin && !url.pathname.startsWith("//")
    ? url
    : null;
}

function refusedAddress(): NextResponse {
  return new NextResponse(null, { status: 404 });
}

function chooserUrl(
  request: NextRequest,
  tenantId: string | null,
  next: string,
) {
  const url = appUrl(request, CHOOSER_PATH);

  if (tenantId) {
    url.searchParams.set("tenant", tenantId);
  }

  url.searchParams.set("next", next);

  return url;
}

function isRoleAllowedForApp(
  role: UserRole,
  allowedRoles: readonly UserRole[] | undefined,
) {
  if (!allowedRoles || allowedRoles.length === 0) {
    return true;
  }

  return allowedRoles.includes(role);
}

async function readSurfaceAssignments(
  userId: string | null,
  bypassSession: E2EAuthSession | null,
  supabase: SupabaseUserRoleReader,
): Promise<readonly ActiveAssignment[] | null> {
  if (!userId) {
    return bypassSession ? listE2EAuthAssignments(bypassSession) : null;
  }

  const { reader, readError } = withReadErrorCause(
    createRpcAssignmentReader(supabase),
  );

  const read = await readActiveAssignments(userId, reader);

  if (!read.ok) {
    reportAccessDiagnostic("membership_query_failed", readError());

    return null;
  }

  return read.assignments;
}

export function createAuthMiddleware(options: AuthMiddlewareOptions = {}) {
  const publicRoutes = options.publicRoutes ?? [];
  const authRoutes = options.authRoutes ?? [...DEFAULT_AUTH_ROUTES];
  const protectedRoutePrefixes = options.protectedRoutePrefixes ?? ["/"];
  const unauthenticatedRedirects = options.unauthenticatedRedirects ?? [];
  const loginPath = options.loginPath ?? "/login";
  const allowApi = options.allowApi ?? true;
  const allowedRoles = options.allowedRoles;
  const redirectAuthenticatedTo = options.redirectAuthenticatedTo;
  const unauthorizedRedirectTo = options.unauthorizedRedirectTo ?? loginPath;
  const resolveUserRole = options.resolveUserRole;
  const roleClass = options.roleClass ?? null;
  const tenantAddress = options.tenantAddress === true;
  const webStudio = options.webStudio ?? null;

  if (allowedRoles && allowedRoles.length > 0 && !resolveUserRole) {
    throw new Error(
      "createAuthMiddleware: `allowedRoles` was provided without `resolveUserRole`. " +
        "Role enforcement fails closed, so every signed-in user would be redirected " +
        "from every protected route. Pass a `resolveUserRole` implementation.",
    );
  }

  const publicInside = tenantAddress
    ? publicRoutes.filter((route) => !isOutsideTenantSegment(route))
    : [];

  if (publicInside.length > 0) {
    throw new Error(
      `createAuthMiddleware: public route(s) ${publicInside.join(", ")} lie ` +
        "inside the tenant segment. Add each page outside it to " +
        "OUTSIDE_TENANT_SEGMENT_ROOTS (packages/auth/tenant-address.ts), the " +
        "one list of addresses outside the segment, or drop the route.",
    );
  }

  if (tenantAddress && !roleClass) {
    throw new Error(
      "createAuthMiddleware: `tenantAddress` needs the surface's `roleClass`, " +
        "because the membership decision reads only rows of that class.",
    );
  }

  if (webStudio && roleClass !== "staff") {
    throw new Error(
      "createAuthMiddleware: `webStudio` needs the staff `roleClass`: Web " +
        "Studio acts on staff rows.",
    );
  }

  return async function authMiddleware(
    request: NextRequest,
    name: VerifiedNameFacts = {},
    parseAddress = parseTenantAddress,
  ) {
    const { nameTenantId, accountTenantId } = name;
    const addressPathname = request.nextUrl.pathname;

    if (isPolicyReportAddress(request)) {
      return await anonymousPassThrough(
        request,
        addressPathname,
        roleClass,
        name,
      );
    }

    const refusal = await admitApiMutation(request, addressPathname, roleClass);

    if (refusal) {
      return refusal;
    }

    if (
      tenantAddress &&
      request.headers.get(TENANT_REWRITE_HEADER) === TENANT_REWRITE_MARKER
    ) {
      return rewriteLeftServerResponse(addressPathname);
    }

    const onName = tenantAddress && nameTenantId !== undefined;

    if (onName && refusesAddressOnName(addressPathname, roleClass)) {
      return frontNotFound();
    }

    const address =
      tenantAddress && !onName ? parseAddress(addressPathname) : null;

    const nameAddress = onName ? parseSubRoleAddress(addressPathname) : null;

    const sentPathname =
      (address ?? nameAddress)?.innerPathname ?? addressPathname;

    const resolved = tenantAddress
      ? { pathname: sentPathname }
      : resolveRoutePath(addressPathname);

    if (resolved === null) {
      return frontNotFound();
    }

    const { pathname } = resolved;

    const returnPathname = tenantAddress
      ? addressPathname
      : encodedPathname(pathname);

    const inName = <Row extends { tenantId: string }>(rows: readonly Row[]) =>
      nameTenantId ? rows.filter((row) => row.tenantId === nameTenantId) : rows;

    const isApi = allowApi && pathname.startsWith("/api/");
    const isStudioApi = webStudio && isWebStudioApiPath(pathname);
    const hasCookies = Boolean(request.headers.get("cookie"));

    const gatePolicy = hasCookies
      ? sessionCookiePolicyForRequest(request)
      : null;

    let endReason = gatePolicy && endedSessionReason(request, gatePolicy);

    const carriesSession =
      gatePolicy !== null &&
      request.cookies
        .getAll()
        .some(({ name: cookieName }) =>
          isSessionCookieName(gatePolicy, cookieName),
        );

    const isEve = pathname.startsWith("/eve/");

    const activity =
      nameTenantId === undefined && isActivitySignal(request, addressPathname);

    const bearer =
      isApi || isStudioApi || isEve ? getUserBearerToken(request) : null;

    const answersApi = isApi || (isEve && bearer !== null);

    const refuseBearer = async () => {
      if (!bearer) {
        return null;
      }

      const { state } = await readBearerStaffSession(bearer, null, activity);

      if (state === "active" || state === "unrestricted") {
        return null;
      }

      const status = state === "unavailable" ? 503 : 401;

      return NextResponse.json(
        { error: "Staff session unavailable." },
        { status, headers: SESSION_CACHE_HEADERS },
      );
    };

    if (!carriesSession) {
      const refused = await refuseBearer();

      if (refused) {
        return refused;
      }
    }

    if (answersApi && !carriesSession) {
      if (address) {
        return new NextResponse(null, { status: 404 });
      }

      return withPathHeader(request, sentPathname, roleClass, name);
    }

    if (isStudioApi && !carriesSession) {
      if (address) {
        return refusedAddress();
      }

      return await refreshWebStudioApiSession(
        request,
        pathname,
        roleClass,
        name,
      );
    }

    if (webStudio && !address && isStrayWebStudioChooserPath(pathname)) {
      const target = ownOriginUrl(
        request,
        withSearch(request, WEB_STUDIO_CHOOSER_PATH),
      );

      return target ? NextResponse.redirect(target) : refusedAddress();
    }

    if ((answersApi || isStudioApi) && address) {
      return refusedAddress();
    }

    const config = getSupabasePublicConfig();
    const { url, key } = config;

    const isAuthRoute = authRoutes.some((route) =>
      matchesListedRoute(pathname, route),
    );

    const isExplicitlyPublic =
      isAuthRoute || isPublicRoute(pathname, publicRoutes);

    if (address && (isExplicitlyPublic || isOutsideTenantSegment(pathname))) {
      const target = ownOriginUrl(request, withSearch(request, pathname));

      return target ? NextResponse.redirect(target) : refusedAddress();
    }

    const doorway =
      isPublicRoute(pathname, publicRoutes) &&
      isProtectedActionDoorwayPath(pathname);

    if (doorway && (!carriesSession || !url || !key)) {
      return applyProtectedActionHeaders(
        withPathHeader(request, sentPathname, roleClass, name),
      );
    }

    const isProtectedPath =
      address !== null ||
      nameAddress !== null ||
      isProtectedRoute(pathname, protectedRoutePrefixes);

    const requiresAuthentication = !isExplicitlyPublic && isProtectedPath;

    const atRoot =
      Boolean(options.rootRedirect) &&
      pathname === "/" &&
      !address &&
      !nameAddress;

    if (!url || !key) {
      const refused = await refuseBearer();

      if (refused) {
        return refused;
      }

      if (options.rootRedirect && atRoot) {
        return rootRedirectResponse(
          request,
          options.rootRedirect.signedOut,
          new NextResponse(),
        );
      }

      if (requiresAuthentication) {
        logMissingSupabaseConfig(sentPathname, config);

        const redirectUrl = buildUnauthenticatedRedirectUrl(
          request,
          { pathname, returnPathname },
          loginPath,
          unauthenticatedRedirects,
          endReason,
        );

        if (
          !findUnauthenticatedRedirectRule(pathname, unauthenticatedRedirects)
        ) {
          redirectUrl.searchParams.set("error", "auth_misconfigured");
        }

        return NextResponse.redirect(redirectUrl);
      }

      return withPathHeader(request, sentPathname, roleClass, name);
    }

    const requestHeaders = forwardedRequestHeaders(
      request,
      addressPathname,
      roleClass,
      Boolean(isApi || isStudioApi),
      name,
    );

    const refreshHeaders = new Headers();

    const forwarding = (
      cookies: ReturnType<NextResponse["cookies"]["getAll"]>,
    ) => {
      const response = NextResponse.next({
        request: { headers: requestHeaders },
      });

      cookies.forEach((cookie) => {
        response.cookies.set(cookie);
      });
      refreshHeaders.forEach((value, headerName) => {
        response.headers.set(headerName, value);
      });

      return response;
    };

    let supabaseResponse = forwarding([]);

    const opensStudioPage =
      !isStudioApi && request.headers.get("sec-fetch-dest") === "document";

    const refusedAsApi =
      isApi || isEve || (isWebStudioPath(pathname) && !opensStudioPage);

    const writesCookies =
      !isApi ||
      isCoreSessionHost(request.headers.get("host") ?? request.nextUrl.host);

    const policy = sessionCookiePolicyForRequest(request, { url });

    if (!policy) {
      throw new Error("Supabase URL names no project.");
    }

    const session = sessionCookieClient(policy, {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, cacheHeaders) {
        cookiesToSet.forEach(({ name: cookieName, value }) => {
          request.cookies.set(cookieName, value);
        });
        const cookieHeader = request.headers.get("cookie");

        if (cookieHeader === null) {
          requestHeaders.delete("cookie");
        } else {
          requestHeaders.set("cookie", cookieHeader);
        }

        const leavesThemToThePage =
          refusedAsApi &&
          endReason === "expired" &&
          cookiesToSet.every(({ options: { maxAge } }) => maxAge === 0);

        Object.entries(cacheHeaders).forEach(([headerName, value]) => {
          refreshHeaders.set(headerName, value);
        });
        supabaseResponse = forwarding(supabaseResponse.cookies.getAll());
        cookiesToSet.forEach(
          ({ name: cookieName, value, options: cookieOptions }) => {
            if (!leavesThemToThePage && writesCookies) {
              supabaseResponse.cookies.set(cookieName, value, cookieOptions);
            }
          },
        );
      },
    });

    const supabase = createServerClient<Database>(url, key, session.options);

    const carried = request.cookies.getAll();
    const { user, error: userError } = await readSessionUser(supabase);

    await session.settle();

    if (!user && carriesSession && providerDidNotAnswer(userError)) {
      return sessionUnavailable(request);
    }

    const confirmedEnd =
      !user && carriesSession && !endReason && writesCookies
        ? await confirmedSessionEnd(userError, {
            method: request.method,
            pathname,
            policy,
            carried,
          })
        : null;

    if (confirmedEnd) {
      endReason = confirmedEnd.reason;

      const leavesThemToThePage = refusedAsApi && endReason === "expired";

      const clears = leavesThemToThePage
        ? []
        : supabaseResponse.cookies.getAll();

      supabaseResponse = forwarding([
        ...confirmedEnd.marker.map(
          ({ name: cookieName, value, options: cookieOptions }) => ({
            name: cookieName,
            value,
            ...cookieOptions,
          }),
        ),
        ...clears,
      ]);
    }

    if (user && carriesSession) {
      const limited: StaffDeadlines = {};

      const staffRefusal = await staffSessionRefusal(request, supabase, {
        api: refusedAsApi,
        policy,
        touch: activity && !getBearerToken(request),
        endSession: () => supabase.auth.signOut({ scope: "local" }),
        onActive: ({ deadlines }) => {
          if (deadlines) {
            limited.deadlines = JSON.stringify(deadlines);
          }
        },
      });

      if (staffRefusal && doorway && isStaffExpiryRedirect(staffRefusal)) {
        return doorwayWithoutEndedSession(request, staffRefusal, (bare) =>
          withPathHeader(bare, sentPathname, roleClass, name),
        );
      }

      if (staffRefusal) {
        return staffRefusal;
      }

      if (limited.deadlines && !isApi && !isStudioApi && !isEve) {
        requestHeaders.set(STAFF_DEADLINES_HEADER, limited.deadlines);
        supabaseResponse = forwarding(supabaseResponse.cookies.getAll());
      }
    }

    if (carriesSession) {
      const refused = await refuseBearer();

      if (refused) {
        return refused;
      }
    }

    if (doorway) {
      return applyProtectedActionHeaders(supabaseResponse);
    }

    if (answersApi || isStudioApi) {
      return supabaseResponse;
    }

    if (
      user &&
      options.donorAccountOrigin &&
      !accountTenantId &&
      !nameTenantId &&
      isSharedDonorPage(request, pathname)
    ) {
      const destination = await sharedDonorDestination(
        request,
        pathname,
        user.id,
        supabase,
        options.donorAccountOrigin,
      );

      if (destination.kind === "account") {
        if (destination.endSession) {
          await supabase.auth.signOut({ scope: "local" }).catch(() => null);
          await session.settle();

          const clears = sessionCookieClears(policy, [
            ...carried,
            ...request.cookies.getAll(),
            ...supabaseResponse.cookies.getAll(),
          ]);

          for (const write of clears) {
            supabaseResponse.cookies.set(
              write.name,
              write.value,
              write.options,
            );
          }
        }

        return withSessionFrom(
          NextResponse.redirect(destination.target, {
            headers: {
              ...SESSION_CACHE_HEADERS,
              "Referrer-Policy": "no-referrer",
            },
          }),
          supabaseResponse,
        );
      }

      if (destination.kind === "unavailable") {
        return withSessionFrom(sessionUnavailable(request), supabaseResponse);
      }

      return pathname === unauthorizedRedirectTo
        ? supabaseResponse
        : redirectWithCookies(
            buildRedirectUrl(request, unauthorizedRedirectTo),
            supabaseResponse,
          );
    }

    let userId = user?.id ?? null;
    let bypassSession: E2EAuthSession | null = null;

    const e2eAuthBypassEnabled = isE2EAuthBypassEnabled();

    if (!userId && e2eAuthBypassEnabled && (isProtectedPath || atRoot)) {
      assertSupabaseDatasourceAllowedForE2EBypass(url);

      const cookieNames = e2eAuthCookieNamesToRead(
        getE2EAuthCookieNameForProxyHost(request.headers.get("host")),
      );

      for (const cookieName of cookieNames) {
        const e2eSession = await parseE2EAuthCookieValue(
          request.cookies.get(cookieName)?.value,
        );

        if (e2eSession && isRoleAllowedForApp(e2eSession.role, allowedRoles)) {
          userId = e2eSession.userId;
          bypassSession = e2eSession;
          break;
        }
      }
    }

    const deniedRolePath = async () => {
      const donorEntry =
        roleClass === "donor" &&
        !nameTenantId &&
        (atRoot ||
          isAuthRoute ||
          pathname === "/donor-dashboard" ||
          pathname.startsWith("/donor-dashboard/"));

      if (
        options.suspendedDonorRedirectTo &&
        donorEntry &&
        (await isSuspendedTenantDonor(supabase, accountTenantId))
      ) {
        return options.suspendedDonorRedirectTo;
      }

      if (
        options.unassignedDonorRedirectTo &&
        donorEntry &&
        (await isUnassignedGiver(supabase, accountTenantId))
      ) {
        return options.unassignedDonorRedirectTo;
      }

      return unauthorizedRedirectTo;
    };

    if (options.rootRedirect && atRoot) {
      if (!user) {
        return rootRedirectResponse(
          request,
          bypassSession
            ? (redirectAuthenticatedTo ?? "/")
            : options.rootRedirect.signedOut,
          supabaseResponse,
        );
      }

      const roleSnapshot = resolveUserRole
        ? await resolveUserRole(
            userRoleLookup(
              { userId: user.id, supabase, request, roleClass },
              nameTenantId ?? accountTenantId,
            ),
          )
        : null;

      const allowed =
        !allowedRoles ||
        allowedRoles.length === 0 ||
        (roleSnapshot !== null && hasAnyRole(roleSnapshot, allowedRoles));

      return rootRedirectResponse(
        request,
        allowed ? (redirectAuthenticatedTo ?? "/") : await deniedRolePath(),
        supabaseResponse,
      );
    }

    if (isPublicRoute(pathname, publicRoutes) && !isAuthRoute) {
      return supabaseResponse;
    }

    if (isAuthRoute) {
      if (user && redirectAuthenticatedTo) {
        const requestedNext = safeNextParam(
          request.nextUrl.searchParams.get("next"),
        );

        const nextPathname = requestedNext?.split("?")[0] ?? "";

        const openCheckout =
          roleClass === "donor" &&
          pathname === loginPath &&
          nextPathname === "/checkout" &&
          !isProtectedRoute("/checkout", protectedRoutePrefixes) &&
          isSharedDonorHost(request);

        if (
          !openCheckout &&
          !tenantAddress &&
          allowedRoles &&
          allowedRoles.length > 0
        ) {
          const roleSnapshot = resolveUserRole
            ? await resolveUserRole(
                userRoleLookup(
                  { userId: user.id, supabase, request, roleClass },
                  nameTenantId ?? accountTenantId,
                  options.designationPaths?.includes(nextPathname),
                ),
              )
            : null;

          if (!roleSnapshot || !hasAnyRole(roleSnapshot, allowedRoles)) {
            if (roleSnapshot) {
              reportAccessDiagnostic("role_denied");
            }

            return redirectWithCookies(
              buildRedirectUrl(request, await deniedRolePath()),
              supabaseResponse,
            );
          }
        }

        return redirectWithCookies(
          buildRedirectUrl(request, requestedNext ?? redirectAuthenticatedTo),
          supabaseResponse,
        );
      }

      return supabaseResponse;
    }

    if (isProtectedPath && !userId) {
      return redirectWithCookies(
        buildUnauthenticatedRedirectUrl(
          request,
          { pathname, returnPathname },
          loginPath,
          unauthenticatedRedirects,
          endReason,
        ),
        supabaseResponse,
      );
    }

    if (webStudio && userId && isProtectedPath && isWebStudioPath(pathname)) {
      if (pathname === WEB_STUDIO_CHOOSER_PATH) {
        return supabaseResponse;
      }

      const assignments = await readSurfaceAssignments(
        user?.id ?? null,
        bypassSession,
        supabase,
      );

      const decision = assignments
        ? decideWebStudioAccess({
            assignments,
            cookie: await webStudio.readCookie(
              request.cookies.get(WEB_STUDIO_TENANT_COOKIE)?.value,
            ),
            nameTenantId: nameTenantId ?? null,
          })
        : ({ kind: "refuse" } as const);

      const entry = webStudioEntryRedirect(
        request,
        pathname,
        decision,
        nameTenantId,
      );

      if (entry) {
        return redirectWithCookies(entry, supabaseResponse);
      }

      if (decision.kind === "allow") {
        return supabaseResponse;
      }

      if (decision.kind === "refuse" && assignments) {
        reportAccessDiagnostic("no_assignment");
      }

      return redirectWithCookies(
        decision.kind === "choose"
          ? webStudioChooserUrl(
              request,
              withSearch(request, pathname),
              null,
              decision.refused === true,
            )
          : buildRedirectUrl(request, unauthorizedRedirectTo),
        supabaseResponse,
      );
    }

    if (
      tenantAddress &&
      roleClass &&
      userId &&
      isProtectedPath &&
      !isOutsideTenantSegment(pathname)
    ) {
      const assignments = await readSurfaceAssignments(
        user?.id ?? null,
        bypassSession,
        supabase,
      );

      if (!assignments) {
        return redirectWithCookies(
          buildRedirectUrl(request, unauthorizedRedirectTo),
          supabaseResponse,
        );
      }

      const rewriteToPage = async (
        assignment: ActiveAssignment,
        prefix: string,
      ) => {
        requestHeaders.set(TENANT_HEADER, assignment.tenantId);
        requestHeaders.set(ASSIGNMENT_HEADER, assignment.assignmentId);
        requestHeaders.set(ADDRESS_PREFIX_HEADER, prefix);
        requestHeaders.set(TENANT_REWRITE_HEADER, TENANT_REWRITE_MARKER);

        const page = options.resolvePage
          ? await options.resolvePage({
              pathname,
              request: new Request(request.url, { headers: requestHeaders }),
            })
          : pathname;

        const target = ownOriginUrl(request, withSearch(request, page));

        return target
          ? withSessionFrom(
              NextResponse.rewrite(target, {
                request: { headers: requestHeaders },
              }),
              supabaseResponse,
            )
          : refusedAddress();
      };

      if (onName && nameTenantId) {
        const decision = decideNameAddress({
          assignments,
          roleClass,
          nameTenantId,
          subRole: nameAddress?.subRole ?? null,
        });

        switch (decision.kind) {
          case "refuse": {
            reportAccessDiagnostic("no_assignment");

            return redirectWithCookies(
              buildRedirectUrl(request, unauthorizedRedirectTo),
              supabaseResponse,
            );
          }

          case "without_sub_role": {
            const response = redirectWithCookies(
              buildRedirectUrl(request, withSearch(request, pathname)),
              supabaseResponse,
            );

            response.headers.set("Cache-Control", "no-store");

            return response;
          }

          case "choose": {
            return redirectWithCookies(
              chooserUrl(request, null, withSearch(request, pathname)),
              supabaseResponse,
            );
          }

          case "allow": {
            return await rewriteToPage(decision.assignment, decision.prefix);
          }

          default: {
            const exhaustive: never = decision;

            throw new Error(
              `Unhandled name-address decision: ${String(exhaustive)}`,
            );
          }
        }
      }

      if (!address) {
        const landing = decideLanding({
          assignments: inName(assignments),
          roleClass,
        });

        if (landing.kind === "refuse") {
          if (
            options.operatorRedirectTo &&
            user &&
            assignments.length === 0 &&
            isOperationsAddress(
              request.headers,
              operationsNamesFromEnv(process.env),
            ) &&
            (await isListedOperator(supabase))
          ) {
            return redirectWithCookies(
              buildRedirectUrl(request, options.operatorRedirectTo),
              supabaseResponse,
            );
          }

          reportAccessDiagnostic("no_assignment");

          return redirectWithCookies(
            buildRedirectUrl(request, unauthorizedRedirectTo),
            supabaseResponse,
          );
        }

        const target =
          landing.kind === "enter"
            ? ownOriginUrl(
                request,
                withSearch(
                  request,
                  `${landing.prefix}${pathname === "/" ? "" : pathname}`,
                ),
              )
            : chooserUrl(
                request,
                landing.tenantId,
                withSearch(request, pathname),
              );

        if (!target) {
          return refusedAddress();
        }

        return redirectWithCookies(target, supabaseResponse);
      }

      const decision = decideTenantAddress({
        assignments: inName(assignments),
        roleClass,
        tenantId: address.tenantId,
        subRole: address.subRole,
      });

      switch (decision.kind) {
        case "refuse": {
          reportAccessDiagnostic("no_assignment");

          return redirectWithCookies(
            buildRedirectUrl(request, unauthorizedRedirectTo),
            supabaseResponse,
          );
        }

        case "canonical": {
          const target = ownOriginUrl(
            request,
            withSearch(
              request,
              `${decision.prefix}${pathname === "/" ? "" : pathname}`,
            ),
          );

          if (!target) {
            return refusedAddress();
          }

          return redirectWithCookies(target, supabaseResponse);
        }

        case "choose": {
          return redirectWithCookies(
            chooserUrl(
              request,
              decision.tenantId,
              withSearch(request, pathname),
            ),
            supabaseResponse,
          );
        }

        case "allow": {
          return await rewriteToPage(decision.assignment, decision.prefix);
        }

        default: {
          const exhaustive: never = decision;

          throw new Error(
            `Unhandled tenant-address decision: ${String(exhaustive)}`,
          );
        }
      }
    }

    if (
      isProtectedPath &&
      user &&
      allowedRoles &&
      allowedRoles.length > 0 &&
      !(tenantAddress && pathname === CHOOSER_PATH) &&
      !options.organizationChoicePaths?.includes(pathname)
    ) {
      const roleSnapshot = resolveUserRole
        ? await resolveUserRole(
            userRoleLookup(
              { userId: user.id, supabase, request, roleClass },
              nameTenantId ?? accountTenantId,
              options.designationPaths?.includes(pathname),
            ),
          )
        : null;

      if (!roleSnapshot || !hasAnyRole(roleSnapshot, allowedRoles)) {
        if (roleSnapshot) {
          reportAccessDiagnostic("role_denied");
        }

        return redirectWithCookies(
          buildRedirectUrl(request, await deniedRolePath()),
          supabaseResponse,
        );
      }
    }

    return supabaseResponse;
  };
}
