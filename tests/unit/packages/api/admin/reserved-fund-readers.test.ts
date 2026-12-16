import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import {
  FEE_COVER,
  ORG_GENERAL,
  TENANT,
  createCallerClient,
  givingTables,
} from "./organization-funds-fixture";
import { GET as fundDirectory } from "../../../../../packages/api/src/admin/fund-directory";
import { GET as fundGifts } from "../../../../../packages/api/src/admin/funds/gifts";
import { GET as organizationFunds } from "../../../../../packages/api/src/admin/funds/index";
import { GET as fundSummary } from "../../../../../packages/api/src/admin/funds/summary";
import type * as RequestSessionClientModule from "../../../../../packages/api/src/shared/request-session-client";
import type { AuthContext } from "@asym/auth/context";
import type * as AuthContextModule from "@asym/auth/context";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  createRequestSessionClient: vi.fn(),
  createAdmin: vi.fn(() => {
    throw new Error("a fund reader used the service key");
  }),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthContextModule>()),
  getAuthContext: mocks.getAuthContext,
}));

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fund-reader-fixture");
});

afterAll(() => vi.unstubAllEnvs());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Fund lists must stay on the caller session. Refuse service-client construction before a privileged fund query can start.
vi.mock("@supabase/supabase-js", () => ({
  createClient: mocks.createAdmin,
}));

afterEach(() => {
  if (mocks.createAdmin.mock.calls.length > 0) {
    throw new Error("A fund reader requested the service client");
  }
});

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<typeof RequestSessionClientModule>()),
    createRequestSessionClient: mocks.createRequestSessionClient,
  }),
);

const ASSIGNMENT = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-0000000000b1";

function tenantAdministrator(): AuthContext {
  return {
    userId: USER,
    email: "administrator@example.test",
    tenantId: TENANT,
    role: "admin",
    assignment: {
      assignmentId: ASSIGNMENT,
      tenantId: TENANT,
      userId: USER,
      membershipRole: "staff",
      staffRole: "finance",
      isTenantAdmin: true,
      revision: "1",
    },
    memberships: [
      {
        tenantId: TENANT,
        role: "staff",
        staffRole: "finance",
        isActive: true,
        isTenantAdmin: true,
      },
    ],
    profileId: "00000000-0000-4000-8000-0000000000c1",
    isAuthenticated: true,
  };
}

function get(path: string) {
  return new NextRequest(`https://admin.example.test${path}`, {
    method: "GET",
    headers: { cookie: "__Host-sb-127-auth-token=test-session" },
  });
}

async function fundIds(response: Response): Promise<string[]> {
  expect(response.status).toBe(200);

  const body = z
    .object({ funds: z.array(z.object({ id: z.string() })) })
    .parse(await response.json());

  return body.funds.map((fund) => fund.id);
}

describe("the reserved fee-cover fund is in no fund list or picker (PLAN:940; AL-2671 T-A8)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthContext.mockResolvedValue(tenantAdministrator());
    mocks.createRequestSessionClient.mockResolvedValue(
      createCallerClient(givingTables()),
    );
  });

  it("the fixture holds the reserved fund in the caller's organization, shaped as the database requires", () => {
    const reserved = givingTables().funds.find((fund) => fund.id === FEE_COVER);

    expect(reserved).toMatchObject({
      tenant_id: TENANT,
      fund_kind: "system",
      system_purpose: "fee_cover",
      public_visibility: "hidden",
      is_active: true,
    });
  });

  it("the admin fund directory (pickers) lists every other fund and not the reserved one", async () => {
    const ids = await fundIds(await fundDirectory(get("/api/admin/funds")));
    expect(ids).toContain(ORG_GENERAL);
    expect(ids).not.toContain(FEE_COVER);
  });

  it("the organization-funds list leaves the reserved fund out", async () => {
    const ids = await fundIds(
      await organizationFunds(get("/api/admin/organization-funds")),
    );

    expect(ids).toContain(ORG_GENERAL);
    expect(ids).not.toContain(FEE_COVER);
  });

  it("the organization-funds summary leaves the reserved fund out", async () => {
    const ids = await fundIds(
      await fundSummary(get("/api/admin/organization-funds/summary")),
    );

    expect(ids).toContain(ORG_GENERAL);
    expect(ids).not.toContain(FEE_COVER);
  });

  it("the organization-fund gift set answers 404 for the reserved fund and lists no gift", async () => {
    const reserved = await fundGifts(
      get(`/api/admin/organization-funds/gifts?fundId=${FEE_COVER}`),
    );

    expect(reserved.status).toBe(404);
    await expect(reserved.json()).resolves.not.toHaveProperty("donationIds");

    const general = await fundGifts(
      get(`/api/admin/organization-funds/gifts?fundId=${ORG_GENERAL}`),
    );

    expect(general.status).toBe(200);
  });
});
