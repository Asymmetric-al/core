import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * AL-2671 N6 PR 1, invariant 3 (check correction 2): the profile `useAuth`
 * shows is read on the server, on the request's own session under the scope
 * the resolver selected, and answered by Core's session route.
 */

const USER = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "ada@example.test",
};
const PROFILE = { user_id: USER.id, first_name: "Ada" };
const SCOPE = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  assignmentId: "22222222-2222-4222-8222-222222222222",
};

const h = vi.hoisted(() => ({
  user: null as unknown,
  context: vi.fn(),
  scopeOf: vi.fn(),
  sessionClient: vi.fn(),
  eq: vi.fn(),
  select: vi.fn(),
  from: vi.fn(),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: h.user }, error: null }),
    },
  }),
}));
vi.mock("@asym/auth/context", () => ({
  getAuthContext: h.context,
  requestScopeOf: h.scopeOf,
}));
vi.mock("../../../packages/api/src/shared/request-session-client", () => ({
  createRequestSessionClient: h.sessionClient,
}));

import { GET } from "../../../packages/api/src/auth/session";

beforeEach(() => {
  h.user = USER;
  h.context.mockReset().mockResolvedValue({
    isAuthenticated: true,
    userId: USER.id,
  });
  h.scopeOf.mockReset().mockReturnValue(SCOPE);
  h.eq.mockReset().mockReturnValue({
    maybeSingle: async () => ({ data: PROFILE, error: null }),
  });
  h.select.mockReset().mockReturnValue({ eq: h.eq });
  h.from.mockReset().mockReturnValue({ select: h.select });
  h.sessionClient.mockReset().mockResolvedValue({ from: h.from });
});

const ask = (query = "") =>
  GET(new Request(`http://localhost:3000/api/auth/session${query}`));

describe("AL-2671 N6 PR 1, invariant 3: Core's session route answers the profile", () => {
  it("answers the person and the profile, read on the request's own session under the resolved scope, never cached", async () => {
    const response = await ask("?profile=1");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: USER, profile: PROFILE });
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    expect(h.sessionClient).toHaveBeenCalledWith(expect.any(Request), SCOPE);
    expect(h.from).toHaveBeenCalledWith("profiles");
    expect(h.eq).toHaveBeenCalledWith("user_id", USER.id);
  });

  it("reads no profile unless asked, and none for a signed-out request", async () => {
    expect(await (await ask()).json()).toEqual({ user: USER });
    h.user = null;
    expect(await (await ask("?profile=1")).json()).toEqual({
      user: null,
      profile: null,
    });
    expect(h.sessionClient).not.toHaveBeenCalled();
  });

  it("answers no profile, and still the person, when the profile read fails", async () => {
    h.eq.mockReturnValue({
      maybeSingle: async () => ({ data: null, error: { code: "42501" } }),
    });
    expect(await (await ask("?profile=1")).json()).toEqual({
      user: USER,
      profile: null,
    });
  });
});
