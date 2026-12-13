import { beforeEach, describe, expect, it, vi } from "vitest";

const { createRequestSessionClientMock, getAuthContextMock, requireRoleMock } =
  vi.hoisted(() => ({
    createRequestSessionClientMock: vi.fn(),
    getAuthContextMock: vi.fn(),
    requireRoleMock: vi.fn(),
  }));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    createRequestSessionClient: createRequestSessionClientMock,
  }),
);

vi.mock("@asym/auth/context", () => ({
  getAuthContext: getAuthContextMock,
  requestScopeOf: (ctx: {
    tenantId?: string;
    assignment?: { assignmentId?: string };
  }) =>
    ctx.tenantId
      ? {
          tenantId: ctx.tenantId,
          assignmentId: ctx.assignment?.assignmentId ?? "assignment-1",
        }
      : null,
  requireAuth: vi.fn(),
  requireRole: requireRoleMock,
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
}));

import {
  GET as getDonorPortal,
  PATCH as patchDonorPortal,
} from "../../../../../packages/api/src/donor-portal";

type QueryResult<T> = {
  data: T | null;
  error: { code?: string; message: string } | null;
};

function createQueryMock<T>(result: QueryResult<T>) {
  const query: {
    select: ReturnType<typeof vi.fn>;
    eq: ReturnType<typeof vi.fn>;
    gte: ReturnType<typeof vi.fn>;
    lt: ReturnType<typeof vi.fn>;
    order: ReturnType<typeof vi.fn>;
    range: ReturnType<typeof vi.fn>;
    limit: ReturnType<typeof vi.fn>;
    single: ReturnType<typeof vi.fn>;
    maybeSingle: ReturnType<typeof vi.fn>;
    then?: PromiseLike<QueryResult<T>>["then"];
  } = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    gte: vi.fn(() => query),
    lt: vi.fn(() => query),
    order: vi.fn(() => query),
    range: vi.fn((from: number, to: number) =>
      Promise.resolve({
        ...result,
        data: Array.isArray(result.data)
          ? result.data.slice(from, to + 1)
          : result.data,
      }),
    ),
    limit: vi.fn(() => query),
    single: vi.fn(() => Promise.resolve(result)),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
  };

  query.then = (onFulfilled, onRejected) =>
    Promise.resolve(result).then(onFulfilled, onRejected);

  return query;
}

function createUpdateMock<T>(result: QueryResult<T>) {
  const query: {
    update: ReturnType<typeof vi.fn>;
    eq: ReturnType<typeof vi.fn>;
    then?: PromiseLike<QueryResult<T>>["then"];
  } = {
    update: vi.fn(() => query),
    eq: vi.fn(() => query),
  };

  query.then = (onFulfilled, onRejected) =>
    Promise.resolve(result).then(onFulfilled, onRejected);

  return query;
}

function request(path = "/api/donor/portal") {
  return new Request(`https://donor.example.test${path}`, {
    headers: { authorization: "Bearer test-token" },
  }) as never;
}

describe("donor portal auth and ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireRoleMock.mockImplementation(() => undefined);
    createRequestSessionClientMock.mockResolvedValue({
      from: vi.fn(),
      rpc: vi.fn(),
    });
    getAuthContextMock.mockResolvedValue({
      isAuthenticated: true,
      userId: "user-1",
      tenantId: "tenant-1",
      role: "donor",
      memberships: [],
      profileId: "profile-1",
      email: "donor@example.com",
    });
  });

  it("requires the donor role for the donor portal route", async () => {
    requireRoleMock.mockImplementation(() => {
      throw new Error("Forbidden: requires donor role");
    });

    const response = await getDonorPortal(request());

    expect(response.status).toBe(403);
    expect(requireRoleMock).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "profile-1" }),
      ["donor"],
    );
  });

  it("returns the deterministic E2E donor portal snapshot when E2E bypass is active for synthetic e2e user", async () => {
    const originalBypass = process.env.E2E_AUTH_BYPASS;
    process.env.E2E_AUTH_BYPASS = "true";
    getAuthContextMock.mockResolvedValue({
      isAuthenticated: true,
      userId: "e2e-donor-user",
      tenantId: "00000000-0000-0000-0000-000000000001",
      role: "donor",
      memberships: [],
      profileId: "11111111-1111-1111-1111-111111111111",
      email: null,
    });
    requireRoleMock.mockImplementation(() => undefined);

    try {
      const response = await getDonorPortal(request());

      const payload = (await response.json()) as {
        portal?: {
          profile?: { id: string; displayName: string };
          donations?: unknown[];
          recurringGifts?: unknown[];
        };
      };

      expect(response.status).toBe(200);
      expect(payload.portal?.profile).toMatchObject({
        id: "11111111-1111-1111-1111-111111111111",
        displayName: "Jordan Hale",
      });
      expect(payload.portal?.donations?.length).toBeGreaterThan(0);
      expect(payload.portal?.recurringGifts?.length).toBeGreaterThan(0);
    } finally {
      process.env.E2E_AUTH_BYPASS = originalBypass;
    }
  });

  it("returns a generic donor profile update error without exposing backend details (D-18, AL-2678 WP5 rest: the donor is read through the caller's account link and its Party, as a list of at most two)", async () => {
    const profileLookup = createQueryMock({
      data: { id: "profile-1", user_id: "user-1", tenant_id: "tenant-1" },
      error: null,
    });

    const linkLookup = createQueryMock({
      data: { party_id: "party-1" },
      error: null,
    });

    const donorLookup = createQueryMock({
      data: [{ id: "donor-1", tenant_id: "tenant-1" }],
      error: null,
    });

    const profileQueries = [profileLookup];
    const donorQueries = [donorLookup];

    const supabase = {
      from: vi.fn((table: string) => {
        if (table === "profiles") {
          return profileQueries.shift();
        }

        if (table === "account_links") {
          return linkLookup;
        }

        if (table === "donors") {
          return donorQueries.shift();
        }

        throw new Error(`Unexpected table ${table}`);
      }),
      rpc: vi.fn(async (fn: string) => {
        if (fn === "update_donor_portal_profile") {
          return {
            data: null,
            error: {
              message: "duplicate key value violates private constraint",
            },
          };
        }

        throw new Error(`Unexpected rpc ${fn}`);
      }),
    };

    createRequestSessionClientMock.mockResolvedValue(supabase);

    const response = await patchDonorPortal(
      new Request("https://donor.example.test/api/donor/portal", {
        body: JSON.stringify({ firstName: "Ada" }),
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer test-token",
        },
        method: "PATCH",
      }) as never,
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: "Unable to update donor profile.",
      requestId: expect.any(String),
    });
  });
});
