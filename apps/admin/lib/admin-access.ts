import {
  contextCapabilities,
  getAuthContext,
  hasAnyContextRole,
  hasContextCapability,
  requestScopeOf,
} from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { isE2EAuthBypassEnabled } from "@asym/auth/e2e-auth";
import { getProtectedAppRedirectPath } from "@asym/auth/redirects";
import { CHOOSER_PATH } from "@asym/auth/tenant-address";
import { readDocumentScope, redirectInTenant } from "@asym/auth/tenant-server";
import { createClient } from "@asym/database/supabase/server";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import type { MCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { z } from "zod";

import { grantedDestinations } from "../features/data-tools/menu";

import type { DocumentScope } from "@asym/database/document-scope";
import type { Tables } from "@asym/database/types";

type AdminShellProfile = Pick<
  Tables<"profiles">,
  "avatar_url" | "first_name" | "last_name"
>;

const adminShellTenantRowSchema = z.object({
  id: z.guid(),
  name: z.string(),
  slug: z.string(),
});

const adminShellTenantResponseSchema = z.array(adminShellTenantRowSchema);

function isHermeticPlaceholderSupabaseUrl(
  supabaseUrl: string | undefined,
): boolean {
  if (!supabaseUrl) {
    return false;
  }

  try {
    return (
      new URL(supabaseUrl).hostname.toLowerCase() === "example.supabase.co"
    );
  } catch {
    return false;
  }
}

const ADMIN_ALLOWED_ROLES = ["staff", "admin"] as const;

export class AdminShellUnavailableError extends Error {
  readonly retryable = true;

  constructor(
    message = "Mission Control is temporarily unavailable. Try again shortly.",
  ) {
    super(message);
    this.name = "AdminShellUnavailableError";
  }
}

function isAuthoritativeAccessError(error: {
  code?: string | null;
  status?: number | null;
  message?: string | null;
}): boolean {
  if (error.status === 401 || error.status === 403) {
    return true;
  }

  if (
    error.code === "42501" ||
    error.code === "PGRST301" ||
    error.code === "PGRST302"
  ) {
    return true;
  }

  return /\bpermission denied\b/i.test(error.message ?? "");
}

const adminAccessDefaults = {
  getAuthContext,
  redirectInTenant,
  readDocumentScope,
  createClient,
  grantedDestinations,
};

type AdminAccessDependencies = typeof adminAccessDefaults;

/**
 * The admin layouts' role gate: a signed-in user whose one live staff
 * membership resolves passes; anyone else goes to /login or /no-access.
 *
 * Mission Control acts on staff rows (plan 5.1), so the context resolves with
 * the staff class, and its tenant is that membership's. The profile's tenant
 * and role are not read. `apps/admin/proxy.ts` rejects wrong-app sessions at
 * the edge. The (app) layout still calls this defense-in-depth gate, through
 * `getTenantShell`, to establish the tenant-scoped auth context used by admin
 * data reads.
 * API routes and narrower areas (for example the admin-only Eve workspace)
 * check access themselves.
 */
async function checkAccess(
  pathname: string,
  dependencies: AdminAccessDependencies,
) {
  const auth = await dependencies.getAuthContext(undefined, {
    roleClass: "staff",
  });

  if (auth.assignmentDenial === "reader_error") {
    throw new AdminShellUnavailableError();
  }

  // No user: sign-in. A signed-in person the resolver refused: /no-access,
  // never /login, which the proxy answers for a signed-in person by sending
  // them back to `next`, here, in a loop (council on the joined release,
  // JB3). The same decision as the missionary and donor layouts.
  const refused = getProtectedAppRedirectPath(
    auth,
    `/login?next=${encodeURIComponent(pathname)}`,
  );

  if (refused || !auth.userId) {
    return await dependencies.redirectInTenant(refused ?? "/no-access");
  }

  if (!auth.tenantId || !hasAnyContextRole(auth, [...ADMIN_ALLOWED_ROLES])) {
    return await dependencies.redirectInTenant("/no-access");
  }

  return { auth, tenantId: auth.tenantId, userId: auth.userId };
}

async function loadShellState(
  dependencies: AdminAccessDependencies,
  auth: AuthContext,
  tenantId: string,
  userId: string,
): Promise<MCBootstrapState> {
  if (
    isE2EAuthBypassEnabled() &&
    auth.assignment?.revision === "e2e-bypass" &&
    isHermeticPlaceholderSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL)
  ) {
    return createMCBootstrapState({
      userId,
      email: "",
      firstName: null,
      lastName: null,
      avatarUrl: null,
      role: auth.role,
      capabilities: Array.isArray(auth.memberships)
        ? [...contextCapabilities(auth)]
        : [],
      granted: await dependencies.grantedDestinations(auth),
      canManageMembers: hasContextCapability(auth, "people.manage_members"),
      currentMembershipId: auth.assignment.assignmentId,
      tenantId,
      tenant: { id: tenantId, name: "", slug: "" },
    });
  }

  let profile: AdminShellProfile | null = null;

  let profileError: {
    code?: string | null;
    status?: number | null;
    message?: string | null;
  } | null = null;

  let tenantRows: unknown;

  let tenantError: {
    code?: string | null;
    status?: number | null;
    message?: string | null;
  } | null = null;

  try {
    const serverClient = await dependencies.createClient(requestScopeOf(auth));

    const [profileResult, tenantResult] = await Promise.all([
      serverClient
        .from("profiles")
        .select("first_name, last_name, avatar_url")
        .eq("user_id", userId)
        .maybeSingle(),
      serverClient.rpc("current_tenant_shell"),
    ]);

    profile = profileResult.data;
    profileError = profileResult.error;
    tenantRows = tenantResult.data;
    tenantError = tenantResult.error;
  } catch {
    throw new AdminShellUnavailableError();
  }

  if (profileError || tenantError) {
    if (
      (tenantError && isAuthoritativeAccessError(tenantError)) ||
      (profileError && isAuthoritativeAccessError(profileError))
    ) {
      return await dependencies.redirectInTenant("/no-access");
    }

    throw new AdminShellUnavailableError();
  }

  const parsedTenants = adminShellTenantResponseSchema.safeParse(tenantRows);

  const tenant =
    parsedTenants.success && parsedTenants.data.length === 1
      ? parsedTenants.data[0]
      : null;

  if (!tenant || tenant.id !== tenantId) {
    return await dependencies.redirectInTenant("/no-access");
  }

  return createMCBootstrapState({
    userId,
    email: auth.email ?? "",
    signInEmail: auth.email,
    firstName: profile?.first_name,
    lastName: profile?.last_name,
    avatarUrl: profile?.avatar_url,
    role: auth.role,
    capabilities: Array.isArray(auth.memberships)
      ? [...contextCapabilities(auth)]
      : [],
    granted: await dependencies.grantedDestinations(auth),
    canManageMembers: hasContextCapability(auth, "people.manage_members"),
    currentMembershipId: auth.assignment?.assignmentId ?? null,
    tenantId,
    tenant,
  });
}

