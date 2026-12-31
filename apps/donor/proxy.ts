import { agentEndpointIssuer } from "@asym/api/agent-access/connections-open";
import { ownDonorOrigin } from "@asym/api/auth/donor-account-origin";
import { isAgentPath } from "@asym/auth/agent-paths";
import { isUnswitchedDonorAddress } from "@asym/auth/core-names";
import {
  answerDomainProbe,
  DOMAIN_PROBE_HEADER,
  DOMAIN_PROBE_PATH,
} from "@asym/auth/domain-probe";
import { lookUpDonorAccountName } from "@asym/auth/donor-account-name";
import {
  donorAccountOrigin,
  isDonorAccountZoneSet,
} from "@asym/auth/donor-account-zone";
import {
  frontNotFound,
  matchesDashboardPrefix,
  rawCandidatePathnames,
  refuseServiceWorker,
  routeToDashboard,
  withoutFrontHeaders,
} from "@asym/auth/front";
import {
  anonymousPassThrough,
  createAuthMiddleware,
} from "@asym/auth/middleware";
import { isPolicyReportAddress } from "@asym/auth/mutation-admission";
import {
  isAnonymousDonorPath,
  isOrganizationNameRequest,
  organizationNameRefusal,
  requestHost,
} from "@asym/auth/organization-name";
import {
  PAGE_SCOPE_HEADERS,
  ROLE_CLASS_HEADER,
} from "@asym/auth/request-headers";
import { resolveUserRoleFromDatabase } from "@asym/auth/resolve-user-role";
import {
  lookUpVerifiedName,
  verifiedNameUnavailable,
} from "@asym/auth/verified-name";
import { isServeUnderPathsEnabled } from "@asym/database/document-reload";
import { NextResponse } from "next/server";

import { ACCOUNT_ADDRESS_PATH } from "./lib/account-address";
import { answerAgentPath } from "./lib/agent-endpoint";
import {
  publicRequestHost,
  resolvePublicSitePath,
} from "./lib/public-release-request";
import {
  admitOnOrganizationName,
  answerHomeAlias,
  homeRedirect,
  isPublicReleaseAdmissionOn,
  reservedPathNotFound,
} from "./lib/release-admission";
import {
  carriesNameGeneration,
  DONOR_NOT_FOUND_ROUTE,
  HOME_ALIAS_PATH,
  isCatchAllOnlyPath,
  isCodeOwnedPath,
  isGuestGivingOpen,
  isPlainDashboardPath,
  isReservedPathInAnotherCase,
  isUnroutedReservedPath,
  resolveDonorPath,
  SITE_NOT_FOUND_ROUTE,
} from "./lib/route-policy";

import type { ResolvedDonorPath } from "./lib/route-policy";
import type { AuthMiddlewareOptions } from "@asym/auth/middleware";
import type { NextRequest } from "next/server";

const GIVING_OPEN = isGuestGivingOpen();
const PUBLIC_MEDIA_PREFIX = "/api/media/";

const authOptions: AuthMiddlewareOptions = {
  publicRoutes: [
    "/",
    "/auth/callback",
    "/auth/link",
    "/auth/hand-off",
    "/register",
    "/forgot-password",
    "/api/auth/demo-account",
    "/sitemap.xml",
    "/robots.txt",
    "/no-access",
  ],
  // Checkout needs a signed-in donor, so signed-out visitors go to sign-in
  // with the gift kept in `next` and come straight back to it. They never
  // reach the payment UI or the donate API first.
  protectedRoutePrefixes: [
    "/donor-dashboard",
    ...(GIVING_OPEN ? [] : ["/checkout"]),
  ],
  loginPath: "/login",
  redirectAuthenticatedTo: "/donor-dashboard",
  unauthorizedRedirectTo: "/no-access",
  unassignedDonorRedirectTo: "/auth/claim",
  suspendedDonorRedirectTo: "/auth/monthly-gifts",
  rootRedirect: { signedOut: "/login" },
  roleClass: "donor",
  donorAccountOrigin: ownDonorOrigin,
  allowedRoles: ["donor"],
  resolveUserRole: resolveUserRoleFromDatabase,
};

const authProxy = createAuthMiddleware(authOptions);

function probeKeys() {
  return isServeUnderPathsEnabled()
    ? {
        key: process.env.FRONT_STAMP_KEY_ADMIN,
        previousKey: process.env.FRONT_STAMP_KEY_PREVIOUS,
      }
    : {
        key: process.env.FRONT_STAMP_KEY_ADMIN ?? process.env.FRONT_STAMP_KEY,
        previousKey: process.env.FRONT_STAMP_KEY_PREVIOUS,
      };
}

