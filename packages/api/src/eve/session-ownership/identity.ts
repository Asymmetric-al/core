import { getBearerToken } from "@asym/auth/bearer";
import { hasTenantAdministratorMembership } from "@asym/auth/permissions";
import { readBearerStaffSession } from "@asym/auth/staff-bearer-session";
import {
  sessionCookieClient,
  sessionCookiePolicyForRequest,
} from "@asym/database/session-cookie";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import type { Database } from "@asym/database/types";
import { createServerClient } from "@supabase/ssr";
import { z } from "zod";

import { createBearerSessionClient } from "../../shared/request-session-client";
import type { RequestSessionClient } from "../../shared/request-session-client";
import { isString } from "../value-guards";

import { verifiedEveSessionIdentityBrand } from "./brand";
import type {
  EveAdminIdentityResolution,
  EveAdminSessionIdentity,
  EveServiceSessionIdentity,
  EveSessionAuthSnapshot,
} from "./types";
import type { AuthContext, AuthenticatedContext } from "@asym/auth/context";

const serviceIdentitySchema = z.object({
  initiatorId: z.string().trim().min(1).max(200),
  initiatorType: z.enum(["admin", "schedule", "system"]),
  serviceId: z.string().trim().min(1).max(200),
  tenantId: z.uuid(),
});

const membershipRolesSchema = z.array(z.enum(["donor", "missionary", "staff"]));

const userRoleSchema = z.enum([
  "donor",
  "missionary",
  "admin",
  "staff",
  "super_admin",
]);

/**
 * Eve admin sessions belong to Mission Control, which acts on staff rows
 * (AL-2675). The Eve runtime has no proxy in front of it to name the surface's
 * role class, so it names it here.
 */
const EVE_ADMIN_AUTH_OPTIONS = {
  roleClass: "staff",
  nameTenant: "ignore",
} as const;

/** Snapshot attribute that keeps the selected staff row's flag (AL-2675). */
const TENANT_ADMIN_ATTRIBUTE = "tenantAdmin";

function createUnauthenticatedContext(): AuthContext {
  return {
    email: null,
    isAuthenticated: false,
    memberships: [],
    profileId: null,
    role: null,
    tenantId: null,
    userId: null,
  };
}

function parseCookieHeader(cookieHeader: string) {
  return cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((pair) => {
      const separatorIndex = pair.indexOf("=");

      if (separatorIndex === -1) {
        return { name: pair, value: "" };
      }

      const value = pair.slice(separatorIndex + 1);

      try {
        return {
          name: pair.slice(0, separatorIndex),
          value: decodeURIComponent(value),
        };
      } catch {
        return { name: pair.slice(0, separatorIndex), value };
      }
    });
}

async function resolveRequestAuthContextWithToken(request: Request): Promise<{
  auth: AuthContext;
  bearerRequest?: Request;
}> {
  const { getAuthContext } = await import("@asym/auth/context");

  async function verifySession(candidate: Request, token: string) {
    const auth = await getAuthContext(candidate, EVE_ADMIN_AUTH_OPTIONS);

    if (!auth.isAuthenticated || !auth.userId || !auth.tenantId) {
      return { auth };
    }

    const state = await readBearerStaffSession(token, null, false);

    if (state.state !== "active" || state.userId !== auth.userId) {
      return { auth: createUnauthenticatedContext() };
    }

    return { auth, bearerRequest: candidate };
  }

  const bearer = getBearerToken(request);

  if (bearer) {
    return await verifySession(request, bearer);
  }

  const cookieHeader = request.headers.get("cookie");
  const { url, key } = getSupabasePublicConfig();

  if (!cookieHeader || !url || !key) {
    return { auth: createUnauthenticatedContext() };
  }

  const policy = sessionCookiePolicyForRequest(request);

  if (!policy) {
    return { auth: createUnauthenticatedContext() };
  }

  const requestCookies = parseCookieHeader(cookieHeader);

  const supabase = createServerClient<Database>(
    url,
    key,
    sessionCookieClient(policy, { getAll: () => requestCookies }).options,
  );

  let accessToken: string | undefined;

  try {
    const { data, error } = await supabase.auth.getSession();
    accessToken = error ? undefined : data.session?.access_token;
  } catch {
    return { auth: createUnauthenticatedContext() };
  }

  if (!accessToken) {
    return { auth: createUnauthenticatedContext() };
  }

  // The cookie session only supplies a candidate token. getAuthContext calls
  // Supabase getUser(token) before deriving any application identity from it.
  const authHeaders = new Headers(request.headers);
  authHeaders.set("authorization", `Bearer ${accessToken}`);

  return await verifySession(
    new Request(request.url, { headers: authHeaders }),
    accessToken,
  );
}

function isCompleteAuthContext(
  auth: AuthContext,
): auth is AuthenticatedContext {
  return Boolean(
    auth.isAuthenticated &&
    auth.userId &&
    auth.tenantId &&
    auth.role &&
    auth.profileId,
  );
}

function extractRequestScope(context: AuthContext) {
  const { assignment } = context;

  if (
    !context.isAuthenticated ||
    !assignment ||
    assignment.tenantId !== context.tenantId
  ) {
    return null;
  }

  return {
    tenantId: assignment.tenantId,
    assignmentId: assignment.assignmentId,
  };
}

