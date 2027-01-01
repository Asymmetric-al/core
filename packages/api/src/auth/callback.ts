import { ownCookieRoute } from "@asym/auth/account-cookies";
import { markSharedOriginSessionChange } from "@asym/auth/clipboard-reset";
import { safeNextParam } from "@asym/auth/demo-login";
import {
  isOperationsSignIn,
  OPERATOR_AREA_ROOT,
} from "@asym/auth/operator-area";
import {
  isOrganizationNameRequest,
  organizationNameRefusal,
} from "@asym/auth/organization-name";
import { createRpcAssignmentReader } from "@asym/auth/principal";
import {
  accountTenantIdOf,
  isNameTenantRefused,
  nameTenantIdOf,
  parseRoleClass,
  readAccountTenantState,
  readNameTenantState,
  ROLE_CLASS_HEADER,
} from "@asym/auth/request-headers";
import {
  canClaimWithoutAssignment,
  isSuspendedTenantDonor,
} from "@asym/auth/resolve-user-role";
import { ROLE_HOME, routeForRole } from "@asym/auth/roles";
import {
  crossAppHref,
  isServeUnderPathsEnabled,
  withAppBasePath,
} from "@asym/database/document-reload";
import { createClient } from "@asym/database/supabase/server";
import { NextResponse } from "next/server";

import { donorPortalLinkRedirect } from "./donor-portal-admission";

export type MarkSessionChange = (response: NextResponse) => NextResponse;

/**
 * A private 307 to a path on the same host.
 *
 * The Location is relative, so the browser resolves it against the address
 * it requested and stays on that host. Session cookies belong to one host,
 * and `request.url` cannot be trusted to name it: the Next dev server reports
 * a request to 127.0.0.1 as localhost, and an absolute redirect built from it
 * left a just-confirmed person signed out on the other host.
 */
export function callbackRedirect(
  path: string,
  options: { sameApp?: boolean } = {},
) {
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new Error("callbackRedirect takes a same-host path");
  }

  const location = options.sameApp === false ? path : withAppBasePath(path);

  // The server cookie store persists the exchange, but cannot apply the SSR
  // SDK's response headers. Keep every callback outcome private, including
  // redirects that carry newly issued or cleared auth cookies.
  return new NextResponse(null, {
    status: 307,
    headers: {
      Location: location,
      "Cache-Control":
        "private, no-cache, no-store, must-revalidate, max-age=0",
      Expires: "0",
      Pragma: "no-cache",
    },
  });
}

const NO_ACCESS_PATH = "/no-access";
const SUSPENDED_DONOR_PATH = "/auth/monthly-gifts";

const CLASS_PRECEDENCE = ["staff", "missionary", "donor"] as const;

/**
 * The membership class whose home the person lands on: the app's own class
 * (the `x-asym-role-class` header its proxy sets) when they hold a live row of
 * it, else their first class by precedence. `null` when they hold none or the
 * read fails, so the callback falls back to `next`.
 */
async function callbackLanding(
  supabase: Awaited<ReturnType<typeof createClient>>,
  request: Request,
  userId: string,
  enteringPortal: boolean,
): Promise<
  (typeof CLASS_PRECEDENCE)[number] | "claim" | "suspended" | "refused" | null
