import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  authorizeEveAdminRouteRequest,
  EveRouteAuthError,
} from "../../../../packages/api/src/eve/session-ownership/route-auth";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const USER = "00000000-0000-4000-8000-0000000000a1";
const TA = "00000000-0000-4000-8000-00000000000a";
const TB = "00000000-0000-4000-8000-00000000000b";
const NOT_THEIRS = "00000000-0000-4000-8000-0000000000ff";

let next = 0x2_00;

type StaffRow = {
  id: string;
  user_id: string;
  tenant_id: string;
  role: "staff";
  staff_role: string;
  is_tenant_admin: boolean;
  updated_at: string;
};

function row(
  tenant: string,
  staffRole: string,
  isTenantAdmin = false,
): StaffRow {
  next += 1;

  return {
    id: `00000000-0000-4000-8000-${next.toString(16).padStart(12, "0")}`,
    user_id: USER,
    tenant_id: tenant,
    role: "staff",
    staff_role: staffRole,
    is_tenant_admin: isTenantAdmin,
    updated_at: "2026-11-24T09:00:00.000000+00:00",
  };
}

const mocks = vi.hoisted(() => ({
  getUser: vi.fn<
    (token: string) => Promise<{
      data: { user: { id: string; email: string } };
      error: null;
    }>
  >(),
  profile: vi.fn<() => Promise<{ data: { id: string }; error: null }>>(),
  rpc: vi.fn<
    (fn: string, args?: unknown) => Promise<{ data: StaffRow[]; error: null }>
  >(),
  operator: true,
}));

const transportErrors: unknown[] = [];

beforeEach(() => {
  stubSupabasePublicEnv("https://example.supabase.co", "unit-test-public-key");
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const token = request.headers.get("authorization");

        for (const header of ["content-profile", "accept-profile"]) {
          const schema = request.headers.get(header);

          if (schema !== null && schema !== "public") {
            throw new Error("Unexpected Eve schema");
          }
        }

        if (
          url.origin !== "https://example.supabase.co" ||
          (token !== "Bearer cookie-access-token" &&
            token !== "Bearer bearer-access-token")
        ) {
          throw new Error("Unexpected Eve session");
        }

        if (request.method === "GET" && url.pathname === "/auth/v1/user") {
          const answer = await mocks.getUser(token.slice("Bearer ".length));

          return Response.json(answer.data.user);
        }

        if (
          request.method === "GET" &&
          url.pathname === "/rest/v1/profiles" &&
          url.searchParams.get("user_id") === `eq.${USER}` &&
          url.searchParams.get("select") === "id"
        ) {
          const answer = await mocks.profile();

          return Response.json(answer.data);
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/platform_operator_session"
        ) {
          return mocks.operator
            ? Response.json({ operator_id: USER })
            : Response.json(
                { code: "42501", message: "refused" },
                { status: 403 },
              );
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/current_user_assignments"
        ) {
          const answer = await mocks.rpc("current_user_assignments");

          return Response.json(answer.data);
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/check_staff_session"
        ) {
          return Response.json({
            state: "active",
            user_id: USER,
            session_id: "session",
            proof: null,
          });
        }

        throw new Error(
          `Unexpected Eve session request: ${request.method} ${url.pathname}`,
        );
      } catch (error) {
        transportErrors.push(error);
        throw error;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  if (transportErrors.length > 0) {
    throw new AggregateError(
      transportErrors.splice(0),
      "Unexpected Eve session transport",
    );
  }
});

function sessionRequest(scope: Record<string, string> = {}): Request {
  const session = Buffer.from(
    JSON.stringify({
      access_token: "cookie-access-token",
      refresh_token: "refresh-fixture",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      token_type: "bearer",
      user: { id: USER, email: "owner@example.test" },
    }),
  ).toString("base64url");

  return new Request("https://admin.example.test/eve/v1/session", {
    method: "POST",
    headers: {
      cookie: `sb-example-auth-token=cookie-session; __Host-sb-example-auth-token=base64-${session}`,
      "content-type": "application/json",
      ...scope,
    },
  });
}

