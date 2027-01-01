import {
  createE2EAuthCookieValue,
  getE2EAuthCookieNameForRequest,
  hasE2EAuthSecret,
  isCanonicalE2EAuthTenantId,
  isE2EAuthBypassEnabled,
  isSupabaseDatasourceAllowedForE2EBypass,
} from "@asym/auth";
import { ownCookieRoute } from "@asym/auth/account-cookies";
import { markSharedOriginSessionChange } from "@asym/auth/clipboard-reset";
import { DEMO_PROFILE_ID } from "@asym/auth/constants";
import { organizationNameRefusal } from "@asym/auth/organization-name";
import { readAccountTenantState } from "@asym/auth/request-headers";
import { APP_ROLES } from "@asym/auth/roles";
import type { AppRole } from "@asym/auth/roles";
import {
  sessionCookieClient,
  sessionCookiePolicyForRequest,
} from "@asym/database/session-cookie";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { serverEnv } from "@asym/env";
import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import { z } from "zod";

import { refuseUnlessCoreName } from "./core-name-only";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";

import type { Database, UserRole } from "@asym/database/types";

type DemoAvailability = Record<AppRole, boolean>;

const defaultAvailability: DemoAvailability = {
  admin: false,
  missionary: false,
  donor: false,
  delivery: false,
  ticketing: false,
  machinery: false,
};

type PendingCookie = {
  name: string;
  value: string;
  options?: {
    domain?: string;
    expires?: Date;
    httpOnly?: boolean;
    maxAge?: number;
    path?: string;
    sameSite?: "lax" | "strict" | "none" | boolean;
    secure?: boolean;
  };
};

function normalizeCookieOptions(
  options: NonNullable<PendingCookie["options"]>,
) {
  const { sameSite, ...rest } = options;

  if (sameSite === true || sameSite === false || sameSite === undefined) {
    return rest;
  }

  return { ...rest, sameSite };
}

function parseCookieHeader(cookieHeader: string | null) {
  if (!cookieHeader) {
    return [];
  }

  return cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((pair) => {
      const idx = pair.indexOf("=");

      if (idx === -1) {
        return { name: pair, value: "" };
      }

      return {
        name: pair.slice(0, idx),
        value: decodeURIComponent(pair.slice(idx + 1)),
      };
    });
}

function getDemoConfig() {
  const password = serverEnv.DEMO_PASSWORD;

  const emails: Record<AppRole, string | undefined> = {
    admin: serverEnv.DEMO_ADMIN_EMAIL,
    missionary: serverEnv.DEMO_MISSIONARY_EMAIL,
    donor: serverEnv.DEMO_DONOR_EMAIL,
    delivery: serverEnv.DEMO_DELIVERY_EMAIL,
    ticketing: serverEnv.DEMO_TICKETING_EMAIL,
    machinery: serverEnv.DEMO_MACHINERY_EMAIL,
  };

  const availability: DemoAvailability = {
    admin: Boolean(password && emails.admin),
    missionary: Boolean(password && emails.missionary),
    donor: Boolean(password && emails.donor),
    delivery: Boolean(password && emails.delivery),
    ticketing: Boolean(password && emails.ticketing),
    machinery: Boolean(password && emails.machinery),
  };

  return { password, emails, availability };
}

/**
 * Map AppRole to UserRole for the E2E cookie (UserRole is a subset). Roles
 * without a portal user mapping return null so the bypass fails closed —
 * defaulting them to "admin" would silently widen privilege.
 */
function appRoleToUserRole(role: AppRole): UserRole | null {
  if (role === "admin" || role === "missionary" || role === "donor") {
    return role;
  }

  return null;
}

type E2EBypassReadiness =
  | { ready: true; tenantId: string }
  | { ready: false; reason: string };

/**
 * Whether the E2E bypass can actually mint a cookie that the verifiers will
 * honor here. Mirrors the two controls those verifiers enforce (signing secret
 * present + datasource allowlisted) so the demo endpoint fails fast and reports
 * availability honestly, instead of minting a cookie the middleware will reject.
 */
