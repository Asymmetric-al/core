// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * AL-2671 N6 PR 1, invariant 3 (check correction 2): `useAuth`'s person and
 * profile come from Core's session route, and its auth state only from that
 * route and the tab signal. No page script makes the provider's browser
 * client to read a session, a profile or to sign out.
 */

const h = vi.hoisted(() => ({
  ownApiFetch: vi.fn(),
  createBrowserClient: vi.fn(() => {
    throw new Error("the browser's data client was made");
  }),
}));

vi.mock("@asym/database/own-api", () => ({ ownApiFetch: h.ownApiFetch }));
vi.mock("@asym/database/supabase", () => ({
  createBrowserClient: h.createBrowserClient,
}));

const PERSON_A = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "ada@example.test",
};
const PERSON_B = {
  id: "9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f",
  email: "bea@example.test",
};
const PROFILE_A = { user_id: PERSON_A.id, first_name: "Ada" };
const PROFILE_B = { user_id: PERSON_B.id, first_name: "Bea" };

async function signal(userId: string | null) {
  document.cookie = "asym-session=; max-age=0; path=/";
  if (userId === null) return;
  const { sessionSignalOf } =
    await import("../../../packages/database/session-cookie");
  document.cookie = `asym-session=${sessionSignalOf(userId)}; path=/`;
}

function answer(person: typeof PERSON_A | null, profile: unknown) {
  h.ownApiFetch.mockImplementation(async () =>
    Response.json({ user: person, profile: person ? profile : null }),
  );
}

beforeEach(() => {
  vi.resetModules();
  h.ownApiFetch.mockReset();
  h.createBrowserClient.mockClear();
});

afterEach(async () => {
  await signal(null);
});

describe("AL-2671 N6 PR 1, invariant 3: the person and the profile come from Core", () => {
  it("loads the person and the profile from Core's session route, and never makes the browser's data client", async () => {
    await signal(PERSON_A.id);
    answer(PERSON_A, PROFILE_A);
    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");
    const states: unknown[] = [];
    const stop = subscribeToClientAuthState((state) => states.push(state));
    await vi.waitFor(() =>
      expect(states.at(-1)).toEqual({
        user: PERSON_A,
        profile: PROFILE_A,
        loading: false,
      }),
    );
    expect(h.ownApiFetch).toHaveBeenCalledWith("/api/auth/session?profile=1", {
      method: "GET",
    });
    expect(h.createBrowserClient).not.toHaveBeenCalled();
    stop();
  });

  it("asks the route for no profile when the caller needs none", async () => {
    answer(PERSON_A, PROFILE_A);
    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");
    const states: Array<{ user: unknown; profile: unknown }> = [];
    const stop = subscribeToClientAuthState((state) => states.push(state), {
      includeProfile: false,
    });
    await vi.waitFor(() => expect(states.at(-1)?.user).toEqual(PERSON_A));
    expect(states.at(-1)?.profile).toBeNull();
    expect(h.ownApiFetch).toHaveBeenCalledWith("/api/auth/session", {
      method: "GET",
    });
    stop();
  });
});

describe("AL-2671 N6 PR 1, invariant 3: the auth state follows the route and the tab signal only", () => {
  it("another tab's sign-in rewrites the signal, and returning to the tab reloads the person from the route; an unchanged signal asks nothing", async () => {
    await signal(PERSON_A.id);
    answer(PERSON_A, PROFILE_A);
    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");
    const states: Array<{ user: unknown; profile: unknown }> = [];
    const stop = subscribeToClientAuthState((state) => states.push(state));
    await vi.waitFor(() => expect(states.at(-1)?.user).toEqual(PERSON_A));

    window.dispatchEvent(new Event("focus"));
    expect(h.ownApiFetch).toHaveBeenCalledTimes(1);

    await signal(PERSON_B.id);
    answer(PERSON_B, PROFILE_B);
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() =>
      expect(states.at(-1)).toEqual({
        user: PERSON_B,
        profile: PROFILE_B,
        loading: false,
      }),
    );

    await signal(null);
    answer(null, null);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(states.at(-1)?.user).toBeNull());
    expect(h.createBrowserClient).not.toHaveBeenCalled();
    stop();
  });

  it("signing out asks only the server, makes no provider call in the browser, and goes to sign-in", async () => {
    const { signOutClientSession } =
      await import("../../../packages/auth/client-session");
    const redirect = vi.fn();
    const result = await signOutClientSession({
      signOutOnServer: async () => ({ ok: true }),
      redirect,
      logger: { warn: vi.fn() },
    });
    expect(result).toEqual({ ok: true, redirected: true });
    expect(redirect).toHaveBeenCalledWith("/login");
    expect(h.createBrowserClient).not.toHaveBeenCalled();
  });
});