function answerProbe(request: NextRequest) {
  return answerDomainProbe({
    method: request.method,
    host: request.headers.get("host"),
    target: "front",
    header: request.headers.get(DOMAIN_PROBE_HEADER),
    keys: probeKeys(),
  });
}

async function organizationName(request: NextRequest) {
  if (request.nextUrl.pathname === DOMAIN_PROBE_PATH) {
    return await answerProbe(request);
  }

  const { pathname } = request.nextUrl;

  if (isAgentPath(pathname) && agentEndpointIssuer() !== null) {
    return await answerAgentPath(request);
  }

  const resolved = resolvePublicSitePath(pathname);
  const host = publicRequestHost(request.headers);
  const onPaths = isServeUnderPathsEnabled();
  const cleaned = withoutFrontHeaders(request, { stripForwardedHost: onPaths });

  if (resolved === null) {
    return isPlainDashboardPath(pathname)
      ? await reservedPathNotFound(cleaned, host, {
          pathname,
          transport: "none",
        })
      : organizationNameRefusal();
  }

  if (isReservedPathInAnotherCase(resolved.pathname)) {
    return await reservedPathNotFound(cleaned, host, resolved);
  }

  if (resolved.pathname === HOME_ALIAS_PATH) {
    if (resolved.transport !== "none") {
      return frontNotFound();
    }

    return host
      ? await answerHomeAlias(request, host)
      : organizationNameRefusal();
  }

  if (
    (!isPolicyReportAddress(request) &&
      !isAnonymousDonorPath(resolved.pathname, GIVING_OPEN)) ||
    (resolved.transport !== "none" &&
      (resolved.pathname === "/api" || resolved.pathname.startsWith("/api/")))
  ) {
    return await reservedPathNotFound(cleaned, host, resolved);
  }

  if (
    resolved.pathname === DONOR_NOT_FOUND_ROUTE ||
    resolved.pathname === SITE_NOT_FOUND_ROUTE ||
    isUnroutedReservedPath(resolved.pathname) ||
    (isCodeOwnedPath(resolved.pathname) &&
      isCatchAllOnlyPath(resolved.pathname))
  ) {
    return await reservedPathNotFound(cleaned, host, resolved);
  }

  if (resolved.pathname.startsWith(PUBLIC_MEDIA_PREFIX)) {
    return await anonymousPassThrough(cleaned, resolved.pathname, "donor");
  }

  if (!host) {
    return organizationNameRefusal();
  }

  if (isPublicReleaseAdmissionOn()) {
    return await admitOnOrganizationName(cleaned, host, resolved, onPaths);
  }

  if (isCatchAllOnlyPath(resolved.pathname)) {
    return frontNotFound();
  }

  const name = await lookUpVerifiedName(host, "website");

  if (name.kind === "unavailable") {
    return verifiedNameUnavailable();
  }

  if (name.kind !== "admitted") {
    return frontNotFound();
  }

  const passThroughOptions: NonNullable<
    Parameters<typeof anonymousPassThrough>[3]
  > = {};

  if (onPaths) {
    passThroughOptions.nameTenantId = name.tenantId;

    if (carriesNameGeneration(resolved.pathname)) {
      passThroughOptions.nameGeneration = name.generation;
    }
  }

  return await anonymousPassThrough(
    cleaned,
    resolved.pathname,
    "donor",
    passThroughOptions,
  );
}

function applicationNotFound(
  request: NextRequest,
  resolved: ResolvedDonorPath,
  onPaths: boolean,
) {
  if (
    resolved.transport !== "none" ||
    (request.method !== "GET" && request.method !== "HEAD")
  ) {
    return frontNotFound();
  }

  const headers = new Headers(
    withoutFrontHeaders(request, { stripForwardedHost: onPaths }).headers,
  );

  headers.delete(ROLE_CLASS_HEADER);

  for (const name of PAGE_SCOPE_HEADERS) {
    headers.delete(name);
  }

  return NextResponse.rewrite(new URL(DONOR_NOT_FOUND_ROUTE, request.url), {
    headers: { "cache-control": "no-store" },
    request: { headers },
  });
}

const SAFE_NEXT_PATH =
  /^\/(?:(?:admin|missionary)\/)?_next\/(?:(?:(?:\.?(?:[^/.%\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))|\.\.(?:[^/%\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd])))(?:[^/%\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))*)(?:\/|$))*$/;

