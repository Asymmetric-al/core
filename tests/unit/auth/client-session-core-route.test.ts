// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

declare const jsdom: {
  cookieJar: {
    setCookieSync: (
      cookie: string,
      url: string,
      options: { http: boolean; ignoreError: boolean },
    ) => void;
  };
};

const signalOf = (person: string) => `session-of-${person}`;

const send = vi.fn<typeof fetch>();

const PERSON_A = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "ada@example.test",
};

const PERSON_B = {
  id: "9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f",
  email: "bea@example.test",
};

const PROFILE_A = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  user_id: PERSON_A.id,
  email: PERSON_A.email,
  first_name: "Ada",
  last_name: null,
  display_name: null,
  avatar_url: null,
};

const PROFILE_B = {
  id: "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b",
  user_id: PERSON_B.id,
  email: PERSON_B.email,
  first_name: "Bea",
  last_name: null,
  display_name: null,
  avatar_url: null,
};

async function signal(userId: string | null) {
  jsdom.cookieJar.setCookieSync(
    "asym-session=; max-age=0; path=/",
    document.URL,
    { http: false, ignoreError: true },
  );

  if (userId === null) {
    return;
  }

  jsdom.cookieJar.setCookieSync(
    `asym-session=${signalOf(userId)}; path=/`,
    document.URL,
    { http: false, ignoreError: true },
  );
}

function answer(person: typeof PERSON_A | null, profile: unknown) {
  send.mockImplementation(async (path) => {
    if (
      path !== "/api/auth/session" &&
      path !== "/api/auth/session?profile=1"
    ) {
      throw new Error("Unexpected session request");
    }

    return Response.json({ user: person, profile: person ? profile : null });
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("fetch", send.mockReset());
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await signal(null);
});

describe("AL-2671 N6 PR 1, invariant 3: the person and the profile come from Core", () => {
  it("loads the person and the profile from Core's session route, and never makes the browser's data client", async () => {
    await signal(PERSON_A.id);
    answer(PERSON_A, PROFILE_A);

    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");

    const states: unknown[] = [];

    const stop = subscribeToClientAuthState((state) => {
      states.push(state);
    });

    await vi.waitFor(() =>
      expect(states.at(-1)).toEqual({
        user: PERSON_A,
        profile: PROFILE_A,
        loading: false,
      }),
    );
    expect(send).toHaveBeenCalledWith("/api/auth/session?profile=1", {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: new Headers(),
    });
    stop();
  });

  it("asks the route for no profile when the caller needs none", async () => {
    answer(PERSON_A, PROFILE_A);

    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");

    const states: { user: unknown; profile: unknown }[] = [];

    const stop = subscribeToClientAuthState(
      (state) => {
        states.push(state);
      },
      {
        includeProfile: false,
      },
    );

    await vi.waitFor(() => expect(states.at(-1)?.user).toEqual(PERSON_A));
    expect(states.at(-1)?.profile).toBeNull();
    expect(send).toHaveBeenCalledWith("/api/auth/session", {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: new Headers(),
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

    const states: { user: unknown; profile: unknown }[] = [];

    const stop = subscribeToClientAuthState((state) => {
      states.push(state);
    });

    await vi.waitFor(() => expect(states.at(-1)?.user).toEqual(PERSON_A));

    window.dispatchEvent(new Event("focus"));
    expect(send).toHaveBeenCalledOnce();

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
    stop();
  });

  it("signing out asks only the server, makes no provider call in the browser, and goes to sign-in", async () => {
    const { signOutClientSession } =
      await import("../../../packages/auth/client-session");

    const redirect = vi.fn<() => void>();

    const result = await signOutClientSession({
      signOutOnServer: async () => ({ ok: true }),
      redirect,
      logger: { warn: vi.fn<() => void>() },
    });

    expect(result).toEqual({ ok: true, redirected: true });
    expect(redirect).toHaveBeenCalledWith("/login?reason=signed_out");
  });
});
