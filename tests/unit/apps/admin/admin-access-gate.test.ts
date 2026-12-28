import type { AuthContext } from "@asym/auth/context";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `requireAdminAccess` is the admin app's in-app role gate. `apps/admin/proxy.ts`
 * also role-checks at the edge (`allowedRoles` with `resolveUserRole` in
 * `packages/auth/middleware.ts`); this layer still has to refuse on its own, and
 * it also requires a tenant. These cases stand in for the exposure the gate
 * prevents — an authenticated donor or missionary reaching Mission Control or
 * the Payload admin at `/web-studio`.
 */

const getAuthContextMock =
  vi.fn<typeof import("@asym/auth/context").getAuthContext>();

function setContext(
  input: Pick<
    AuthContext,
    "userId" | "isAuthenticated" | "role" | "tenantId" | "assignmentDenial"
  >,
) {
  const { role } = input;
  getAuthContextMock.mockResolvedValue({
    ...input,
    profileId: null,
    email: null,
    memberships:
      role === null || role === "super_admin"
        ? []
        : [
            {
              tenantId: "tenant_1",
              role: role === "admin" ? "staff" : role,
              isTenantAdmin: role === "admin",
              isActive: true,
              staffRole: null,
            },
          ],
  });
}

// `redirectInTenant` reads the request's address prefix; these pages and
// gates have none, so it is the plain redirect (council round 1, A10).
// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The role gate reads the address prefix before redirecting. These unprefixed requests have no Next request store in Vitest.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const { createAdminAccess } =
  await import("../../../../apps/admin/lib/admin-access");

const { requireAdminAccess } = createAdminAccess({
  getAuthContext: getAuthContextMock,
});

async function expectRedirect(pathname: string) {
  try {
    await requireAdminAccess(pathname);
  } catch (error) {
    if (isRedirectError(error)) {
      return getURLFromRedirectError(error);
    }

    throw error;
  }

  throw new Error("expected requireAdminAccess to redirect, but it resolved");
}

describe("requireAdminAccess", () => {
  beforeEach(() => {
    getAuthContextMock.mockReset();
  });

  it("sends an unauthenticated visitor to login, preserving the requested path", async () => {
    setContext({
      isAuthenticated: false,
      userId: null,
      tenantId: null,
      role: null,
    });

    await expect(expectRedirect("/web-studio")).resolves.toBe(
      "/login?next=%2Fweb-studio",
    );
  });

  // Council on the joined release, JB3: the proxy sends a signed-in person
  // who opens /login straight on to `next` (packages/auth/middleware.ts), so a
  // signed-in person this gate refuses must not be sent to /login, or the two
  // send them back and forth until the browser gives up. As
  // `getProtectedAppRedirectPath` decides: no user, sign-in; a user the
  // resolver refused, /no-access.
  it.each([
    ["with no readable profile row", null],
    ["in two organizations who named none", "ambiguous"],
    ["whose proposed row is not theirs or not live", "not_owned_or_inactive"],
    ["with no live staff row", "no_assignment"],
  ] satisfies [string, AuthContext["assignmentDenial"]][])(
    "sends a signed-in person %s to /no-access, not back through /login",
    async (_case, assignmentDenial) => {
      setContext({
        isAuthenticated: false,
        userId: "user_signed_in",
        tenantId: null,
        role: null,
        assignmentDenial,
      });

      await expect(expectRedirect("/care")).resolves.toBe("/no-access");
    },
  );

  it("reports Mission Control as unavailable when the membership read failed", async () => {
    setContext({
      isAuthenticated: false,
      userId: "user_signed_in",
      tenantId: null,
      role: null,
      assignmentDenial: "reader_error",
    });

    await expect(requireAdminAccess("/care")).rejects.toMatchObject({
      name: "AdminShellUnavailableError",
      retryable: true,
    });
  });

  it("sends an authenticated donor to /no-access instead of the admin", async () => {
    setContext({
      isAuthenticated: true,
      userId: "user_donor",
      tenantId: "tenant_1",
      role: "donor",
    });

    await expect(expectRedirect("/web-studio")).resolves.toBe("/no-access");
  });

  it("sends an authenticated missionary to /no-access", async () => {
    setContext({
      isAuthenticated: true,
      userId: "user_missionary",
      tenantId: "tenant_1",
      role: "missionary",
    });

    await expect(expectRedirect("/crm")).resolves.toBe("/no-access");
  });

  it("sends a staff user with no tenant to /no-access", async () => {
    setContext({
      isAuthenticated: true,
      userId: "user_staff",
      tenantId: null,
      role: "staff",
    });

    await expect(expectRedirect("/")).resolves.toBe("/no-access");
  });

  it.each(["staff", "admin"] satisfies AuthContext["role"][])(
    "admits a %s user with a tenant, resolving the staff class",
    async (role) => {
      setContext({
        isAuthenticated: true,
        userId: "user_1",
        tenantId: "tenant_1",
        role,
      });

      await expect(requireAdminAccess("/crm")).resolves.toMatchObject({
        tenantId: "tenant_1",
        userId: "user_1",
      });
      // AL-2675: Mission Control acts on the caller's one staff row.
      expect(getAuthContextMock).toHaveBeenCalledWith(undefined, {
        roleClass: "staff",
      });
    },
  );

  it("refuses a super_admin role name: platform operators are not a membership role (AL-2675)", async () => {
    setContext({
      isAuthenticated: true,
      userId: "user_1",
      tenantId: "tenant_1",
      role: "super_admin",
    });

    await expect(expectRedirect("/crm")).resolves.toBe("/no-access");
  });

  it.each([
    "donor",
    "missionary",
    "super_admin",
  ] satisfies AuthContext["role"][])(
    "admits only the staff and admin roles: a %s user with a tenant goes to /no-access at the same page",
    async (role) => {
      setContext({
        isAuthenticated: true,
        userId: "user_1",
        tenantId: "tenant_1",
        role,
      });

      await expect(expectRedirect("/crm")).resolves.toBe("/no-access");
      expect(getAuthContextMock).toHaveBeenCalledWith(undefined, {
        roleClass: "staff",
      });
    },
  );
});
