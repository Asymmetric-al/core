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
  withoutFrontHeaders,
} from "@asym/auth/front";
import { answerAdmittedRedirect } from "@asym/auth/legacy-redirects";
import { createAuthMiddleware } from "@asym/auth/middleware";
import {
  admitOperationsSignIn,
  admitOperatorArea,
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
import type { NextFetchEvent, NextRequest } from "next/server";

import { legacyRedirects } from "./lib/legacy-redirects";
import { isString } from "./lib/value-guards";
import { readWebStudioTenantCookie } from "./src/cms/web-studio-tenant-cookie";

const authProxy = createAuthMiddleware({
  // Each lies outside the tenant segment (OUTSIDE_TENANT_SEGMENT_ROOTS, the
  // one list; the proxy refuses to build otherwise). Mission Control has no
  // giving, worker or checkout pages, and the matcher never runs on a root
  // file such as /robots.txt, so those entries went (council round 1, A13).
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
  ],
  protectedRoutePrefixes: ["/"],
  loginPath: "/login",
  redirectAuthenticatedTo: "/",
  unauthorizedRedirectTo: "/no-access",
  // Mission Control and Web Studio act on staff rows (plan 5.1).
  roleClass: "staff",
  allowedRoles: ["staff", "admin"],
  resolveUserRole: resolveUserRoleFromDatabase,
  // Signed-in pages live under `/<tenant>[~<sub-role>]` (plan 5.2). Sign
  // Studio (`/sign`) is one of them: it renders in the signed-in layout, so
  // it is no longer listed as public. Web Studio, the chooser, sign-in and
  // the API routes stay outside the tenant segment.
  tenantAddress: true,
  // Web Studio's organization travels in its own signed cookie, scoped to
  // `/web-studio`; Payload's REST routes under `/web-studio/api` only have
  // their session refreshed (plan 5.2, "One stated exception: Web Studio").
  webStudio: { readCookie: readWebStudioTenantCookie },
});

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

export async function proxy(
  request: NextRequest,
  _event?: NextFetchEvent,
  parseAddress?: typeof parseTenantAddress,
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

  if (
    isOrganizationNameRequest(request, process.env) &&
    !(isServeUnderPathsEnabled() && carriesFrontStamp(request)) &&
    !(
      isServeUnderPathsEnabled() &&
      (STAFF_EXEMPT_PATHS as readonly string[]).includes(
        request.nextUrl.pathname,
      )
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
    return await authProxy(
      withoutFrontHeaders(request),
      undefined,
      parseAddress,
    );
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
    (await authProxy(
      asStampedRequest(request, admission.origin, admission.visitor),
    ));

  return rebaseLocation(response, request.nextUrl.origin, admission.origin);
}

export const config = {
  matcher: [
    "/",
    // Every path the app can answer runs the proxy, pages and API routes
    // alike, whatever the path ends in: a dynamic route answers
    // `/contributions/x.json` and `/api/x/y.json` too, and a request that
    // skipped the proxy would keep the scope headers the client sent (plan
    // 5.1, 5.2; council round 1: WP2a F5 and WP2b A3). Exactly these paths
    // answer without it (council round 2, AR7):
    // - `/_next/*`: Next.js's own assets; `/api/monitoring`: the error tunnel;
    // - `/maplibre/*`: the files of `public/maplibre`, the app's one public
    //   folder, and the global not-found page for any other path there;
    // - one file name at the root with a static extension: the app icon
    //   (`/icon.svg`), and the global not-found page for any other
    //   (`/favicon.ico`, `/robots.txt`, `/x.json`): no page route has a
    //   dynamic segment at the root.
    // None of them renders a layout or reads a header the proxy sets.
    "/((?!_next/(?:(?:(?:\\.?(?:[^/.%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))|\\.\\.(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd])))(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))*)(?:/|$))*$|maplibre/|api/monitoring$|[^/]+\\.(?:ico|svg|png|jpg|jpeg|gif|webp|webmanifest|json|txt|xml)$).*)",
    {
      source: "/:path*",
      has: [{ type: "header", key: "service-worker" }],
    },
  ],
};
