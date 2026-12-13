import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * AL-2675 (WP2a; NR-20): the shell's tenant is the tenant of the caller's
 * staff membership, read from `tenants` by that id, not the profile's tenant
 * through a foreign key; the profile supplies display fields only.
 */
const {
  select,
  profileQuery,
  rpcMock,
  getAdminClientMock,
  redirectInTenantMock,
  clientScopes,
  auth,
} = vi.hoisted(() => ({
  select: vi.fn(),
  profileQuery: vi.fn(),
  rpcMock: vi.fn(),
  getAdminClientMock: vi.fn(() => {
    throw new Error("getAdminClient must not be called");
  }),
  redirectInTenantMock: vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  }),
  clientScopes: [] as unknown[],
  auth: {
    isAuthenticated: true,
    userId: "user-1",
    tenantId: "00000000-0000-4000-8000-000000000001",
    role: "admin",
    assignment: {
      assignmentId: "assignment-1",
      tenantId: "00000000-0000-4000-8000-000000000001",
      revision: "1",
    },
  },
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: async () => auth,
  hasAnyContextRole: () => true,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async (scope: unknown) => ({
    scope: clientScopes.push(scope),
    rpc: rpcMock,
    from: (table: string) => ({
      select: (columns: string) => {
        select(table, columns);

        return {
          eq: () => ({
            maybeSingle: profileQuery,
          }),
        };
      },
    }),
  }),
}));

vi.mock("@asym/lib/mission-control/bootstrap", () => ({
  createMCBootstrapState: (input: unknown) => input,
}));

vi.mock("@asym/auth/tenant-server", () => ({
  readDocumentScope: async () => ({
    userId: "user-1",
    tenantId: auth.tenantId,
    assignmentId: "assignment-1",
    addressPrefix: `/${auth.tenantId}`,
  }),
  redirectInTenant: redirectInTenantMock,
}));

import { getTenantShell } from "../../../../apps/admin/lib/admin-access";

