import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  bearer: vi.fn(),
  auth: vi.fn(),
}));

vi.mock("../../../../packages/auth/staff-bearer-session", () => ({
  readBearerStaffSession: h.bearer,
}));
vi.mock("@asym/auth/context", () => ({ getAuthContext: h.auth }));
vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "https://project.supabase.co",
    key: "public-key",
  }),
}));

import {
  authorizeEveAdminRouteRequest,
  EveRouteAuthError,
} from "../../../../packages/api/src/eve/session-ownership/route-auth";

const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const TENANT_B = "00000000-0000-4000-8000-0000000000b1";

const staffAndDonor = {
  userId: "user",
  email: "admin@hope-missions.org",
  tenantId: TENANT_A,
  role: "admin",
  memberships: [
    {
      isActive: true,
      isTenantAdmin: true,
      role: "staff",
      staffRole: "development",
      tenantId: TENANT_A,
    },
    {
      isActive: true,
      isTenantAdmin: false,
      role: "donor",
      staffRole: null,
      tenantId: TENANT_B,
    },
  ],
  profileId: "profile",
  isAuthenticated: true,
};

function assistant(headers: Record<string, string>) {
  return new Request("https://eve.test/eve/v1/session", {
    method: "POST",
    headers,
  });
}

describe("the assistant's own session check (AL-2671 N5 part 2 PR 1b, test 10)", () => {
  beforeEach(() => {
    h.bearer.mockReset();
    h.auth.mockReset().mockResolvedValue(staffAndDonor);
  });

  it("refuses with 401 a person who is also a donor once their staff session has expired, even with two spaces before the bearer token", async () => {
    h.bearer.mockResolvedValue({ state: "expired" });
    const refusal = await authorizeEveAdminRouteRequest(
      assistant({ authorization: "Bearer  fixture-token" }),
    ).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(EveRouteAuthError);
    expect((refusal as EveRouteAuthError).status).toBe(401);
    expect(h.bearer).toHaveBeenCalledWith("fixture-token", null, false);
  });

  it.each([
    ["a poll", { "x-asym-background": "1" }],
    ["a prefetch", { "sec-purpose": "prefetch" }],
    [
      "a request carrying the activity signal's headers",
      {
        origin: "https://eve.test",
        "sec-fetch-site": "same-origin",
        "x-asym-activity": "1",
      },
    ],
  ] as const)(
    "%s reads the staff session without renewing its idle time",
    async (_label, headers) => {
      h.bearer.mockResolvedValue({ state: "expired" });
      await authorizeEveAdminRouteRequest(
        assistant({ authorization: "Bearer fixture-token", ...headers }),
      ).catch(() => {});
      expect(h.bearer).toHaveBeenCalledWith("fixture-token", null, false);
    },
  );
});
