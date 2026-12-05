import {
  ADMIN_DOMAIN_PROBE_PATH,
  answerDomainProbe,
  DOMAIN_PROBE_HEADER,
  DOMAIN_PROBE_PATH,
} from "@asym/auth/domain-probe";
import {
  frontNotFound,
  routeToDashboard,
  withoutFrontHeaders,
} from "@asym/auth/front";
import {
  anonymousPassThrough,
  createAuthMiddleware,
} from "@asym/auth/middleware";
import {
  isAnonymousDonorPath,
  isOrganizationNameRequest,
  organizationNameRefusal,
} from "@asym/auth/organization-name";
import { resolveUserRoleFromDatabase } from "@asym/auth/resolve-user-role";
import {
  lookUpVerifiedName,
  verifiedNameUnavailable,
} from "@asym/auth/verified-name";
import { isServeUnderPathsEnabled } from "@asym/database/document-reload";

import { publicRequestHost } from "./lib/public-release-request";
import {
  admitOnOrganizationName,
  isPublicReleaseAdmissionOn,
} from "./lib/release-admission";
import {
  carriesNameGeneration,
  isCatchAllOnlyPath,
  isCodeOwnedPath,
  isGuestGivingOpen,
  isUnroutedReservedPath,
  resolveDonorPath,
} from "./lib/route-policy";

import type { AuthMiddlewareOptions } from "@asym/auth/middleware";
import type { NextRequest } from "next/server";

const GIVING_OPEN = isGuestGivingOpen();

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
  rootRedirect: { signedOut: "/login" },
  // The donor portal acts on the donor row (plan 5.1). Until WP3 resolves the
  // portal host, the tenant is the one of the person's one live donor
  // membership; a person with donor memberships in two tenants is refused.
  roleClass: "donor",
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
    return answerProbe(request);
  }
  if (
    request.nextUrl.pathname === ADMIN_DOMAIN_PROBE_PATH &&
    isServeUnderPathsEnabled()
  ) {
    return (await routeToDashboard(request, process.env)) ?? frontNotFound();
  }
  const resolved = resolveDonorPath(request.nextUrl.pathname);
  if (resolved === null) return organizationNameRefusal();
  const onPaths = isServeUnderPathsEnabled();
  const cleaned = withoutFrontHeaders(request, { stripForwardedHost: onPaths });
  if (
    !isAnonymousDonorPath(resolved.pathname, GIVING_OPEN) ||
    (resolved.transport !== "none" &&
      (resolved.pathname === "/api" || resolved.pathname.startsWith("/api/")))
  ) {
    return organizationNameRefusal();
  }
  if (
    isUnroutedReservedPath(resolved.pathname) ||
    (isCodeOwnedPath(resolved.pathname) &&
      isCatchAllOnlyPath(resolved.pathname))
  ) {
    return frontNotFound();
  }
  const host = publicRequestHost(request.headers);
  if (!host) return organizationNameRefusal();
  if (isPublicReleaseAdmissionOn()) {
    return admitOnOrganizationName(cleaned, host, resolved.pathname, onPaths);
  }
  if (isCatchAllOnlyPath(resolved.pathname)) return frontNotFound();
  const name = await lookUpVerifiedName(host, "website");
  if (name.kind === "unavailable") return verifiedNameUnavailable();
  if (name.kind !== "admitted") return frontNotFound();
  return anonymousPassThrough(
    cleaned,
    resolved.pathname,
    "donor",
    onPaths
      ? {
          nameTenantId: name.tenantId,
          ...(carriesNameGeneration(resolved.pathname)
            ? { nameGeneration: name.generation }
            : {}),
        }
      : {},
  );
}

export async function proxy(request: NextRequest) {
  if (isOrganizationNameRequest(request, process.env)) {
    return organizationName(request);
  }
  const onPaths = isServeUnderPathsEnabled();
  if (onPaths) {
    const routed = await routeToDashboard(request, process.env);
    if (routed) return routed;
  }
  if (request.nextUrl.pathname === DOMAIN_PROBE_PATH) {
    return answerProbe(request);
  }
  const resolved = resolveDonorPath(request.nextUrl.pathname);
  if (resolved === null) {
    if (onPaths || isUnroutedReservedPath(request.nextUrl.pathname)) {
      return frontNotFound();
    }
  } else if (
    isUnroutedReservedPath(resolved.pathname) ||
    (resolved.pathname !== "/" && isCatchAllOnlyPath(resolved.pathname))
  ) {
    return frontNotFound();
  }
  return authProxy(
    withoutFrontHeaders(request, { stripForwardedHost: onPaths }),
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
    // - `/maplibre/*`: the files of `public/maplibre`; any other path there
    //   is answered by the public pages' catch-all,
    //   `(public)/(solid)/[[...cmsSlug]]`;
    // - one file name at the root with a static extension: the app icon
    //   (`/icon.svg`), `public/og-image.png`, and the same catch-all for any
    //   other (`/favicon.ico`, `/robots.txt`, `/x.json`).
    // There the headers are the client's: the catch-all refuses every such
    // path before it reads one (`isProxySkippedPath`, the same paths).
    "/((?!_next/|admin/_next/(?:(?:[^/.][^/]*|\\.[^/.][^/]*|\\.\\.[^/]+)(?:/|$))*$|missionary/_next/(?:(?:[^/.][^/]*|\\.[^/.][^/]*|\\.\\.[^/]+)(?:/|$))*$|maplibre/|[^/]+\\.(?:ico|svg|png|jpg|jpeg|gif|webp|webmanifest|json|txt|xml)$).*)",
  ],
};