describe("admin shell identity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clientScopes.length = 0;
    auth.tenantId = "00000000-0000-4000-8000-000000000001";
    auth.assignment = {
      assignmentId: "assignment-1",
      tenantId: "00000000-0000-4000-8000-000000000001",
      revision: "1",
    };
  });

  it("reads on a session client that sends the resolved tenant and assignment without calling getAdminClient", async () => {
    profileQuery.mockResolvedValue({ data: null, error: null });
    rpcMock.mockResolvedValue({
      data: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Our tenant",
          slug: "ours",
        },
      ],
      error: null,
    });
    await getTenantShell("/");
    expect(clientScopes).toEqual([
      {
        tenantId: "00000000-0000-4000-8000-000000000001",
        assignmentId: "assignment-1",
      },
    ]);
    expect(getAdminClientMock).not.toHaveBeenCalled();
    expect(rpcMock).toHaveBeenCalledWith("current_tenant_shell");
  });

  it("reads the tenant via current_tenant_shell() and display fields from the profile", async () => {
    profileQuery.mockResolvedValue({
      data: { email: "staff@example.org" },
      error: null,
    });
    rpcMock.mockResolvedValue({
      data: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Our tenant",
          slug: "ours",
        },
      ],
      error: null,
    });
    const { shellState: state } = await getTenantShell("/");
    expect(select).toHaveBeenCalledWith(
      "profiles",
      "email, first_name, last_name, avatar_url",
    );
    expect(select).not.toHaveBeenCalledWith("tenants", expect.anything());
    expect(rpcMock).toHaveBeenCalledWith("current_tenant_shell");
    expect(getAdminClientMock).not.toHaveBeenCalled();
    expect(state).toMatchObject({
      email: "staff@example.org",
      role: "admin",
      tenant: {
        id: "00000000-0000-4000-8000-000000000001",
        name: "Our tenant",
        slug: "ours",
      },
    });
  });

  it("fails closed to /no-access on authoritative denial, empty tenant, or mismatched tenant", async () => {
    profileQuery.mockResolvedValue({ data: null, error: null });
    rpcMock.mockResolvedValue({ data: [], error: null });
    await expect(getTenantShell("/")).rejects.toThrow(
      "NEXT_REDIRECT:/no-access",
    );

    rpcMock.mockResolvedValue({
      data: null,
      error: { code: "42501", message: "permission denied" },
    });
    await expect(getTenantShell("/")).rejects.toThrow(
      "NEXT_REDIRECT:/no-access",
    );

    rpcMock.mockResolvedValue({
      data: [
        {
          id: "00000000-0000-4000-8000-000000000099",
          name: "Foreign",
          slug: "foreign",
        },
      ],
      error: null,
    });
    await expect(getTenantShell("/")).rejects.toThrow(
      "NEXT_REDIRECT:/no-access",
    );
    expect(getAdminClientMock).not.toHaveBeenCalled();
  });

  it("throws a retryable unavailable error instead of redirecting to /no-access on transient RPC, profile, or transport errors", async () => {
    profileQuery.mockResolvedValue({ data: null, error: null });
    rpcMock.mockResolvedValue({
      data: null,
      error: { code: "08006", message: "connection failure" },
    });
    await expect(getTenantShell("/")).rejects.toMatchObject({
      name: "AdminShellUnavailableError",
      retryable: true,
    });
    expect(redirectInTenantMock).not.toHaveBeenCalled();

    rpcMock.mockResolvedValue({
      data: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Our tenant",
          slug: "ours",
        },
      ],
      error: null,
    });
    profileQuery.mockResolvedValue({
      data: null,
      error: { code: "57P03", message: "cannot connect now" },
    });
    await expect(getTenantShell("/")).rejects.toMatchObject({
      name: "AdminShellUnavailableError",
      retryable: true,
    });
    expect(redirectInTenantMock).not.toHaveBeenCalled();

    profileQuery.mockRejectedValue(new TypeError("fetch failed"));
    await expect(getTenantShell("/")).rejects.toMatchObject({
      name: "AdminShellUnavailableError",
      retryable: true,
    });
    expect(redirectInTenantMock).not.toHaveBeenCalled();
  });

  it("forwards selected assignment capabilities without granting care.access to non-care admins", async () => {
    profileQuery.mockResolvedValue({ data: null, error: null });
    rpcMock.mockResolvedValue({
      data: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Our tenant",
          slug: "ours",
        },
      ],
      error: null,
    });
    Object.assign(auth, {
      role: "admin",
      memberships: [
        {
          tenantId: "00000000-0000-4000-8000-000000000001",
          role: "staff",
          staffRole: "development",
          isTenantAdmin: true,
          isActive: true,
        },
      ],
    });

    const adminShell = (await getTenantShell("/")).shellState as unknown as {
      capabilities: string[];
    };

    expect(adminShell.capabilities).not.toContain("care.access");

    Object.assign(auth, {
      role: "staff",
      memberships: [
        {
          tenantId: "00000000-0000-4000-8000-000000000001",
          role: "staff",
          staffRole: "member_care",
          isTenantAdmin: false,
          isActive: true,
        },
      ],
    });

    const careShell = (await getTenantShell("/")).shellState as unknown as {
      capabilities: string[];
    };

    expect(careShell.capabilities).toContain("care.access");
  });

  it("accepts the seeded tenant UUID 00000000-0000-0000-0000-000000000001 while failing closed on mismatched or non-UUID ids", async () => {
    const seededTenantId = "00000000-0000-0000-0000-000000000001";
    auth.tenantId = seededTenantId;
    auth.assignment = {
      assignmentId: "assignment-1",
      tenantId: seededTenantId,
      revision: "1",
    };
    profileQuery.mockResolvedValue({
      data: { email: "seeded-staff@example.org" },
      error: null,
    });
    rpcMock.mockResolvedValue({
      data: [
        {
          id: seededTenantId,
          name: "GiveHope Demo Organization",
          slug: "givehope-demo-organization",
        },
      ],
      error: null,
    });

    const { shellState } = await getTenantShell("/");
    expect(shellState).toMatchObject({
      tenantId: seededTenantId,
      tenant: {
        id: seededTenantId,
        name: "GiveHope Demo Organization",
        slug: "givehope-demo-organization",
      },
    });

    rpcMock.mockResolvedValue({
      data: [
        {
          id: "00000000-0000-0000-0000-000000000002",
          name: "Other seeded tenant",
          slug: "other-seeded",
        },
      ],
      error: null,
    });
    await expect(getTenantShell("/")).rejects.toThrow(
      "NEXT_REDIRECT:/no-access",
    );

    auth.tenantId = "not-a-uuid";
    auth.assignment = {
      assignmentId: "assignment-1",
      tenantId: "not-a-uuid",
      revision: "1",
    };
    rpcMock.mockResolvedValue({
      data: [
        {
          id: "not-a-uuid",
          name: "Malformed tenant",
          slug: "malformed",
        },
      ],
      error: null,
    });
    await expect(getTenantShell("/")).rejects.toThrow(
      "NEXT_REDIRECT:/no-access",
    );
    expect(getAdminClientMock).not.toHaveBeenCalled();
  });

  it("returns hermetic shell state only for an e2e-bypass assignment against the example.supabase.co placeholder, and fails closed otherwise", async () => {
    const prevBypass = process.env.E2E_AUTH_BYPASS;
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const seededTenantId = "00000000-0000-0000-0000-000000000001";

    try {
      process.env.E2E_AUTH_BYPASS = "true";
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      auth.tenantId = seededTenantId;
      auth.assignment = {
        assignmentId: "00000000-0000-4000-8000-0000000e2e00",
        tenantId: seededTenantId,
        revision: "e2e-bypass",
      };
      rpcMock.mockResolvedValue({
        data: null,
        error: { message: "placeholder unreachable" },
      });

      const { shellState } = await getTenantShell("/support");
      expect(shellState).toMatchObject({
        tenantId: seededTenantId,
        tenant: { id: seededTenantId, name: "", slug: "" },
      });
      expect(rpcMock).not.toHaveBeenCalled();
      expect(getAdminClientMock).not.toHaveBeenCalled();

      process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
      await expect(getTenantShell("/support")).rejects.toMatchObject({
        name: "AdminShellUnavailableError",
      });
      expect(rpcMock).toHaveBeenCalledWith("current_tenant_shell");

      rpcMock.mockClear();
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      auth.assignment = {
        assignmentId: "assignment-1",
        tenantId: seededTenantId,
        revision: "1",
      };
      await expect(getTenantShell("/support")).rejects.toMatchObject({
        name: "AdminShellUnavailableError",
      });
      expect(rpcMock).toHaveBeenCalledWith("current_tenant_shell");

      rpcMock.mockClear();
      process.env.E2E_AUTH_BYPASS = "false";
      auth.assignment = {
        assignmentId: "00000000-0000-4000-8000-0000000e2e00",
        tenantId: seededTenantId,
        revision: "e2e-bypass",
      };
      await expect(getTenantShell("/support")).rejects.toMatchObject({
        name: "AdminShellUnavailableError",
      });
      expect(rpcMock).toHaveBeenCalledWith("current_tenant_shell");
    } finally {
      if (prevBypass === undefined) {
        delete process.env.E2E_AUTH_BYPASS;
      } else {
        process.env.E2E_AUTH_BYPASS = prevBypass;
      }

      if (prevUrl === undefined) {
        delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      } else {
        process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      }
    }
  });
});