export function createAdminEveSessionIdentity(
  auth: AuthContext,
): EveAdminIdentityResolution {
  if (!isCompleteAuthContext(auth)) {
    return { ok: false, reason: "unauthenticated" };
  }

  // AL-2675: an admin session is the tenant administrator's.
  if (!hasTenantAdministratorMembership(auth.memberships, auth.tenantId)) {
    return { ok: false, reason: "forbidden" };
  }

  const scope = extractRequestScope(auth);

  const identity: EveAdminSessionIdentity = {
    [verifiedEveSessionIdentityBrand]: true,
    actorId: auth.userId,
    actorIsTenantAdmin: true,
    actorMembershipRoles: auth.memberships
      .filter((membership) => membership.isActive)
      .map((membership) => membership.role),
    actorProfileId: auth.profileId,
    actorRole: auth.role,
    identityMode: "admin",
    initiatorId: auth.userId,
    initiatorType: "authenticated_admin",
    tenantId: auth.tenantId,
  };

  if (scope?.assignmentId) {
    identity.activeAssignmentId = scope.assignmentId;
  }

  return {
    ok: true,
    identity,
  };
}

export async function resolveAdminEveSessionIdentityWithClient(
  request: Request,
  dependencies: {
    getVerifiedAuthContext?: (request: Request) => Promise<AuthContext>;
  } = {},
): Promise<EveAdminIdentityResolution> {
  if (dependencies.getVerifiedAuthContext) {
    const auth = await dependencies.getVerifiedAuthContext(request);

    return createAdminEveSessionIdentity(auth);
  }

  const { auth, bearerRequest } =
    await resolveRequestAuthContextWithToken(request);

  const resolved = createAdminEveSessionIdentity(auth);

  if (!resolved.ok) {
    return resolved;
  }

  let sessionClient: RequestSessionClient | undefined;

  if (bearerRequest) {
    try {
      const scope = isCompleteAuthContext(auth)
        ? extractRequestScope(auth)
        : null;

      sessionClient =
        createBearerSessionClient(bearerRequest, scope) ?? undefined;
    } catch {
      sessionClient = undefined;
    }
  }

  if (sessionClient) {
    return {
      ...resolved,
      sessionClient,
      sessionRequest: bearerRequest,
    };
  }

  return resolved;
}

export async function resolveAdminEveSessionIdentity(
  request: Request,
  dependencies: {
    getVerifiedAuthContext?: (request: Request) => Promise<AuthContext>;
  } = {},
): Promise<EveAdminIdentityResolution> {
  const resolved = await resolveAdminEveSessionIdentityWithClient(
    request,
    dependencies,
  );

  if (!resolved.ok) {
    return resolved;
  }

  return { ok: true, identity: resolved.identity };
}

export function createServiceEveSessionIdentity(input: {
  initiatorId: string;
  initiatorType: "admin" | "schedule" | "system";
  serviceId: string;
  tenantId: string;
}): EveServiceSessionIdentity {
  const parsed = serviceIdentitySchema.parse(input);

  return {
    [verifiedEveSessionIdentityBrand]: true,
    actorId: parsed.serviceId,
    identityMode: "service",
    initiatorId: parsed.initiatorId,
    initiatorType: parsed.initiatorType,
    tenantId: parsed.tenantId,
  };
}

export function toEveSessionAuthSnapshot(
  identity: EveAdminSessionIdentity,
): EveSessionAuthSnapshot {
  const baseAttributes = {
    identityMode: identity.identityMode,
    membershipRoles: identity.actorMembershipRoles,
    profileId: identity.actorProfileId,
    role: identity.actorRole,
    tenantId: identity.tenantId,
  };

  return {
    attributes: identity.actorIsTenantAdmin
      ? { ...baseAttributes, [TENANT_ADMIN_ATTRIBUTE]: "true" }
      : baseAttributes,
    authenticator: "asym-supabase-admin",
    principalId: identity.actorId,
    principalType: "user",
  };
}

export function identityFromEveSessionAuthSnapshot(
  snapshot: EveSessionAuthSnapshot | null,
): EveAdminSessionIdentity | null {
  if (
    snapshot?.authenticator !== "asym-supabase-admin" ||
    snapshot.principalType !== "user"
  ) {
    return null;
  }

  const attributes = snapshot.attributes;

  const membershipRolesResult = membershipRolesSchema.safeParse(
    attributes.membershipRoles,
  );

  const tenantId = isString(attributes.tenantId) ? attributes.tenantId : null;
  const roleResult = userRoleSchema.safeParse(attributes.role);

  // A snapshot written before AL-2675 has no flag and is refused (fails closed).
  const isTenantAdmin = attributes[TENANT_ADMIN_ATTRIBUTE] === "true";

  const result = createAdminEveSessionIdentity({
    email: null,
    isAuthenticated: true,
    memberships: membershipRolesResult.success
      ? membershipRolesResult.data.map((role) => ({
          isActive: true,
          isTenantAdmin: role === "staff" && isTenantAdmin,
          role,
          staffRole: null,
          tenantId: tenantId ?? "",
        }))
      : [],
    profileId: isString(attributes.profileId) ? attributes.profileId : null,
    role: roleResult.success ? roleResult.data : null,
    tenantId,
    userId: snapshot.principalId,
  });

  return result.ok ? result.identity : null;
}
