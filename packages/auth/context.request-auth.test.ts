import { AuthApiError, createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  authSessionOf,
  contextCapabilities,
  createAuthContextReader,
  hasContextCapability,
  hasContextRole,
} from "./context";
import type {
  AuthContextPorts,
  AuthSession,
  RequestCookieJar,
} from "./context";
import { readOrganizationNames } from "./organization-names";
import { createRpcAssignmentReader } from "./principal/reader";
import { SessionUnavailableError } from "./provider-answer";
import type { Database, Json } from "@asym/database/types";

const USER = "00000000-0000-4000-8000-0000000000a1";
const TA = "00000000-0000-4000-8000-00000000000a";
const TB = "00000000-0000-4000-8000-00000000000b";
let next = 0x1_00;

function row(
  tenant: string,
  role: "donor" | "missionary" | "staff",
  staffRole: string | null = null,
  isTenantAdmin = false,
) {
  next += 1;

  return {
    id: `00000000-0000-4000-8000-${next.toString(16).padStart(12, "0")}`,
    user_id: USER,
    tenant_id: tenant,
    role,
    staff_role: staffRole,
    is_tenant_admin: isTenantAdmin,
    updated_at: "2026-11-17T09:00:00.000000+00:00",
  };
}

const mocks = {
  connection: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  getUser: vi.fn<AuthSession["getUser"]>(),
  profile: vi.fn<AuthSession["readProfile"]>(),
  rpc: vi.fn<
    (
      fn: "current_user_assignments" | "current_user_organizations",
    ) => PromiseLike<{ data: Json; error: unknown }>
  >(),
  openSession: vi.fn<AuthContextPorts["openSession"]>(),
  openBearerSession: vi.fn<AuthContextPorts["openBearerSession"]>(),
  network: vi.fn<typeof fetch>(),
  headers: new Map<string, string>(),
};

function requestSession(): AuthSession {
  const rpcClient = { rpc: mocks.rpc };

  return {
    getUser: mocks.getUser,
    readProfile: mocks.profile,
    assignments: createRpcAssignmentReader(rpcClient),
    readOrganizationNames: async () => await readOrganizationNames(rpcClient),
  };
}

mocks.openSession.mockImplementation(requestSession);

mocks.openBearerSession.mockImplementation(requestSession);

mocks.network.mockRejectedValue(new Error("a test reached the network"));

const { getAuthContext, getSignedInAssignments } = createAuthContextReader({
  cookies: async () => ({
    getAll: () => [],
    get: () => undefined,
    set: vi.fn<RequestCookieJar["set"]>(),
  }),
  headers: async () => ({
    get: (name: string) => mocks.headers.get(name) ?? null,
  }),
  connection: mocks.connection,
  openSession: mocks.openSession,
  openBearerSession: mocks.openBearerSession,
});

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "unit-test-public-key");
  vi.stubGlobal("fetch", mocks.network);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const rows = (...r: ReturnType<typeof row>[]) =>
  mocks.rpc.mockResolvedValue({ data: r, error: null });

