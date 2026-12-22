import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuthContextReader } from "./context";
import type {
  AuthContextPorts,
  AuthSession,
  RequestCookieJar,
} from "./context";
import {
  createRpcAssignmentReader,
  createRpcSuspendedDonorAssignmentReader,
} from "./principal/reader";
import type { Json } from "@asym/database/types";

const USER = "00000000-0000-4000-8000-0000000000a1";
const SUSPENDED = "00000000-0000-4000-8000-00000000000a";
const OTHER_SUSPENDED = "00000000-0000-4000-8000-00000000000b";

function row(tenant: string, id: string) {
  return {
    id,
    user_id: USER,
    tenant_id: tenant,
    role: "donor",
    staff_role: null,
    is_tenant_admin: false,
    updated_at: "2026-12-22T09:00:00.000000+00:00",
  };
}

const DONOR = row(SUSPENDED, "00000000-0000-4000-8000-000000000101");
const SECOND = row(OTHER_SUSPENDED, "00000000-0000-4000-8000-000000000102");

const lists = {
  current_user_assignments: [] as Json,
  current_user_suspended_donor_assignments: [DONOR] as Json,
};

const mocks = {
  getUser: vi.fn<AuthSession["getUser"]>(),
  rpc: vi.fn(
    async (
      fn:
        | "current_user_assignments"
        | "current_user_suspended_donor_assignments",
    ) => ({ data: lists[fn], error: null }),
  ),
  headers: new Map<string, string>(),
  withSuspendedReader: true,
};

function requestSession(): AuthSession {
  const client = { rpc: mocks.rpc };

  const session: AuthSession = {
    getUser: mocks.getUser,
    readProfile: async () => ({ data: { id: "profile-one" }, error: null }),
    assignments: createRpcAssignmentReader(client),
    readOrganizationNames: async () => new Map(),
  };

  if (!mocks.withSuspendedReader) {
    return session;
  }

  return {
    ...session,
    suspendedDonorAssignments: createRpcSuspendedDonorAssignmentReader(client),
  };
}

const ports: AuthContextPorts = {
  cookies: async () => ({
    getAll: () => [],
    get: () => undefined,
    set: vi.fn<RequestCookieJar["set"]>(),
  }),
  headers: async () => ({
    get: (name: string) => mocks.headers.get(name) ?? null,
  }),
  connection: async () => {},
  openSession: requestSession,
  openBearerSession: requestSession,
};

const { getAuthContext } = createAuthContextReader(ports);

const SUSPENDED_DONOR = {
  roleClass: "donor",
  tenantStatus: "suspended",
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "unit-test-public-key");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("a test reached the network")),
  );
  mocks.headers.clear();
  mocks.withSuspendedReader = true;
  lists.current_user_assignments = [];
  lists.current_user_suspended_donor_assignments = [DONOR];
  mocks.getUser.mockResolvedValue({
    data: { user: { id: USER, email: "donor@example.test" } },
    error: null,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("getAuthContext for a suspended organization's donor (AL-2671 FR-02)", () => {
  it("admits the donor's own suspended membership only through the suspended mode", async () => {
    const admitted = await getAuthContext(undefined, SUSPENDED_DONOR);

    expect(admitted).toMatchObject({
      isAuthenticated: true,
      userId: USER,
      tenantId: SUSPENDED,
      assignment: {
        assignmentId: DONOR.id,
        tenantId: SUSPENDED,
        membershipRole: "donor",
      },
    });
    expect(mocks.rpc.mock.calls).toEqual([
      ["current_user_suspended_donor_assignments"],
    ]);

    mocks.rpc.mockClear();
    const ordinary = await getAuthContext(undefined, { roleClass: "donor" });

    expect(ordinary).toMatchObject({
      isAuthenticated: false,
      tenantId: null,
      assignmentDenial: "no_assignment",
    });
    expect(mocks.rpc.mock.calls).toEqual([["current_user_assignments"]]);
  });

  it("keeps the portal's interim rule: two donor memberships are refused, named or not, and a name that is not theirs is refused", async () => {
    lists.current_user_suspended_donor_assignments = [DONOR, SECOND];

    await expect(
      getAuthContext(undefined, SUSPENDED_DONOR),
    ).resolves.toMatchObject({
      isAuthenticated: false,
      assignmentDenial: "ambiguous",
    });

    mocks.headers.set("x-asym-assignment", SECOND.id);
    await expect(
      getAuthContext(undefined, SUSPENDED_DONOR),
    ).resolves.toMatchObject({
      isAuthenticated: false,
      tenantId: null,
      assignmentDenial: "ambiguous",
    });

    lists.current_user_suspended_donor_assignments = [DONOR];
    mocks.headers.set("x-asym-assignment", DONOR.id);
    await expect(
      getAuthContext(undefined, SUSPENDED_DONOR),
    ).resolves.toMatchObject({
      isAuthenticated: true,
      tenantId: SUSPENDED,
    });

    mocks.headers.set(
      "x-asym-assignment",
      "00000000-0000-4000-8000-0000000009ff",
    );
    await expect(
      getAuthContext(undefined, SUSPENDED_DONOR),
    ).resolves.toMatchObject({
      isAuthenticated: false,
      tenantId: null,
      scopeRefused: true,
    });
  });

  it.each([
    ["staff", { roleClass: "staff", tenantStatus: "suspended" }],
    ["missionary", { roleClass: "missionary", tenantStatus: "suspended" }],
  ] as const)(
    "refuses the %s class without reading any membership",
    async (_, options) => {
      await expect(getAuthContext(undefined, options)).resolves.toMatchObject({
        isAuthenticated: false,
        tenantId: null,
      });
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );

  it("fails closed when the session offers no suspended-organization reader", async () => {
    mocks.withSuspendedReader = false;

    await expect(
      getAuthContext(undefined, SUSPENDED_DONOR),
    ).resolves.toMatchObject({
      isAuthenticated: false,
      tenantId: null,
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuses a donor whose organization is no longer suspended", async () => {
    lists.current_user_suspended_donor_assignments = [];

    await expect(
      getAuthContext(undefined, SUSPENDED_DONOR),
    ).resolves.toMatchObject({
      isAuthenticated: false,
      assignmentDenial: "no_assignment",
    });
  });
});