function getE2EBypassReadiness(): E2EBypassReadiness {
  if (!hasE2EAuthSecret()) {
    return {
      ready: false,
      reason:
        "No E2E signing key for this datasource. Loopback and the example.supabase.co placeholder work with no setup; a real Supabase project requires an explicit E2E_AUTH_SECRET.",
    };
  }

  if (!isSupabaseDatasourceAllowedForE2EBypass(getSupabasePublicConfig().url)) {
    return {
      ready: false,
      reason:
        "Supabase datasource is not allowlisted (E2E_AUTH_ALLOWED_SUPABASE_REFS).",
    };
  }

  const tenantId = process.env.E2E_AUTH_TENANT_ID;

  if (!isCanonicalE2EAuthTenantId(tenantId)) {
    return {
      ready: false,
      reason:
        "E2E_AUTH_TENANT_ID must name the organization the bypass signs in to, as a lowercase canonical UUID.",
    };
  }

  return { ready: true, tenantId };
}

function createAuthClient(request: Request) {
  const pendingCookies: PendingCookie[] = [];
  const pendingHeaders = new Headers();
  const { url, key } = getSupabasePublicConfig();

  if (!url || !key) {
    return { supabase: null, pendingCookies, pendingHeaders };
  }

  const policy = sessionCookiePolicyForRequest(request);

  if (!policy) {
    return { supabase: null, pendingCookies, pendingHeaders };
  }

  const requestCookies = parseCookieHeader(request.headers.get("cookie"));

  const session = sessionCookieClient(policy, {
    getAll: () => requestCookies,
    setAll(cookiesToSet, cacheHeaders) {
      Object.entries(cacheHeaders).forEach(([name, value]) => {
        pendingHeaders.set(name, value);
      });
      cookiesToSet.forEach((cookie) => {
        pendingCookies.push({
          name: cookie.name,
          value: cookie.value,
          options: cookie.options,
        });
      });
    },
  });

  const supabase = createServerClient<Database>(url, key, session.options);

  return { supabase, pendingCookies, pendingHeaders };
}

function isDemoEndpointEnabled() {
  // Use `process.env.NODE_ENV` here (not `runtimeEnvFlags.NODE_ENV` from `@asym/env`).
  // `runtimeEnvFlags` snapshots NODE_ENV when the env module first loads; under Vitest
  // that is typically `"test"`, which would incorrectly keep demo routes enabled when
  // tests simulate `NODE_ENV=production`.
  // Read `ALLOW_DEMO_ACCOUNTS` from `process.env`, not `serverEnv`: `@asym/env` parses
  // once at module load; Vitest mutates `process.env` per test after imports.
  if (
    process.env.NODE_ENV === "production" &&
    process.env.ALLOW_DEMO_ACCOUNTS !== "true"
  ) {
    return false;
  }

  return true;
}

interface DemoAvailabilityResponse {
  enabled: boolean;
  roles: DemoAvailability;
  reason?: string;
  availableRoles: DemoAvailability;
}

interface E2EDemoAvailabilityResponse {
  availableRoles: {
    admin: boolean;
    missionary: boolean;
    donor: boolean;
  };
  reason?: string;
}

const demoRoleBodySchema = z.object({
  role: z.enum(APP_ROLES),
});

function buildAvailabilityResponse(
  availability: DemoAvailability,
  reason?: string,
): DemoAvailabilityResponse {
  const response: DemoAvailabilityResponse = {
    enabled: Object.values(availability).some(Boolean),
    roles: availability,
    // Same value as `roles` under its older name. Readers still use it (the
    // demo-account hook and LoginScreen as a fallback, .oss-scanner/smoke.mjs
    // and e2e demo helpers), so keep both until they read only `roles`.
    availableRoles: availability,
  };

  if (reason) {
    response.reason = reason;
  }

  return response;
}

function toSafeDemoError(rawMessage: string | undefined) {
  const message = rawMessage?.toLowerCase() ?? "";

  if (message.includes("invalid login credentials")) {
    return "Invalid login credentials";
  }

  return "Demo login is not configured.";
}

function refuseDemoLogin(request: Request): NextResponse | null {
  return readAccountTenantState(request.headers).kind === "absent"
    ? refuseUnlessCoreName(request)
    : organizationNameRefusal();
}

export async function GET(request: Request) {
  const refusal = refuseDemoLogin(request);

  if (refusal) {
    return refusal;
  }

  if (isE2EAuthBypassEnabled()) {
    const readiness = getE2EBypassReadiness();
    const available = readiness.ready;

    const payload: E2EDemoAvailabilityResponse = {
      availableRoles: {
        admin: available,
        missionary: available,
        donor: available,
      },
    };

    if (!readiness.ready) {
      payload.reason = `E2E bypass misconfigured: ${readiness.reason}`;
    }

    return NextResponse.json(payload);
  }

  if (!isDemoEndpointEnabled()) {
    return NextResponse.json(
      buildAvailabilityResponse(
        defaultAvailability,
        "Demo accounts are disabled in production.",
      ),
    );
  }

  const { availability } = getDemoConfig();

  return NextResponse.json(buildAvailabilityResponse(availability));
}