describe("getAuthContext: the one assignment of the surface's role class", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.headers.clear();
    mocks.headers.set("x-asym-role-class", "donor");
    mocks.getUser.mockResolvedValue({
      data: { user: { id: USER, email: "donor@example.test" } },
      error: null,
    });
    mocks.profile.mockResolvedValue({
      data: { id: "profile-one" },
      error: null,
    });
    rows(row(TA, "donor"));
  });

  it("names a donor with a separate login by the mailbox, and fails while that cannot be read", async () => {
    mocks.getUser.mockResolvedValue({
      data: {
        user: { id: USER, email: `${"5".repeat(32)}@donor-login.invalid` },
      },
      error: null,
    });

    const readOwnMailbox = vi
      .fn<NonNullable<AuthSession["readOwnMailbox"]>>()
      .mockResolvedValueOnce({ data: "donor@example.test", error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "down" } });

    const separate = () => ({ ...requestSession(), readOwnMailbox });
    mocks.openSession.mockReturnValueOnce(separate());
    await expect(getAuthContext()).resolves.toMatchObject({
      isAuthenticated: true,
      email: "donor@example.test",
    });

    mocks.openSession.mockReturnValueOnce(separate());
    await expect(getAuthContext()).rejects.toThrow(SessionUnavailableError);
    await expect(getAuthContext()).rejects.toThrow(SessionUnavailableError);
    expect(readOwnMailbox).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["the protected shell", () => getAuthContext()],
    ["the organization chooser", () => getSignedInAssignments()],
  ] as const)(
    "waits for the request before creating the session client for %s",
    async (_, readSession) => {
      let releaseRequest!: () => void;

      const request = new Promise<void>((resolve) => {
        releaseRequest = resolve;
      });

      mocks.connection.mockReturnValueOnce(request);

      const result = readSession();
      await vi.waitFor(() => expect(mocks.connection).toHaveBeenCalledOnce());
      expect(mocks.openSession).not.toHaveBeenCalled();
      releaseRequest();
      await result;
      expect(mocks.openSession).toHaveBeenCalledOnce();
    },
  );

  it("resolves a signed-in donor's one donor membership, with its tenant, through the assignments RPC", async () => {
    const context = await getAuthContext();

    expect(context).toMatchObject({
      userId: USER,
      profileId: "profile-one",
      tenantId: TA,
      role: "donor",
      isAuthenticated: true,
      assignmentDenial: null,
    });
    expect(context.assignment).toMatchObject({
      tenantId: TA,
      membershipRole: "donor",
    });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith(
      "current_user_assignments",
    );
    expect(mocks.profile).toHaveBeenCalledExactlyOnceWith(USER);
    expect(mocks.openSession).toHaveBeenCalledExactlyOnceWith(
      "https://example.supabase.co",
      "unit-test-public-key",
      expect.anything(),
    );
    expect(mocks.openBearerSession).not.toHaveBeenCalled();
    expect(mocks.network).not.toHaveBeenCalled();
  });

  it("refuses a person with donor memberships in two tenants on the donor portal (before WP3)", async () => {
    rows(row(TA, "donor"), row(TB, "donor"));

    const context = await getAuthContext();

    expect(context).toMatchObject({
      userId: USER,
      tenantId: null,
      role: null,
      isAuthenticated: false,
      assignmentDenial: "ambiguous",
    });
    expect(context.memberships).toEqual([]);
  });

  it("acts on the staff row on a staff surface and on the donor row on the donor portal, never both", async () => {
    rows(row(TA, "staff", "finance"), row(TA, "donor"));

    mocks.headers.set("x-asym-role-class", "staff");
    const staff = await getAuthContext();
    expect(staff.memberships).toEqual([
      {
        tenantId: TA,
        role: "staff",
        staffRole: "finance",
        isActive: true,
        isTenantAdmin: false,
      },
    ]);
    expect(hasContextRole(staff, "staff")).toBe(true);
    expect(hasContextRole(staff, "donor")).toBe(false);

    mocks.headers.set("x-asym-role-class", "donor");
    const donor = await getAuthContext();
    expect(donor.role).toBe("donor");
    expect(hasContextRole(donor, "staff")).toBe(false);
  });

  it("reads the role class from the request's own headers, and an explicit option wins", async () => {
    rows(row(TA, "staff", "hr"), row(TB, "missionary"));
    mocks.headers.clear();

    const request = new Request("https://example.test/api/x", {
      headers: { "x-asym-role-class": "missionary" },
    });

    expect((await getAuthContext(request)).role).toBe("missionary");
    expect(
      (await getAuthContext(request, { roleClass: "staff" })).tenantId,
    ).toBe(TA);
  });

  it("makes the tenant-administrator flag the admin role (A06)", async () => {
    mocks.headers.set("x-asym-role-class", "staff");
    rows(row(TA, "staff", "development", true));

    const context = await getAuthContext();

    expect(context.role).toBe("admin");
    expect(hasContextRole(context, "admin")).toBe(true);
    expect(hasContextRole(context, "staff")).toBe(true);
  });

  it("denies a profile role admin with no membership instead of falling back to it", async () => {
    mocks.headers.set("x-asym-role-class", "staff");
    const adminProfile = { id: "profile-one", tenant_id: TA, role: "admin" };
    mocks.profile.mockResolvedValue({ data: adminProfile, error: null });
    rows();

    const context = await getAuthContext();

    expect(context.isAuthenticated).toBe(false);
    expect(context.assignmentDenial).toBe("no_assignment");
    expect(hasContextRole(context, "admin")).toBe(false);
    expect(hasContextRole(context, "staff")).toBe(false);
  });

  it("refuses several staff rows in a tenant until one is chosen, then acts under the chosen row only", async () => {
    mocks.headers.set("x-asym-role-class", "staff");
    const finance = row(TA, "staff", "finance");
    const care = row(TA, "staff", "member_care");
    rows(finance, care);

    expect((await getAuthContext()).assignmentDenial).toBe("ambiguous");

    mocks.headers.set("x-asym-assignment", care.id);
    const chosen = await getAuthContext();
    expect(chosen.assignment?.assignmentId).toBe(care.id);
    expect(chosen.memberships).toHaveLength(1);
  });

  it("refuses a chosen row of another class, or not the caller's", async () => {
    mocks.headers.set("x-asym-role-class", "staff");
    const staff = row(TA, "staff", "finance");
    const donor = row(TA, "donor");
    rows(staff, donor);

    mocks.headers.set("x-asym-assignment", donor.id);
    expect((await getAuthContext()).assignmentDenial).toBe(
      "role_class_mismatch",
    );
    mocks.headers.set("x-asym-assignment", row(TB, "staff", "hr").id);
    expect((await getAuthContext()).assignmentDenial).toBe(
      "not_owned_or_inactive",
    );
  });

  it("denies a request with no surface class without reading memberships", async () => {
    mocks.headers.clear();

    const context = await getAuthContext();

    expect(context.isAuthenticated).toBe(false);
    expect(context.assignmentDenial).toBe("no_role_class");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("gives the request the capabilities of its one assignment only", async () => {
    mocks.headers.set("x-asym-role-class", "staff");
    const finance = row(TA, "staff", "finance");
    const care = row(TA, "staff", "member_care");
    rows(finance, care);

    mocks.headers.set("x-asym-assignment", finance.id);
    const underFinance = await getAuthContext();
    expect(
      hasContextCapability(underFinance, "contributions.apply_corrections"),
    ).toBe(true);
    expect(hasContextCapability(underFinance, "care.access")).toBe(false);

    mocks.headers.set("x-asym-assignment", care.id);
    const underCare = await getAuthContext();
    expect(hasContextCapability(underCare, "care.access")).toBe(true);
    expect(
      hasContextCapability(underCare, "contributions.apply_corrections"),
    ).toBe(false);
  });

  it("gives a tenant administrator the contribution settings and administration capabilities, and staff without the flag neither", async () => {
    mocks.headers.set("x-asym-role-class", "staff");
    rows(row(TA, "staff", "hr", true));
    const admin = await getAuthContext();

    const administration = [
      "contributions.manage_settings",
      "people.manage_members",
      "sites.manage",
    ] as const;

    expect(
      administration.filter(
        (capability) => !hasContextCapability(admin, capability),
      ),
    ).toEqual([]);

    rows(row(TA, "staff", "hr"));
    const staff = await getAuthContext();
    expect(hasContextCapability(staff, "contributions.manage_settings")).toBe(
      false,
    );
    expect(hasContextCapability(staff, "people.manage_members")).toBe(false);
    expect(contextCapabilities(staff)).toContain("web_studio.edit");
  });

  it("gives a denied context no capability", async () => {
    rows(row(TA, "donor"), row(TB, "donor"));
    expect(contextCapabilities(await getAuthContext())).toEqual([]);
  });

  it("denies at the next request once the membership is revoked", async () => {
    const donor = row(TA, "donor");
    mocks.rpc
      .mockResolvedValueOnce({ data: [donor], error: null })
      .mockResolvedValueOnce({ data: [], error: null });

    expect((await getAuthContext()).isAuthenticated).toBe(true);
    expect((await getAuthContext()).isAuthenticated).toBe(false);
  });

  it("denies when the assignments read fails", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });

    const context = await getAuthContext();

    expect(context.isAuthenticated).toBe(false);
    expect(context.assignmentDenial).toBe("reader_error");
  });

  it("keeps bearer identity on the same client used for profile and membership reads", async () => {
    const context = await getAuthContext(
      new Request("https://example.test/api", {
        headers: {
          authorization: "Bearer unit-test-token",
          "x-asym-role-class": "donor",
        },
      }),
    );

    expect(context.isAuthenticated).toBe(true);
    expect(mocks.getUser).toHaveBeenCalledWith("unit-test-token");
    expect(mocks.openBearerSession).toHaveBeenCalledWith(
      "https://example.supabase.co",
      "unit-test-public-key",
      expect.objectContaining({
        global: { headers: { Authorization: "Bearer unit-test-token" } },
      }),
    );
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.openSession).not.toHaveBeenCalled();
    expect(mocks.network).not.toHaveBeenCalled();
  });

  it("denies a failed profile read even if the provider also returns data", async () => {
    mocks.profile.mockResolvedValue({
      data: { id: "profile-one" },
      error: { code: "42501" },
    });

    const context = await getAuthContext();

    expect(context.isAuthenticated).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("does not read authorization data for an invalid bearer session", async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: null },
      error: new AuthApiError("invalid JWT", 403, "bad_jwt"),
    });

    const context = await getAuthContext(
      new Request("https://example.test/api", {
        headers: { authorization: "Bearer expired-unit-test-token" },
      }),
    );

    expect(context.isAuthenticated).toBe(false);
    expect(mocks.profile).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("getAuthContext: the tenant and assignment the request names", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.headers.clear();
    mocks.headers.set("x-asym-role-class", "staff");
    mocks.getUser.mockResolvedValue({
      data: { user: { id: USER, email: "staff@example.test" } },
      error: null,
    });
    mocks.profile.mockResolvedValue({
      data: { id: "profile-one" },
      error: null,
    });
  });

  it("resolves a person in two organizations in the tenant the header names", async () => {
    const inA = row(TA, "staff", "finance");
    const inB = row(TB, "staff", "development");
    rows(inA, inB);

    const unscoped = await getAuthContext();
    expect(unscoped.assignmentDenial).toBe("ambiguous");

    mocks.headers.set("x-asym-tenant", TB);
    const inTenantB = await getAuthContext();
    expect(inTenantB.isAuthenticated).toBe(true);
    expect(inTenantB.tenantId).toBe(TB);
    expect(inTenantB.assignment?.assignmentId).toBe(inB.id);

    const onApi = await getAuthContext(
      new Request("https://example.test/api/admin/x", {
        headers: { "x-asym-role-class": "staff", "x-asym-tenant": TA },
      }),
    );

    expect(onApi.tenantId).toBe(TA);
  });

  it("acts under the chosen staff row, and never under a row in another tenant", async () => {
    const finance = row(TA, "staff", "finance");
    const care = row(TA, "staff", "member_care");
    const inB = row(TB, "staff", "development");
    rows(finance, care, inB);
    mocks.headers.set("x-asym-tenant", TA);

    expect((await getAuthContext()).assignmentDenial).toBe("ambiguous");

    mocks.headers.set("x-asym-assignment", care.id);
    const chosen = await getAuthContext();
    expect(chosen.assignment?.assignmentId).toBe(care.id);
    expect(hasContextCapability(chosen, "care.access")).toBe(true);

    mocks.headers.set("x-asym-assignment", finance.id);
    const financeContext = await getAuthContext();
    expect(financeContext.assignment?.assignmentId).toBe(finance.id);
    expect(hasContextCapability(financeContext, "care.access")).toBe(false);

    mocks.headers.set("x-asym-assignment", inB.id);
    expect((await getAuthContext()).assignmentDenial).toBe("tenant_mismatch");
  });

  describe("the scope-refused mark", () => {
    const NOT_THEIRS = "00000000-0000-4000-8000-0000000000ff";

    it.each([
      [
        "not_owned_or_inactive",
        "a row that is not the caller's, or revoked",
        () => {
          rows(row(TA, "staff", "finance"));
          mocks.headers.set("x-asym-tenant", TA);
          mocks.headers.set("x-asym-assignment", NOT_THEIRS);
        },
      ],
      [
        "role_class_mismatch",
        "a row of another class than the surface's",
        () => {
          const donor = row(TA, "donor");
          rows(row(TA, "staff", "finance"), donor);
          mocks.headers.set("x-asym-tenant", TA);
          mocks.headers.set("x-asym-assignment", donor.id);
        },
      ],
      [
        "tenant_mismatch",
        "a row in another tenant than the one named",
        () => {
          const inB = row(TB, "staff", "development");
          rows(row(TA, "staff", "finance"), inB);
          mocks.headers.set("x-asym-tenant", TA);
          mocks.headers.set("x-asym-assignment", inB.id);
        },
      ],
      [
        "ambiguous",
        "a tenant named in which the caller holds two rows, and no row",
        () => {
          rows(row(TA, "staff", "finance"), row(TA, "staff", "member_care"));
          mocks.headers.set("x-asym-tenant", TA);
        },
      ],
      [
        "no_assignment",
        "a tenant named in which the caller's last row was revoked",
        () => {
          rows(row(TB, "staff", "development"));
          mocks.headers.set("x-asym-tenant", TA);
        },
      ],
    ] as const)("marks %s: %s", async (reason, _what, arrange) => {
      arrange();
      const context = await getAuthContext();
      expect(context.isAuthenticated).toBe(false);
      expect(context.assignmentDenial).toBe(reason);
      expect(context.scopeRefused).toBe(true);
    });

    it.each([
      [
        "a failed read",
        () =>
          mocks.rpc.mockResolvedValue({ data: null, error: { code: "57014" } }),
      ],
      [
        "a malformed row",
        () =>
          mocks.rpc.mockResolvedValue({
            data: [{ ...row(TA, "staff", "finance"), tenant_id: "not-a-uuid" }],
            error: null,
          }),
      ],
      [
        "a reader that throws",
        () => mocks.rpc.mockRejectedValue(new Error("connection reset")),
      ],
    ] as const)(
      "does not mark a reader_error (%s): the request fails as any other",
      async (_what, arrange) => {
        const finance = row(TA, "staff", "finance");
        arrange();
        mocks.headers.set("x-asym-tenant", TA);
        mocks.headers.set("x-asym-assignment", finance.id);
        const context = await getAuthContext();
        expect(context.isAuthenticated).toBe(false);
        expect(context.assignmentDenial).toBe("reader_error");
        expect(context.scopeRefused).not.toBe(true);
      },
    );
  });
});