function refuseNextTraversal(request: NextRequest): NextResponse | null {
  for (const pathname of rawCandidatePathnames(request)) {
    if (
      (pathname.startsWith("/_next/") ||
        pathname.startsWith("/admin/_next/") ||
        pathname.startsWith("/missionary/_next/")) &&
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

function toCurrentAddress(request: NextRequest, movedTo: string | null) {
  const origin = movedTo === null ? null : donorAccountOrigin(movedTo);

  if (
    origin === null ||
    (request.method !== "GET" && request.method !== "HEAD")
  ) {
    return null;
  }

  const target = new URL(origin);
  target.pathname = request.nextUrl.pathname;
  target.search = request.nextUrl.search;

  return NextResponse.redirect(target, {
    status: 308,
    headers: { "cache-control": "no-store" },
  });
}

export async function proxy(request: NextRequest) {
  if (isUnswitchedDonorAddress(requestHost(request))) {
    return verifiedNameUnavailable();
  }

  const serviceWorkerRefusal = refuseServiceWorker(request);

  if (serviceWorkerRefusal) {
    return serviceWorkerRefusal;
  }

  const nextTraversalRefusal = refuseNextTraversal(request);

  if (nextTraversalRefusal) {
    return nextTraversalRefusal;
  }

  if (isOrganizationNameRequest(request, process.env)) {
    return await organizationName(request);
  }

  const account = await lookUpDonorAccountName(requestHost(request));

  if (account.kind === "unavailable") {
    return verifiedNameUnavailable();
  }

  if (
    account.kind === "unknown" ||
    (account.kind === "named" &&
      matchesDashboardPrefix(request.nextUrl.pathname) !== null)
  ) {
    return frontNotFound();
  }

  const moved =
    account.kind === "named"
      ? toCurrentAddress(request, account.movedTo)
      : null;

  if (moved) {
    return moved;
  }

  const onPaths = isServeUnderPathsEnabled();

  if (onPaths) {
    const routed = await routeToDashboard(request, process.env);

    if (routed) {
      return routed;
    }
  }

  if (request.nextUrl.pathname === DOMAIN_PROBE_PATH) {
    return await answerProbe(request);
  }

  const resolved = resolveDonorPath(request.nextUrl.pathname);

  if (resolved === null) {
    return frontNotFound();
  }

  if (resolved.pathname === HOME_ALIAS_PATH && resolved.transport === "none") {
    return homeRedirect(request);
  }

  if (
    resolved.pathname === DONOR_NOT_FOUND_ROUTE ||
    resolved.pathname === SITE_NOT_FOUND_ROUTE ||
    isUnroutedReservedPath(resolved.pathname) ||
    (resolved.pathname !== "/" && isCatchAllOnlyPath(resolved.pathname)) ||
    (resolved.pathname === ACCOUNT_ADDRESS_PATH &&
      (account.kind === "named" || !isDonorAccountZoneSet()))
  ) {
    return applicationNotFound(request, resolved, onPaths);
  }

  return await authProxy(
    withoutFrontHeaders(request, { stripForwardedHost: onPaths }),
    account.kind === "named" ? { accountTenantId: account.tenantId } : {},
  );
}

export const config = {
  matcher: [
    // Every path the app can answer runs the proxy, pages and API routes
    // alike, whatever the path ends in: a dynamic route answers
    // `/donor-dashboard/x.json` and `/api/x/y.json` too, and a request that
    // skipped the proxy would keep the headers the client sent (plan 5.1;
    // council round 1: WP2a F5 and WP2b A3). Exactly these paths answer
    // without it (council round 2, AR7):
    // - `/_next/*`; `/{admin,missionary}/_next/*` with no empty, . or .. part;
    // - `/api/monitoring`: the error tunnel, which admits its requests itself;
    // - `/maplibre/*`: the files of `public/maplibre`; any other path there
    //   is answered by the catch-all `(public)/(solid)/[[...cmsSlug]]`;
    // - the files at the root, and no other root file name: the app icon
    //   (`/icon.svg`) and `public/og-image.png` (`DONOR_ROOT_STATIC_FILES`,
    //   tied to the files by a test).
    // There the headers are the client's: the catch-all refuses every such
    // path before it reads one (`isProxySkippedPath`, the same paths).
    "/((?!_next/(?:(?:(?:\\.?(?:[^/.%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))|\\.\\.(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd])))(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))*)(?:/|$))*$|admin/_next/(?:(?:(?:\\.?(?:[^/.%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))|\\.\\.(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd])))(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))*)(?:/|$))*$|missionary/_next/(?:(?:(?:\\.?(?:[^/.%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))|\\.\\.(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd])))(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))*)(?:/|$))*$|api/monitoring$|maplibre/|(?:icon\\.svg|og-image\\.png)$).*)",
    {
      source: "/:path*",
      has: [{ type: "header", key: "service-worker" }],
    },
  ],
};