async function refusal(request: Request) {
  const error = await authorizeEveAdminRouteRequest(request)
    .then(() => null)
    .catch((error_: unknown) => error_);

  assert.instanceOf(error, EveRouteAuthError);

  return {
    reason: error.reason,
    status: error.status,
  };
}

describe("an Eve admin session for a person with two staff rows in one organization", () => {
  const development = row(TA, "development", true);
  const memberCare = row(TA, "member_care");
  const elsewhere = row(TB, "development", true);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.operator = true;
    mocks.getUser.mockResolvedValue({
      data: { user: { id: USER, email: "owner@example.test" } },
      error: null,
    });
    mocks.profile.mockResolvedValue({
      data: { id: "profile-one" },
      error: null,
    });
    mocks.rpc.mockResolvedValue({
      data: [development, memberCare],
      error: null,
    });
  });

  it("is refused when the request names no row", async () => {
    await expect(refusal(sessionRequest())).resolves.toEqual({
      reason: "unauthenticated",
      status: 401,
    });
    expect(mocks.getUser).toHaveBeenCalledWith("cookie-access-token");
  });

  it("is the administrator's when the request names the administrator row and its organization", async () => {
    const identity = await authorizeEveAdminRouteRequest(
      sessionRequest({
        "x-asym-tenant": TA,
        "x-asym-assignment": development.id,
      }),
    );

    expect(identity).toMatchObject({
      actorId: USER,
      actorIsTenantAdmin: true,
      actorMembershipRoles: ["staff"],
      identityMode: "admin",
      tenantId: TA,
    });
  });

  it("is refused under the administrator row when the cookie session is not a verified platform operator's (AL-2910 fix round H6)", async () => {
    mocks.operator = false;
    await expect(
      refusal(
        sessionRequest({
          "x-asym-tenant": TA,
          "x-asym-assignment": development.id,
        }),
      ),
    ).resolves.toEqual({ reason: "not_operator", status: 403 });
  });

  it("is refused as forbidden under the member care row", async () => {
    await expect(
      refusal(
        sessionRequest({
          "x-asym-tenant": TA,
          "x-asym-assignment": memberCare.id,
        }),
      ),
    ).resolves.toEqual({ reason: "forbidden", status: 403 });
  });

  it("is refused when the request names a row the person does not hold", async () => {
    await expect(
      refusal(
        sessionRequest({
          "x-asym-tenant": TA,
          "x-asym-assignment": NOT_THEIRS,
        }),
      ),
    ).resolves.toEqual({ reason: "unauthenticated", status: 401 });
  });

  it("is refused when the named row belongs to another organization than the one named", async () => {
    mocks.rpc.mockResolvedValue({
      data: [development, memberCare, elsewhere],
      error: null,
    });

    await expect(
      refusal(
        sessionRequest({
          "x-asym-tenant": TA,
          "x-asym-assignment": elsewhere.id,
        }),
      ),
    ).resolves.toEqual({ reason: "unauthenticated", status: 401 });
  });

  it("carries the named row through a bearer request too", async () => {
    const identity = await authorizeEveAdminRouteRequest(
      new Request("https://admin.example.test/eve/v1/session", {
        method: "POST",
        headers: {
          authorization: "Bearer bearer-access-token",
          "x-asym-tenant": TA,
          "x-asym-assignment": development.id,
        },
      }),
    );

    expect(identity.tenantId).toBe(TA);
    expect(mocks.getUser).toHaveBeenCalledWith("bearer-access-token");
  });
});

describe("an Eve admin session for a person with one staff row", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.operator = true;
    mocks.getUser.mockResolvedValue({
      data: { user: { id: USER, email: "admin@example.test" } },
      error: null,
    });
    mocks.profile.mockResolvedValue({
      data: { id: "profile-one" },
      error: null,
    });
    mocks.rpc.mockResolvedValue({
      data: [row(TA, "development", true)],
      error: null,
    });
  });

  it("is the administrator's with no row named, as before", async () => {
    const identity = await authorizeEveAdminRouteRequest(sessionRequest());

    expect(identity).toMatchObject({
      actorIsTenantAdmin: true,
      identityMode: "admin",
      tenantId: TA,
    });
  });
});