describe("getSignedInAssignments", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.headers.clear();
    mocks.getUser.mockResolvedValue({
      data: { user: { id: USER, email: "staff@example.test" } },
      error: null,
    });
  });

  const namedOrganizations = {
    data: [
      { tenant_id: TA, name: "Alpha Mission" },
      { tenant_id: TB, name: "Bravo Mission" },
    ],
    error: null,
  };

  function rpcs(
    assignments: ReturnType<typeof row>[],
    organizations: { data: Json; error: unknown } = namedOrganizations,
  ) {
    mocks.rpc.mockImplementation(async (fn) =>
      fn === "current_user_organizations"
        ? organizations
        : { data: assignments, error: null },
    );
  }

  it("returns every live row of the signed-in person, validated, with the names of their organizations", async () => {
    const inA = row(TA, "staff", "finance");
    const inB = row(TB, "missionary");
    rpcs([inA, inB]);

    const result = await getSignedInAssignments();

    expect(result).toMatchObject({
      kind: "signed_in",
      userId: USER,
      assignments: [
        { assignmentId: inA.id, tenantId: TA, staffRole: "finance" },
        { assignmentId: inB.id, tenantId: TB, membershipRole: "missionary" },
      ],
    });
    expect(mocks.rpc).toHaveBeenCalledWith("current_user_organizations");
    expect(
      result.kind === "signed_in" && [...result.organizationNames],
    ).toEqual([
      [TA, "Alpha Mission"],
      [TB, "Bravo Mission"],
    ]);
  });

  it.each([
    ["a failed read", { data: null, error: { code: "PGRST202" } }],
    ["a result that is not a list", { data: { tenant_id: TA }, error: null }],
    [
      "a row whose tenant is not a UUID",
      { data: [{ tenant_id: "x", name: "Alpha Mission" }], error: null },
    ],
    [
      "a row with no name",
      { data: [{ tenant_id: TA, name: null }], error: null },
    ],
  ])(
    "reports %s of the organizations' names as unavailable, never as missing names",
    async (_label, organizations) => {
      rpcs([row(TA, "staff", "finance")], organizations);
      await expect(getSignedInAssignments()).resolves.toEqual({
        kind: "unavailable",
      });
    },
  );

  it("fails closed on a malformed row and says so for a signed-out visitor", async () => {
    rpcs([{ ...row(TA, "staff", "finance"), staff_role: null }]);
    await expect(getSignedInAssignments()).resolves.toEqual({
      kind: "unavailable",
    });

    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(getSignedInAssignments()).resolves.toEqual({
      kind: "signed_out",
    });
  });
});

