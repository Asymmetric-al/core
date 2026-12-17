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
import type { NextFetchEvent, NextRequest } from "next/server";

import { MISSIONARY_ALLOWED_ROLES } from "./app/access";
import { legacyRedirects } from "./lib/legacy-redirects";
import { MISSIONARY_PUBLIC_ROUTES } from "./lib/route-policy";

const authProxy = createAuthMiddleware({
  // `/` is deliberately absent: it is the dashboard. `publicRoutes` is checked
  // before authentication and returns early, so listing it here would cancel
  // `protectedRoutePrefixes` below and let anonymous visitors render the
  // dashboard shell while the layout's redirect catches up on the client.
  publicRoutes: [...MISSIONARY_PUBLIC_ROUTES],
  protectedRoutePrefixes: ["/"],
  loginPath: "/login",
  redirectAuthenticatedTo: "/",
  // Not "/": with the dashboard protected, bouncing a wrong-role visitor there
  // re-enters the same failing role check and loops. `/no-access` is public and
  // terminal, matching `apps/admin/proxy.ts`.
  unauthorizedRedirectTo: "/no-access",
  // The missionary workspace acts on the missionary row (plan 5.1).
  roleClass: "missionary",
  allowedRoles: MISSIONARY_ALLOWED_ROLES,
  resolveUserRole: resolveUserRoleFromDatabase,
  // Signed-in pages live under `/<tenant>` (plan 5.2): the proxy decides the
  // person's missionary row in the address's tenant before the page shell.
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

  if (
    isOrganizationNameRequest(request, process.env) &&
    !(isServeUnderPathsEnabled() && carriesFrontStamp(request)) &&
    !(
      isServeUnderPathsEnabled() &&
      (MISSIONARY_EXEMPT_PATHS as readonly string[]).includes(
        request.nextUrl.pathname,
      )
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
    ));

  return rebaseLocation(response, request.nextUrl.origin, admission.origin);
}

export const config = {
  matcher: [
    "/",
    // Every path the app can answer runs the proxy, pages and API routes
    // alike, whatever the path ends in: a dynamic route answers
    // `/donors/x.json` and `/api/x/y.json` too, and a request that skipped
    // the proxy would keep the scope headers the client sent (plan 5.1, 5.2;
    // council round 1: WP2a F5 and WP2b A3). Exactly these paths answer
    // without it (council round 2, AR7):
    // - `/_next/*`: Next.js's own assets; `/api/monitoring`: the error tunnel;
    // - one file name at the root with a static extension: the app icon
    //   (`/icon.svg`), the manifest (`/manifest.webmanifest`), and the
    //   global not-found page for any other (`/favicon.ico`, `/x.json`): no
    //   page route has a dynamic segment at the root.
    // The workspace has no public folder. None of them renders a layout or
    // reads a header the proxy sets.
    "/((?!_next/(?:(?:(?:\\.?(?:[^/.%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))|\\.\\.(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd])))(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))*)(?:/|$))*$|api/monitoring$|[^/]+\\.(?:ico|svg|png|jpg|jpeg|gif|webp|webmanifest|json|txt|xml)$).*)",
    {
      source: "/:path*",
      has: [{ type: "header", key: "service-worker" }],
    },
  ],
};
