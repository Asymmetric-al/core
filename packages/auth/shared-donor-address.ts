import { isServeUnderPathsEnabled } from "@asym/database/app-base-path";
import type { NextRequest } from "next/server";

import {
  coreHostText,
  donorAccountZone,
  isCoreDevelopmentHost,
} from "./core-names";
import { safeNextParam } from "./demo-login";
import { donorRedirectSearch } from "./donor-redirect";
import type { SupabaseUserRoleReader } from "./middleware";
import { requestHost } from "./organization-name";
import { readDonorAccountTenants } from "./resolve-user-role";

function isPortalPage(path: string): boolean {
  return (
    path === "/" ||
    path === "/no-access" ||
    path === "/auth/monthly-gifts" ||
    path === "/donor-dashboard" ||
    path.startsWith("/donor-dashboard/")
  );
}

function isPrefetch(headers: Headers): boolean {
  return (
    headers.has("next-router-prefetch") ||
    headers.has("next-router-segment-prefetch") ||
    ["purpose", "sec-purpose"].some((key) =>
      /\bprefetch\b/i.test(headers.get(key) ?? ""),
    )
  );
}

export function isSharedDonorHost(request: NextRequest): boolean {
  const zone = donorAccountZone();

  if (!zone) {
    return false;
  }

  const host = coreHostText(requestHost(request));

  return (
    host === zone.host ||
    (zone.host.endsWith(".localhost") && isCoreDevelopmentHost(host))
  );
}

export function isSharedDonorPage(request: NextRequest): boolean {
  if (
    (request.method !== "GET" && request.method !== "HEAD") ||
    !isSharedDonorHost(request)
  ) {
    return false;
  }

  const { pathname, searchParams } = request.nextUrl;

  if (
    pathname.endsWith(".rsc") ||
    pathname.includes(".segments/") ||
    isPrefetch(request.headers)
  ) {
    return false;
  }

  if (pathname === "/login" || pathname === "/register") {
    const next = safeNextParam(searchParams.get("next"));

    return (
      !next || isPortalPage(new URL(next, request.nextUrl.origin).pathname)
    );
  }

  return isPortalPage(pathname);
}

export async function sharedDonorDestination(
  request: NextRequest,
  userId: string,
  supabase: SupabaseUserRoleReader,
  readOrigin: (tenantId: string) => Promise<string | null>,
): Promise<
  | { kind: "unavailable" | "neutral" }
  | { kind: "account"; target: URL; endSession: boolean }
> {
  const accounts = await readDonorAccountTenants(userId, supabase);

  if (!accounts) {
    return { kind: "unavailable" };
  }

  const [tenantId] = accounts.tenants;
  const sharedSession = isServeUnderPathsEnabled() && accounts.hasOtherRole;
  const { pathname, searchParams } = request.nextUrl;

  if (
    accounts.tenants.size !== 1 ||
    !tenantId ||
    (sharedSession && pathname === "/no-access")
  ) {
    return { kind: "neutral" };
  }

  const origin = await readOrigin(tenantId);

  if (!origin) {
    return { kind: "unavailable" };
  }

  const target = new URL(origin);

  if (pathname !== "/no-access") {
    target.pathname = pathname;
    target.search = donorRedirectSearch(request);
    const next = safeNextParam(searchParams.get("next"));

    if (next && new URL(next, origin).pathname === "/no-access") {
      target.searchParams.delete("next");
    }
  }

  return {
    kind: "account",
    target,
    endSession:
      !sharedSession && request.method === "GET" && !request.headers.has("rsc"),
  };
}