> {
  const name = readNameTenantState(request.headers);
  const account = readAccountTenantState(request.headers);

  if (isNameTenantRefused(name) || account.kind === "invalid") {
    return null;
  }

  const nameTenantId = nameTenantIdOf(name);
  const accountTenantId = accountTenantIdOf(account);

  try {
    const active =
      await createRpcAssignmentReader(supabase).listActiveAssignments();

    const rows =
      accountTenantId === null
        ? active
        : active.filter(
            (row) => row.role === "donor" && row.tenant_id === accountTenantId,
          );

    const held = new Set<string>(
      rows
        .filter(
          (row) => nameTenantId === null || row.tenant_id === nameTenantId,
        )
        .map((row) => row.role),
    );

    const surface = parseRoleClass(request.headers.get(ROLE_CLASS_HEADER));

    if (
      surface === "donor" &&
      enteringPortal &&
      rows.length === 0 &&
      nameTenantId === null
    ) {
      if (await isSuspendedTenantDonor(supabase, accountTenantId)) {
        return "suspended";
      }

      return (await canClaimWithoutAssignment(supabase, accountTenantId))
        ? "claim"
        : "refused";
    }

    if (surface === "donor" && enteringPortal && held.has(surface)) {
      const donors = rows.filter(
        (row) =>
          row.role === "donor" &&
          (!nameTenantId || row.tenant_id === nameTenantId),
      );

      const [donor] = donors;

      if (
        donors.length !== 1 ||
        !donor ||
        donor.user_id !== userId ||
        !donor.id
      ) {
        return "refused";
      }

      const redirect = await donorPortalLinkRedirect({
        userId,
        tenantId: donor.tenant_id,
        assignmentId: donor.id,
      });

      if (redirect) {
        return redirect === "/auth/claim" ? "claim" : "refused";
      }
    }

    if (surface && held.has(surface)) {
      return surface;
    }

    return CLASS_PRECEDENCE.find((roleClass) => held.has(roleClass)) ?? null;
  } catch {
    return null;
  }
}

async function completeSignIn(
  request: Request,
  markSessionChange: MarkSessionChange,
) {
  if (isOrganizationNameRequest(request)) {
    return organizationNameRefusal();
  }

  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const requestedNext = safeNextParam(searchParams.get("next"));
  const next = requestedNext ?? "/";

  if (code) {
    // Auth and the person's own rows in every tenant: no tenant is chosen yet.
    const supabase = await createClient(null);
    const { error } = await supabase.auth.exchangeCodeForSession(code);

    if (!error) {
      if (isOperationsSignIn(request.headers, process.env)) {
        return markSessionChange(callbackRedirect(OPERATOR_AREA_ROOT));
      }

      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (user) {
        const role = await callbackLanding(
          supabase,
          request,
          user.id,
          next === "/" || /^\/donor-dashboard(?:[/?#]|$)/.test(next),
        );

        if (role === "refused") {
          return markSessionChange(callbackRedirect(NO_ACCESS_PATH));
        }

        if (role === "claim") {
          return markSessionChange(callbackRedirect("/auth/claim"));
        }

        if (role === "suspended") {
          return markSessionChange(callbackRedirect(SUSPENDED_DONOR_PATH));
        }

        const roleRoute = routeForRole(role);
        const surface = parseRoleClass(request.headers.get(ROLE_CLASS_HEADER));

        if (role && role === surface && requestedNext) {
          return markSessionChange(callbackRedirect(requestedNext));
        }

        if (role && roleRoute) {
          if (isServeUnderPathsEnabled()) {
            const app = role === "staff" ? "admin" : role;

            return markSessionChange(
              callbackRedirect(crossAppHref(app, roleRoute), {
                sameApp: false,
              }),
            );
          }

          if (surface && role !== surface) {
            return markSessionChange(callbackRedirect(NO_ACCESS_PATH));
          }

          return markSessionChange(
            callbackRedirect(roleRoute, {
              sameApp: roleRoute !== ROLE_HOME.donor,
            }),
          );
        }

        if (!role && !requestedNext) {
          return markSessionChange(callbackRedirect(NO_ACCESS_PATH));
        }
      }

      return markSessionChange(callbackRedirect(next));
    }
  }

  return callbackRedirect("/login?error=Could%20not%20authenticate");
}

/**
 * PKCE-ready auth callback route handler.
 *
 * Security and routing implications:
 * - Exchanges Supabase auth codes server-side (never in the browser).
 * - Sanitizes `next` to prevent open redirects; every redirect is a relative
 *   path, so it stays on the host the browser used.
 * - Redirects to the home route of a live membership class the person holds,
 *   the app's own class first. When that class is the app's own, a safe
 *   `next` lies within its home and is honoured (AL-2671 N4); otherwise the
 *   class route wins. Since AL-2675 it reads memberships, never
 *   `profiles.role`.
 */
export function signInCallback(
  markSessionChange: MarkSessionChange = markSharedOriginSessionChange,
) {
  return ownCookieRoute((request) =>
    completeSignIn(request, markSessionChange),
  );
}

export const GET = signInCallback();