describe("authSessionOf: the session's reads on Core's generated client", () => {
  const donor = row(TA, "donor");

  function generatedSession() {
    const sent: {
      method: string;
      href: string;
      authorization: string | null;
    }[] = [];

    async function endpoint(
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      const request = new Request(input, init);
      const url = new URL(request.url);

      sent.push({
        method: request.method,
        href: url.href,
        authorization: request.headers.get("authorization"),
      });

      switch (url.pathname) {
        case "/auth/v1/user": {
          return Response.json({
            id: USER,
            email: "donor@example.test",
            aud: "authenticated",
            app_metadata: {},
            user_metadata: {},
            created_at: "2026-11-17T09:00:00.000000+00:00",
          });
        }

        case "/rest/v1/profiles": {
          return url.searchParams.get("user_id") === `eq.${USER}`
            ? Response.json({ id: "profile-one" })
            : Response.json(
                {
                  code: "PGRST116",
                  message: "The result contains 0 rows",
                  details: null,
                  hint: null,
                },
                { status: 406 },
              );
        }

        case "/rest/v1/rpc/current_user_assignments": {
          return Response.json([donor]);
        }

        case "/rest/v1/rpc/own_login_mailbox": {
          return Response.json("donor@example.test");
        }

        case "/rest/v1/rpc/current_user_organizations": {
          return Response.json([{ tenant_id: TA, name: "Alpha Mission" }]);
        }

        default: {
          throw new Error(`unexpected request ${url.pathname}`);
        }
      }
    }

    const session = authSessionOf(
      createClient<Database>(
        "https://example.supabase.co",
        "unit-test-public-key",
        {
          auth: { autoRefreshToken: false, persistSession: false },
          global: { fetch: endpoint },
        },
      ),
    );

    return { session, sent };
  }

  it("reads the person's profile by user_id as the one row of profiles", async () => {
    const { session, sent } = generatedSession();

    await expect(session.readProfile(USER)).resolves.toMatchObject({
      data: { id: "profile-one" },
      error: null,
    });

    const [request] = sent;
    const url = new URL(request?.href ?? "https://example.supabase.co");

    expect(sent).toHaveLength(1);
    expect(request?.method).toBe("GET");
    expect(url.pathname).toBe("/rest/v1/profiles");
    expect(url.searchParams.get("select")).toBe("id");
    expect(url.searchParams.get("user_id")).toBe(`eq.${USER}`);
  });

  it("answers a person with no profile row with the provider's error and no row", async () => {
    const { session } = generatedSession();

    await expect(
      session.readProfile("00000000-0000-4000-8000-0000000000ff"),
    ).resolves.toMatchObject({ data: null, error: { code: "PGRST116" } });
  });

  it("reads the assignments and the organization names through their RPCs", async () => {
    const { session, sent } = generatedSession();

    await expect(session.assignments.listActiveAssignments()).resolves.toEqual([
      donor,
    ]);
    await expect(session.readOrganizationNames()).resolves.toEqual(
      new Map([[TA, "Alpha Mission"]]),
    );
    expect(
      sent.map(({ method, href }) => [method, new URL(href).pathname]),
    ).toEqual([
      ["POST", "/rest/v1/rpc/current_user_assignments"],
      ["POST", "/rest/v1/rpc/current_user_organizations"],
    ]);
  });

  it("asks the database for the caller's own mailbox", async () => {
    const { session, sent } = generatedSession();
    await expect(session.readOwnMailbox?.()).resolves.toMatchObject({
      data: "donor@example.test",
      error: null,
    });
    expect(
      sent.map(({ method, href }) => [method, new URL(href).pathname]),
    ).toEqual([["POST", "/rest/v1/rpc/own_login_mailbox"]]);
  });

  it("reads the user of a bearer token from the auth API with that token", async () => {
    const { session, sent } = generatedSession();

    const answer = await session.getUser("unit-test-token");

    expect(answer.error).toBeNull();
    expect(answer.data.user).toMatchObject({
      id: USER,
      email: "donor@example.test",
    });
    expect(sent).toEqual([
      {
        method: "GET",
        href: "https://example.supabase.co/auth/v1/user",
        authorization: "Bearer unit-test-token",
      },
    ]);
  });
});