/**
 * The signed-in pages' gate and shell (plan 5.2): the role gate, the document
 * scope the proxy decided for the page address, and the shell's bootstrap
 * state in that scope's tenant. Every signed-in page lives under a tenant
 * address; the proxy sends an address without one to the person's one
 * organization or the chooser, so a page that still arrives without a scope
 * goes to the chooser.
 */
async function readTenantShell(
  pathname: string,
  dependencies: AdminAccessDependencies,
): Promise<{
  scope: DocumentScope;
  shellState: MCBootstrapState;
}> {
  const { auth, tenantId, userId } = await checkAccess(pathname, dependencies);
  const scope = await dependencies.readDocumentScope(auth);

  if (!scope) {
    return await dependencies.redirectInTenant(
      `${CHOOSER_PATH}?next=${encodeURIComponent(pathname)}`,
    );
  }

  return {
    scope,
    shellState: await loadShellState(dependencies, auth, tenantId, userId),
  };
}

export function createAdminAccess(
  overrides: Partial<AdminAccessDependencies> = {},
) {
  const dependencies = { ...adminAccessDefaults, ...overrides };

  return {
    requireAdminAccess: (pathname: string) =>
      checkAccess(pathname, dependencies),
    getTenantShell: (pathname: string) =>
      readTenantShell(pathname, dependencies),
  };
}

export const { requireAdminAccess, getTenantShell } = createAdminAccess();
