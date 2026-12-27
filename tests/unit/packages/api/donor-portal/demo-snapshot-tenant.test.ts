import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "@asym/auth/e2e-auth";
import { getAuthContext } from "@asym/auth/context";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/model";
import {
  createDonorPortalGetHandler,
  GET as deployedGET,
} from "../../../../../packages/api/src/donor-portal";

const buildSpy = vi.fn(buildDonorPortalSnapshot);
const GET = createDonorPortalGetHandler(buildSpy);

const T = "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a";
const PROFILE = "11111111-1111-1111-1111-111111111111";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000e2e00";

function donorContext(userId: string) {
  return {
    isAuthenticated: true,
    userId,
    email: null,
    tenantId: T,
    role: "donor",
    profileId: PROFILE,
    memberships: [
      {
        tenantId: T,
        role: "donor",
        staffRole: null,
        isActive: true,
        isTenantAdmin: false,
      },
    ],
    assignment: {
      assignmentId: ASSIGNMENT,
      userId,
      tenantId: T,
      revision: "e2e-bypass",
      membershipRole: "donor",
      staffRole: null,
      isTenantAdmin: false,
    },
    assignmentDenial: null,
  };
}

const transport = vi.fn<typeof fetch>(async () => {
  throw new Error("A demo session must not consult a service");
});

const originalBypass = process.env.E2E_AUTH_BYPASS;

beforeEach(() => {
  process.env.E2E_AUTH_BYPASS = "true";
  buildSpy.mockClear();
  vi.stubGlobal("fetch", transport);
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (originalBypass === undefined) {
    delete process.env.E2E_AUTH_BYPASS;
  } else {
    process.env.E2E_AUTH_BYPASS = originalBypass;
  }

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});

async function request(userId: string) {
  const value = await createE2EAuthCookieValue({
    userId,
    profileId: PROFILE,
    tenantId: T,
    role: "donor",
    memberships: [
      {
        id: ASSIGNMENT,
        tenantId: T,
        role: "donor",
        staffRole: null,
        isTenantAdmin: false,
      },
    ],
  });

  return new NextRequest("http://localhost:3000/api/donor/portal", {
    headers: { cookie: `${E2E_AUTH_COOKIE_NAMES.donor}=${value}` },
  });
}

describe("AL-2676: the demo donor portal snapshot takes the bypass session's organization", () => {
  it("builds the fixture donor row in the synthetic context's tenant, not the seed's", async () => {
    const req = await request("e2e-donor-user");
    await expect(getAuthContext(req)).resolves.toMatchObject(
      donorContext("e2e-donor-user"),
    );
    const response = await GET(req);

    expect(response.status).toBe(200);
    const deployed = await deployedGET(await request("e2e-donor-user"));
    expect(deployed.status).toBe(200);
    await expect(deployed.json()).resolves.toEqual(
      await response.clone().json(),
    );
    expect(buildSpy).toHaveBeenCalledOnce();
    expect(buildSpy.mock.calls[0]?.[0].donor.tenant_id).toBe(T);
    const body: unknown = await response.json();
    expect(body).toHaveProperty("portal.donor", expect.any(Object));
    expect(body).not.toHaveProperty("portal.donor.tenantId");
    expect(body).not.toHaveProperty("portal.donor.tenant_id");
  });

  it("keeps offline gifts readable when a tab only understands the original payment sources", async () => {
    const read = createDonorPortalGetHandler((input) =>
      buildDonorPortalSnapshot({
        ...input,
        pledges: input.pledges.map((gift) => ({
          ...gift,
          stripe_subscription_id: null,
        })),
      }),
    );

    const req = await request("e2e-donor-user");
    const older = await read(req);
    await expect(older.json()).resolves.toMatchObject({
      portal: {
        recurringGifts: [{ paymentMethodLabel: "Visa ending in 4242" }],
        paymentMethods: [
          { source: "donation_history" },
          { source: "donation_history" },
        ],
      },
    });

    req.headers.set("x-asym-pledge-methods", "1");
    const current = await read(req);
    await expect(current.json()).resolves.toHaveProperty(
      "portal.paymentMethods.0.source",
      "pledge",
    );
  });

  it("guard: without a Supabase session a context that is not synthetic answers 401 SESSION_REQUIRED", async () => {
    const req = await request("real-donor-user");
    await expect(getAuthContext(req)).resolves.toMatchObject(
      donorContext("real-donor-user"),
    );
    const response = await GET(req);

    expect(response.status).toBe(401);
    expect((await deployedGET(await request("real-donor-user"))).status).toBe(
      401,
    );
    expect(buildSpy).not.toHaveBeenCalled();
  });
});