async function signInDemoAccount(request: Request) {
  const refusal = refuseDemoLogin(request);

  if (refusal) {
    return refusal;
  }

  if (!isDemoEndpointEnabled()) {
    return NextResponse.json(
      {
        ok: false,
        error: "Demo login unavailable",
        code: "DEMO_DISABLED",
      },
      { status: 403 },
    );
  }

  try {
    const parsedRole = demoRoleBodySchema.safeParse(
      await ensureJsonBody(request),
    );

    if (!parsedRole.success) {
      return NextResponse.json(
        {
          ok: false,
          error: "Demo login unavailable",
          code: "DEMO_INVALID_ROLE",
        },
        { status: 400 },
      );
    }

    const { role } = parsedRole.data;

    if (isE2EAuthBypassEnabled()) {
      // Fail fast (and consistently with the verifiers) rather than minting a
      // cookie the middleware would reject: require the signing secret and an
      // allowlisted datasource before granting a bypass session.
      const readiness = getE2EBypassReadiness();

      if (!readiness.ready) {
        return NextResponse.json(
          {
            ok: false,
            error: "Demo login unavailable",
            code: "DEMO_E2E_BYPASS_MISCONFIGURED",
            detail: readiness.reason,
          },
          { status: 503 },
        );
      }

      const e2eRole = appRoleToUserRole(role);

      if (!e2eRole) {
        return NextResponse.json(
          {
            ok: false,
            error: "Demo login unavailable",
            code: "DEMO_ROLE_UNSUPPORTED_FOR_BYPASS",
            detail: `Role "${role}" has no portal user mapping for the E2E bypass.`,
          },
          { status: 400 },
        );
      }

      const cookieName = getE2EAuthCookieNameForRequest(request);
      const response = NextResponse.json({ ok: true, role, bypass: true });
      const secure = new URL(request.url).protocol === "https:";

      if (cookieName) {
        response.cookies.set(
          cookieName,
          await createE2EAuthCookieValue({
            userId: `e2e-${role}-user`,
            role: e2eRole,
            tenantId: readiness.tenantId,
            profileId: DEMO_PROFILE_ID,
          }),
          {
            httpOnly: true,
            maxAge: 60 * 60,
            path: "/",
            sameSite: "lax",
            secure,
          },
        );
      }

      return markSharedOriginSessionChange(response);
    }

    const { emails, password, availability } = getDemoConfig();
    const email = emails[role];

    if (!availability[role] || !email || !password) {
      return NextResponse.json(
        {
          ok: false,
          error: "Demo login is not configured.",
          code: "DEMO_ROLE_UNAVAILABLE",
        },
        { status: 400 },
      );
    }

    const { supabase, pendingCookies, pendingHeaders } =
      createAuthClient(request);

    if (!supabase) {
      return NextResponse.json(
        {
          ok: false,
          error: "Demo login is not configured.",
          code: "DEMO_SUPABASE_MISSING",
        },
        { status: 503 },
      );
    }

    const { error: signInError } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (signInError) {
      return NextResponse.json(
        {
          ok: false,
          error: toSafeDemoError(signInError.message),
          code: "DEMO_SIGNIN_FAILED",
        },
        { status: 401 },
      );
    }

    if (process.env.NODE_ENV !== "production") {
      console.info(`[demo-auth] demo login success role=${role}`);
    }

    const response = NextResponse.json(
      { ok: true },
      { headers: pendingHeaders },
    );

    pendingCookies.forEach((cookie) => {
      response.cookies.set(
        cookie.name,
        cookie.value,
        cookie.options ? normalizeCookieOptions(cookie.options) : undefined,
      );
    });

    return markSharedOriginSessionChange(response);
  } catch (error) {
    // The shared reader refuses a body that is not JSON (fix check G1).
    if (error instanceof ApiHttpError && error.status === 415) {
      return NextResponse.json(
        { ok: false, error: error.message, code: "DEMO_UNSUPPORTED_BODY" },
        { status: 415 },
      );
    }

    return NextResponse.json(
      { ok: false, error: "Internal server error", code: "DEMO_SERVER_ERROR" },
      { status: 500 },
    );
  }
}

export const POST = ownCookieRoute(signInDemoAccount);
