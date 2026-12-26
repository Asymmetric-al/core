import {
  leaveCallback,
  returningFrom,
} from "@asym/api/admin/accounting/connection-return";
import { DOMAIN_PROBE_PATH } from "@asym/auth/domain-probe";
import {
  admitExemptRequest,
  admitFromFront,
  carriesFrontStamp,
  asStampedRequest,
  frontNotFound,
  frontRefusal,
  rebaseLocation,
  STAFF_EXEMPT_PATHS,
  STAFF_READ_ONLY_EXEMPT_PREFIXES,
  withoutCookies,
  withoutFrontHeaders,
} from "@asym/auth/front";
import { answerAdmittedRedirect } from "@asym/auth/legacy-redirects";
import { getAuthContext } from "@asym/auth/context";
import { createAuthMiddleware } from "@asym/auth/middleware";
import type { TenantPageRequest } from "@asym/auth/middleware";
import {
  admitOperationsSignIn,
  admitOperatorArea,
  OPERATOR_AREA_ROOT,
  refuseEveOffOperations,
} from "@asym/auth/operator-area";
import {
  isCoreFrontOrigin,
  isOrganizationNameRequest,
  organizationNameRefusal,
} from "@asym/auth/organization-name";
import { resolveUserRoleFromDatabase } from "@asym/auth/resolve-user-role";
import type { parseTenantAddress } from "@asym/auth/tenant-address";
import {
  APP_BASE_PATHS,
  isServeUnderPathsEnabled,
} from "@asym/database/document-reload";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import type { BindDataTools } from "../features/data-tools/binding-types";
import { resolveDataToolsPage } from "../features/data-tools/page-address";
import { requestCookie } from "../features/data-tools/request-cookie";
import { readWebStudioTenantCookie } from "../src/cms/web-studio-tenant-cookie";
import { legacyRedirects } from "./legacy-redirects";
import { isString } from "./value-guards";

export async function dataToolsPage(
  { pathname, request }: TenantPageRequest,
  bind?: BindDataTools,
): Promise<string> {
  return await resolveDataToolsPage({
    pathname,
    readAuth: async () =>
      await getAuthContext(request, {
        roleClass: "staff",
        allowAbsentScopeGeneration: true,
      }),
    readCookie: requestCookie(request),
    bind,
  });
}

const PROGRAM_PATHS = [
  "/.well-known/oauth-authorization-server",
  "/oauth/token",
  "/oauth/revoke",
];

const authProxy = createAuthMiddleware({
  publicRoutes: [
    "/auth/callback",
    "/login",
    "/register",
    "/forgot-password",
    "/invite",
    "/auth/link",
    "/api/auth/demo-account",
    "/no-access",
    "/boneyard",
    ...PROGRAM_PATHS,
  ],
  protectedRoutePrefixes: ["/"],
  loginPath: "/login",
  redirectAuthenticatedTo: "/",
  unauthorizedRedirectTo: "/no-access",
  operatorRedirectTo: OPERATOR_AREA_ROOT,
  roleClass: "staff",
  allowedRoles: ["staff", "admin"],
  resolveUserRole: resolveUserRoleFromDatabase,
  tenantAddress: true,
  organizationChoicePaths: ["/oauth/authorize"],
  webStudio: { readCookie: readWebStudioTenantCookie },
  resolvePage: async (page) => await dataToolsPage(page),
});

async function authorize(
  request: NextRequest,
  parseAddress: typeof parseTenantAddress,
) {
  const response = await authProxy(
    PROGRAM_PATHS.includes(request.nextUrl.pathname)
      ? withoutCookies(request)
      : request,
    undefined,
    parseAddress,
  );

  const provider = returningFrom(request);

  if (!provider || response.status < 400) {
    return response;
  }

  const left = leaveCallback(
    request,
    response.status === 401 ? "wrong_session" : "unavailable",
    provider,
  );

  for (const cookie of response.cookies.getAll()) {
    left.cookies.set(cookie);
  }

  return left;
}

function refuseServiceWorker(request: NextRequest): NextResponse | null {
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

const SAFE_NEXT_PATH =
  /^\/(?:admin\/)?_next\/(?:(?:(?:\.?(?:[^/.%\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))|\.\.(?:[^/%\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd])))(?:[^/%\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))*)(?:\/|$))*$/;

const REQUEST_META_SYMBOL = Symbol.for("NextInternalRequestMeta");

function extractRawPathname(url: string | undefined): string | null {
  if (!isString(url) || !url) {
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
    typeof meta.initURL === "string"
  );
}

function requestMetaInitUrl(request: NextRequest): string | null {
  if (!(REQUEST_META_SYMBOL in request)) {
    return null;
  }

  const meta = request[REQUEST_META_SYMBOL];

  return carriesInitUrl(meta) ? meta.initURL : null;
}

function rawCandidatePathnames(request: NextRequest): string[] {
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

function refuseNextTraversal(request: NextRequest): NextResponse | null {
  for (const pathname of rawCandidatePathnames(request)) {
    if (
      (pathname.startsWith("/_next/") ||
        pathname.startsWith("/admin/_next/")) &&
      !SAFE_NEXT_PATH.test(pathname)
    ) {
      return new NextResponse(null, {
        status: 404,
        headers: {
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }
  }

  return null;
}

export async function runProxy(
  request: NextRequest,
  parseAddress: typeof parseTenantAddress,
) {
  const serviceWorkerRefusal = refuseServiceWorker(request);

  if (serviceWorkerRefusal) {
    return serviceWorkerRefusal;
  }

  const nextTraversalRefusal = refuseNextTraversal(request);

  if (nextTraversalRefusal) {
    return nextTraversalRefusal;
  }

  if (request.nextUrl.pathname === DOMAIN_PROBE_PATH) {
    return frontNotFound();
  }

  const exemptPaths: readonly string[] = STAFF_EXEMPT_PATHS;

  if (
    isOrganizationNameRequest(request, process.env) &&
    !(isServeUnderPathsEnabled() && carriesFrontStamp(request)) &&
    !(
      isServeUnderPathsEnabled() &&
      exemptPaths.includes(request.nextUrl.pathname)
    )
  ) {
    return organizationNameRefusal();
  }

  const operatorArea = await admitOperatorArea(request, process.env);

  if (operatorArea) {
    return operatorArea;
  }

  const eveRefusal = refuseEveOffOperations(request, process.env);

  if (eveRefusal) {
    return eveRefusal;
  }

  if (!isServeUnderPathsEnabled()) {
    return await authorize(withoutFrontHeaders(request), parseAddress);
  }

  const operationsSignIn = await admitOperationsSignIn(request, process.env);

  if (operationsSignIn) {
    return operationsSignIn;
  }

  const admission = await admitFromFront(request, {
    prefix: APP_BASE_PATHS.admin,
    key: process.env.FRONT_STAMP_KEY,
    previousKey: process.env.FRONT_STAMP_KEY_PREVIOUS,
    exempt: STAFF_EXEMPT_PATHS,
    readOnlyPrefixes: STAFF_READ_ONLY_EXEMPT_PREFIXES,
  });

  if (admission.kind === "refused") {
    return frontRefusal();
  }

  if (admission.kind === "exempt") {
    return await admitExemptRequest(request, admission.pathname, "staff");
  }

  if (!isCoreFrontOrigin(admission.origin, process.env)) {
    return organizationNameRefusal();
  }

  const response =
    answerAdmittedRedirect(request, legacyRedirects) ??
    (await authorize(
      asStampedRequest(request, admission.origin, admission.visitor),
      parseAddress,
    ));

  return rebaseLocation(response, request.nextUrl.origin, admission.origin);
}
