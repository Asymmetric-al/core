import type { AuthContext } from "@asym/auth/context";
import type { RequestScope } from "@asym/database/supabase/server";
import { AuthClient } from "@supabase/supabase-js";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createAdminAccess } from "../../../../apps/admin/lib/admin-access";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { expectUnusedAdminClient } from "../../../fixtures/expect-unused-admin-client";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
});

/**
 * AL-2675 (WP2a; NR-20): the shell's tenant is the tenant of the caller's
 * staff membership, read from `tenants` by that id, not the profile's tenant
 * through a foreign key; the profile supplies display fields only.
 */
const select = vi.fn();

const profileQuery = vi.fn<
  () => Promise<{
    data: { email: string } | null;
    error: { code: string; message: string } | null;
  }>
>();

const rpcMock = vi.fn<
  (name: string) => Promise<{
    data: { id: string; name: string; slug: string }[] | null;
    error: { code?: string; message: string } | null;
  }>
>();

const redirectInTenantMock = vi.fn(async (target: string): Promise<never> => {
  throw new Error(`NEXT_REDIRECT:${target}`);
});

const clientScopes: (RequestScope | null)[] = [];

const assignment = {
  userId: "user-1",
  membershipRole: "staff",
  staffRole: "development",
  isTenantAdmin: true,
} satisfies Partial<NonNullable<AuthContext["assignment"]>>;

const auth: AuthContext & { tenantId: string } = {
  isAuthenticated: true,
  userId: "user-1",
  tenantId: "00000000-0000-4000-8000-000000000001",
  role: "admin",
  profileId: "profile-1",
  email: "login@example.org",
  memberships: [],
};

const session = createFakeSupabaseClient(async (input, init) => {
  const url = postgrestRequestUrl(input);

  if (url.origin !== "https://example.supabase.co") {
    throw new Error("Unexpected shell host");
  }

  if (init?.method === "POST" && url.pathname.startsWith("/rest/v1/rpc/")) {
    const { data, error } = await rpcMock(
      url.pathname.slice("/rest/v1/rpc/".length),
    );

    return Response.json(error ?? data, { status: error ? 400 : 200 });
  }

  select(
    url.pathname.slice("/rest/v1/".length),
    url.searchParams.get("select"),
  );

  if (
    init?.method !== "GET" ||
    url.pathname !== "/rest/v1/profiles" ||
    url.searchParams.get("user_id") !== "eq.user-1"
  ) {
    throw new Error("Unexpected shell query");
  }

  const { data, error } = await profileQuery();

  return Response.json(error ?? (data ? [data] : []), {
    status: error ? 400 : 200,
  });
});

const from = vi.spyOn(session, "from");
const rpc = vi.spyOn(session, "rpc");

const createClient = vi.fn(async (scope: RequestScope | null) => {
  clientScopes.push(scope);

  return session;
});

const { getTenantShell } = createAdminAccess({
  getAuthContext: async () => auth,
  createClient,
  readDocumentScope: async () => ({
    userId: "user-1",
    tenantId: auth.tenantId,
    assignmentId: "assignment-1",
    addressPrefix: `/${auth.tenantId}`,
  }),
  redirectInTenant: redirectInTenantMock,
});

const observeClient = () => vi.spyOn(AuthClient.prototype, "onAuthStateChange");
let registrations: ReturnType<typeof observeClient>;

