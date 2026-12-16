import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../../../packages/api/src/auth/session";

const USER = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "ada@example.test",
};

const PROFILE = {
  id: "p-1",
  user_id: USER.id,
  email: USER.email,
  first_name: "Ada",
  last_name: "Lovelace",
  display_name: null,
  avatar_url: null,
};

type SessionState = {
  user: typeof USER | null;
  clientScopes: Parameters<
    typeof import("../../../packages/database/supabase/server").createClient
  >[0][];
};

const h = vi.hoisted(() => {
  const state: SessionState = {
    user: null,
    clientScopes: [],
  };

  return {
    ...state,
    context: vi.fn(),
    sessionClient: vi.fn(),
    eq: vi.fn(),
    select: vi.fn(),
    from: vi.fn(),
  };
});

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async (scope: SessionState["clientScopes"][number]) => {
    h.clientScopes.push(scope);

    return {
      auth: {
        getUser: async () => ({ data: { user: h.user }, error: null }),
      },
      from: h.from,
    };
  },
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: h.context,
  requestScopeOf: () => null,
}));

vi.mock("../../../packages/api/src/shared/request-session-client", () => ({
  createRequestSessionClient: h.sessionClient,
}));

beforeEach(() => {
  h.user = USER;
  h.clientScopes = [];
  h.context.mockReset().mockResolvedValue({
    isAuthenticated: true,
    userId: USER.id,
  });
  h.eq.mockReset().mockReturnValue({
    maybeSingle: async () => ({ data: PROFILE, error: null }),
  });
  h.select.mockReset().mockReturnValue({ eq: h.eq });
  h.from.mockReset().mockReturnValue({ select: h.select });
  h.sessionClient.mockReset();
});

const ask = (query = "") =>
  GET(new Request(`http://localhost:3000/api/auth/session${query}`));

describe("AL-2671 N6 PR 1, invariant 3: Core's session route answers the profile", () => {
  it("answers the person and the profile, the own row read on the session that verified the person, with no tenant scope, never cached", async () => {
    const response = await ask("?profile=1");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      user: USER,
      profile: PROFILE,
    });
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    expect(h.clientScopes).toEqual([null]);
    expect(h.sessionClient).not.toHaveBeenCalled();
    expect(h.from).toHaveBeenCalledWith("profiles");
    expect(h.eq).toHaveBeenCalledWith("user_id", USER.id);
  });

  it("answers the own profile to a stale tab whose scope the resolver refuses, so its page still sends its reads and shows their refusal", async () => {
    h.context.mockRejectedValue(new Error("ambiguous scope"));
    await expect((await ask("?profile=1")).json()).resolves.toEqual({
      user: USER,
      profile: PROFILE,
    });
  });

  it("reads no profile unless asked, and none for a signed-out request", async () => {
    await expect((await ask()).json()).resolves.toEqual({ user: USER });
    h.user = null;
    await expect((await ask("?profile=1")).json()).resolves.toEqual({
      user: null,
      profile: null,
    });
    expect(h.from).not.toHaveBeenCalled();
  });

  it("answers no profile, and still the person, when the profile read fails", async () => {
    h.eq.mockReturnValue({
      maybeSingle: async () => ({ data: null, error: { code: "42501" } }),
    });
    await expect((await ask("?profile=1")).json()).resolves.toEqual({
      user: USER,
      profile: null,
    });
  });
});
