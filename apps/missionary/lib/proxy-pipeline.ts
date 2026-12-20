import {
  admitExemptRequest,
  admitFromFront,
  carriesFrontStamp,
  asStampedRequest,
  frontRefusal,
  MISSIONARY_EXEMPT_PATHS,
  rebaseLocation,
  withoutFrontHeaders,
} from "@asym/auth/front";
import { answerAdmittedRedirect } from "@asym/auth/legacy-redirects";
import { createAuthMiddleware } from "@asym/auth/middleware";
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

import { MISSIONARY_ALLOWED_ROLES } from "../app/access";
import { legacyRedirects } from "./legacy-redirects";
import { MISSIONARY_PUBLIC_ROUTES } from "./route-policy";

const authProxy = createAuthMiddleware({
  publicRoutes: [...MISSIONARY_PUBLIC_ROUTES],
  protectedRoutePrefixes: ["/"],
  loginPath: "/login",
  redirectAuthenticatedTo: "/",
  unauthorizedRedirectTo: "/no-access",
  roleClass: "missionary",
  allowedRoles: MISSIONARY_ALLOWED_ROLES,
  resolveUserRole: resolveUserRoleFromDatabase,
  tenantAddress: true,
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
  /^\/(?:missionary\/)?_next\/(?:(?:(?:\.?(?:[^/.%\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))|\.\.(?:[^/%\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd])))(?:[^/%\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))*)(?:\/|$))*$/;

const REQUEST_META_SYMBOL = Symbol.for("NextInternalRequestMeta");

function extractRawPathname(url: string | undefined): string | null {
  if (!url) {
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

  const exemptPaths: readonly string[] = MISSIONARY_EXEMPT_PATHS;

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

  if (!isServeUnderPathsEnabled()) {
    return await authProxy(
      withoutFrontHeaders(request),
      undefined,
      parseAddress,
    );
  }

  const admission = await admitFromFront(request, {
    prefix: APP_BASE_PATHS.missionary,
    key: process.env.FRONT_STAMP_KEY,
    previousKey: process.env.FRONT_STAMP_KEY_PREVIOUS,
    exempt: MISSIONARY_EXEMPT_PATHS,
  });

  if (admission.kind === "refused") {
    return frontRefusal();
  }

  if (admission.kind === "exempt") {
    return await admitExemptRequest(request, admission.pathname, "missionary");
  }

  if (!isCoreFrontOrigin(admission.origin, process.env)) {
    return organizationNameRefusal();
  }

  const response =
    answerAdmittedRedirect(
      request,
      legacyRedirects,
      ({ params }) => params.prefix === undefined,
    ) ??
    (await authProxy(
      asStampedRequest(request, admission.origin, admission.visitor),
      undefined,
      parseAddress,
    ));

  return rebaseLocation(response, request.nextUrl.origin, admission.origin);
}
