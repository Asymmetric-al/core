import {
  answerDomainProbe,
  DOMAIN_PROBE_HEADER,
  DOMAIN_PROBE_PATH,
} from "@asym/auth/domain-probe";
import {
  frontNotFound,
  routeToDashboard,
  withoutFrontHeaders,
} from "@asym/auth/front";
import { lookUpHomeName } from "@asym/auth/home-name";
import { createAuthMiddleware } from "@asym/auth/middleware";
import { resolveUserRoleFromDatabase } from "@asym/auth/resolve-user-role";
import {
  lookUpVerifiedNameSurfaces,
  refuseInactiveCustomHost,
  verifiedNameUnavailable,
} from "@asym/auth/verified-name";
import { isServeUnderPathsEnabled } from "@asym/database/document-reload";

import { homeRedirect } from "./lib/home-redirect";
import {
  carriesNameGeneration,
  classifyDonorPath,
  isDonorExemptPath,
  isGuestGivingOpen,
  isHomeRedirectPath,
  isUnroutedReservedPath,
  resolveDonorPath,
} from "./lib/route-policy";

import type { AuthMiddlewareOptions } from "@asym/auth/middleware";
import type { NextRequest } from "next/server";

const GIVING_OPEN = isGuestGivingOpen();

const authOptions: AuthMiddlewareOptions = {
  publicRoutes: [
    "/",
    "/about",
    "/auth/callback",
    "/auth/link",
    "/faq",
    "/financials",
    "/register",
    "/forgot-password",
    "/ways-to-give",
    "/workers",
    "/sign",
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
  unauthorizedRedirectTo: "/",
  // The donor portal acts on the donor row (plan 5.1). Until WP3 resolves the
  // portal host, the tenant is the one of the person's one live donor
  // membership; a person with donor memberships in two tenants is refused.
  roleClass: "donor",
  allowedRoles: ["donor"],
  resolveUserRole: resolveUserRoleFromDatabase,
};

const authProxy = createAuthMiddleware(authOptions);

const namedAuthProxy = createAuthMiddleware({
  ...authOptions,
  unauthorizedRedirectTo: "/no-access",
});

export async function proxy(request: NextRequest) {
  if (!isServeUnderPathsEnabled()) {
    if (request.nextUrl.pathname === DOMAIN_PROBE_PATH) {
      return answerDomainProbe({
        method: request.method,
        host: request.headers.get("host"),
        target: "front",
        header: request.headers.get(DOMAIN_PROBE_HEADER),
        keys: {
          key: process.env.FRONT_STAMP_KEY_ADMIN ?? process.env.FRONT_STAMP_KEY,
          previousKey: process.env.FRONT_STAMP_KEY_PREVIOUS,
        },
      });
    }
    const inactive = await refuseInactiveCustomHost(request, process.env);
    if (inactive) return inactive;
    if (isUnroutedReservedPath(request.nextUrl.pathname)) {
      return frontNotFound();
    }
    return authProxy(withoutFrontHeaders(request));
  }
  const routed = await routeToDashboard(request, process.env);
  if (routed) return routed;
  if (request.nextUrl.pathname === DOMAIN_PROBE_PATH) {
    return answerDomainProbe({
      method: request.method,
      host: request.headers.get("host"),
      target: "front",
      header: request.headers.get(DOMAIN_PROBE_HEADER),
      keys: {
        key: process.env.FRONT_STAMP_KEY_ADMIN,
        previousKey: process.env.FRONT_STAMP_KEY_PREVIOUS,
      },
    });
  }

  const cleaned = withoutFrontHeaders(request, { stripForwardedHost: true });
  const resolved = resolveDonorPath(request.nextUrl.pathname);
  if (resolved === null) return frontNotFound();
  if (isUnroutedReservedPath(resolved.pathname)) return frontNotFound();
  if (resolved.transport === "none" && isDonorExemptPath(resolved.pathname)) {
    return namedAuthProxy(cleaned);
  }

  const host = request.headers.get("host")?.trim();
  if (!host) return frontNotFound();

  const lookup = await lookUpVerifiedNameSurfaces(host, [
    "donor_account",
    "website",
  ]);
  if (lookup.kind === "unavailable") return verifiedNameUnavailable();

  const { donor_account: asked, website: site } = lookup.decisions;
  if (
    site.kind === "admitted" &&
    asked.kind === "refused" &&
    asked.reason === "not_home" &&
    resolved.transport === "none" &&
    (request.method === "GET" || request.method === "HEAD") &&
    isHomeRedirectPath(resolved.pathname)
  ) {
    const home = await lookUpHomeName(host);
    if (home.kind === "unavailable") return verifiedNameUnavailable();
    if (home.kind === "none") return frontNotFound();
    return homeRedirect(home.host, request.nextUrl, resolved.pathname);
  }

  const pathClass = classifyDonorPath(resolved.pathname, GIVING_OPEN);
  const { donor_account: account, website } = lookup.decisions;
  const admitted =
    pathClass === "account"
      ? account
      : pathClass === "website"
        ? website
        : account.kind === "admitted"
          ? account
          : website;

  if (admitted.kind !== "admitted") return frontNotFound();
  return namedAuthProxy(cleaned, {
    nameTenantId: admitted.tenantId,
    ...(carriesNameGeneration(resolved.pathname)
      ? { nameGeneration: admitted.generation }
      : {}),
  });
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
    //   is answered by the public CMS pages' catch-all,
    //   `(public)/(solid)/[...cmsSlug]`;
    // - one file name at the root with a static extension: the app icon
    //   (`/icon.svg`), `public/og-image.png`, and the same catch-all for any
    //   other (`/favicon.ico`, `/robots.txt`, `/x.json`).
    // There the headers are the client's, and nothing reads them: the
    // catch-all reads only the host (`lib/cms/client.ts`), and nothing under
    // `(public)` reads a header the proxy sets.
    "/((?!_next/|admin/_next/(?:(?:[^/.][^/]*|\\.[^/.][^/]*|\\.\\.[^/]+)(?:/|$))*$|missionary/_next/(?:(?:[^/.][^/]*|\\.[^/.][^/]*|\\.\\.[^/]+)(?:/|$))*$|maplibre/|[^/]+\\.(?:ico|svg|png|jpg|jpeg|gif|webp|webmanifest|json|txt|xml)$).*)",
  ],
};