afterEach(() => {
  registrations.mockRestore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

afterAll(() => {
  try {
    expectUnusedAdminClient();
  } finally {
    vi.unstubAllEnvs();
  }
});

describe("admin shell identity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (): Promise<never> => {
        throw new Error("Unexpected network request");
      }),
    );
    registrations = observeClient();
    auth.role = "admin";
    auth.memberships = [
      {
        tenantId: "00000000-0000-4000-8000-000000000001",
        role: "staff",
        staffRole: "development",
        isTenantAdmin: true,
        isActive: true,
      },
    ];
    clientScopes.length = 0;
    auth.tenantId = "00000000-0000-4000-8000-000000000001";
    auth.assignment = {
      ...assignment,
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
    expect(registrations).not.toHaveBeenCalled();
    expect(rpcMock).toHaveBeenCalledWith("current_tenant_shell");
    expect(rpc).toHaveBeenCalledWith("current_tenant_shell");
  });

  it("reads the tenant via current_tenant_shell(), display fields from the profile and the address from the login", async () => {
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
      "first_name,last_name,avatar_url",
    );
    expect(from).not.toHaveBeenCalledWith("tenants");
    expect(select).not.toHaveBeenCalledWith("tenants", expect.anything());
    expect(rpcMock).toHaveBeenCalledWith("current_tenant_shell");
    expect(rpc).toHaveBeenCalledWith("current_tenant_shell");
    expect(registrations).not.toHaveBeenCalled();
    expect(state).toMatchObject({
      user: { email: "login@example.org", signInEmail: "login@example.org" },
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
    expect(registrations).not.toHaveBeenCalled();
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

    vi.useFakeTimers();
    profileQuery.mockClear();
    profileQuery.mockRejectedValue(new TypeError("fetch failed"));
    const settled = vi.fn<(outcome: unknown) => void>();
    const read = getTenantShell("/").then(settled).catch(settled);
    await vi.advanceTimersByTimeAsync(6900);
    expect(profileQuery).toHaveBeenCalledTimes(3);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600);
    expect(profileQuery).toHaveBeenCalledTimes(4);
    await read;
    expect(settled).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "AdminShellUnavailableError",
        retryable: true,
      }),
    );
    vi.useRealTimers();
    expect(redirectInTenantMock).not.toHaveBeenCalled();

    createClient.mockRejectedValueOnce(new TypeError("session unavailable"));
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

    const adminShell = (await getTenantShell("/")).shellState;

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

    const careShell = (await getTenantShell("/")).shellState;

    expect(careShell.capabilities).toContain("care.access");
  });

  it("accepts the seeded tenant UUID 00000000-0000-0000-0000-000000000001 while failing closed on mismatched or non-UUID ids", async () => {
    const seededTenantId = "00000000-0000-0000-0000-000000000001";
    auth.tenantId = seededTenantId;
    auth.assignment = {
      ...assignment,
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
      user: { tenantId: seededTenantId },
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
      ...assignment,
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
    expect(registrations).not.toHaveBeenCalled();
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
        ...assignment,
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
        user: { tenantId: seededTenantId },
        tenant: { id: seededTenantId, name: "", slug: "" },
      });
      expect(rpcMock).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
      expect(registrations).not.toHaveBeenCalled();

      process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
      await expect(getTenantShell("/support")).rejects.toMatchObject({
        name: "AdminShellUnavailableError",
      });
      expect(rpcMock).toHaveBeenCalledWith("current_tenant_shell");
      expect(rpc).toHaveBeenCalledWith("current_tenant_shell");

      rpcMock.mockClear();
      rpc.mockClear();
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      auth.assignment = {
        ...assignment,
        assignmentId: "assignment-1",
        tenantId: seededTenantId,
        revision: "1",
      };
      await expect(getTenantShell("/support")).rejects.toMatchObject({
        name: "AdminShellUnavailableError",
      });
      expect(rpcMock).toHaveBeenCalledWith("current_tenant_shell");
      expect(rpc).toHaveBeenCalledWith("current_tenant_shell");

      rpcMock.mockClear();
      rpc.mockClear();
      process.env.E2E_AUTH_BYPASS = "false";
      auth.assignment = {
        ...assignment,
        assignmentId: "00000000-0000-4000-8000-0000000e2e00",
        tenantId: seededTenantId,
        revision: "e2e-bypass",
      };
      await expect(getTenantShell("/support")).rejects.toMatchObject({
        name: "AdminShellUnavailableError",
      });
      expect(rpcMock).toHaveBeenCalledWith("current_tenant_shell");
      expect(rpc).toHaveBeenCalledWith("current_tenant_shell");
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
