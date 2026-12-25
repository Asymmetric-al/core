// @vitest-environment jsdom
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { observeDocumentLoads } from "../apps/donor/donor-policy-navigation-fixture";

declare const jsdom: {
  cookieJar: { setCookieSync: (cookie: string, url: string) => void };
};

const signalOf = (person: string) => `session-of-${person}`;

async function observeSessionCache() {
  const { getQueryClient } = await import("@asym/database/providers");
  const client = getQueryClient();
  const key = ["test", "session-cache"];

  client.setQueryData(key, "retained");

  return {
    clear: vi.spyOn(client, "clear"),
    read: () => client.getQueryData(key),
    dispose() {
      client.clear();
    },
  };
}

let cache: Awaited<ReturnType<typeof observeSessionCache>>;

beforeEach(async () => {
  vi.resetModules();
  cache = await observeSessionCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  cache.dispose();
  vi.unstubAllGlobals();
  jsdom.cookieJar.setCookieSync(
    "asym-session=; max-age=0; path=/",
    document.URL,
  );
});

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
  const { promise, resolve } = Promise.withResolvers<T>();

  return { promise, resolve };
}

async function flushPromises() {
  for (let turn = 0; turn < 6; turn += 1) {
    await Promise.resolve();
  }
}

async function setSignal(userId: string | null) {
  jsdom.cookieJar.setCookieSync(
    "asym-session=; max-age=0; path=/",
    document.URL,
  );

  if (userId === null) {
    return;
  }

  jsdom.cookieJar.setCookieSync(
    `asym-session=${signalOf(userId)}; path=/`,
    document.URL,
  );
}

function returnToTab() {
  window.dispatchEvent(new Event("focus"));
}

describe("client session auth state", () => {
  it("reads the signed-in user from Core's session route, never from the provider (D-18, AL-2671 N6 PR 1: no browser client is passed or made)", async () => {
    const user = { id: "user-1", email: "donor@example.com" };
    const route = vi.fn(async () => Response.json({ user }));
    vi.stubGlobal("fetch", route);

    const { loadClientAuthState } =
      await import("../../../packages/auth/client-session");

    const state = await loadClientAuthState({ includeProfile: false });

    expect(state).toEqual({ user, profile: null, loading: false });
    expect(route).toHaveBeenCalledWith(
      "/api/auth/session",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("reads a refused or unreachable session route as signed out (D-18, AL-2671 N6 PR 1: the loader takes no client)", async () => {
    const { loadClientAuthState } =
      await import("../../../packages/auth/client-session");

    for (const answer of [
      async () => Response.json({ user: null }, { status: 503 }),
      async () => {
        throw new TypeError("Failed to fetch");
      },
      async () => new Response("not json", { status: 200 }),
    ]) {
      vi.stubGlobal("fetch", vi.fn(answer));
      await expect(
        loadClientAuthState({ includeProfile: false }),
      ).resolves.toEqual({ user: null, profile: null, loading: false });
    }
  });

  it("publishes another person only when the route answers for them, after another tab rewrote the tab signal; the same person's re-read clears nothing (D-18, AL-2671 N6 PR 1: the tab signal and the route replace the provider's events)", async () => {
    const firstUser = { id: "first", email: null };
    const secondUser = { id: "second", email: null };

    const answers: (() => Promise<Response>)[] = [
      async () => Response.json({ user: firstUser, profile: null }),
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const answer = answers.shift();
        assert.isDefined(answer);

        return await answer();
      }),
    );
    await setSignal(firstUser.id);
    const states = vi.fn<() => void>();

    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");

    const stop = subscribeToClientAuthState(states);

    try {
      await vi.waitFor(() =>
        expect(states).toHaveBeenLastCalledWith({
          user: firstUser,
          profile: null,
          loading: false,
        }),
      );

      returnToTab();
      await flushPromises();
      expect(states).toHaveBeenCalledOnce();
      expect(cache.clear).not.toHaveBeenCalled();
      expect(cache.read()).toBe("retained");

      const next = deferred<Response>();
      answers.push(() => next.promise);
      await setSignal(secondUser.id);
      returnToTab();
      await flushPromises();
      expect(states).toHaveBeenCalledOnce();
      next.resolve(Response.json({ user: secondUser, profile: null }));
      await vi.waitFor(() =>
        expect(states).toHaveBeenLastCalledWith({
          user: secondUser,
          profile: null,
          loading: false,
        }),
      );
      expect(cache.clear).toHaveBeenCalledOnce();
      expect(cache.read()).toBeUndefined();
    } finally {
      stop();
    }
  });

  it("loads the current user and profile through one module interface (D-18, AL-2671 N6 PR 1: from Core's session route)", async () => {
    const user = { id: "user-1", email: "donor@example.com" };

    const profile = {
      id: "profile-1",
      user_id: "user-1",
      email: "donor@example.com",
      first_name: null,
      last_name: null,
      display_name: null,
      avatar_url: null,
    };

    const route = vi.fn(async () => Response.json({ user, profile }));
    vi.stubGlobal("fetch", route);

    const { loadClientAuthState } =
      await import("../../../packages/auth/client-session");

    const state = await loadClientAuthState();

    expect(state).toEqual({ user, profile, loading: false });
    expect(route).toHaveBeenCalledWith(
      "/api/auth/session?profile=1",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("shows no profile when there is no current user (D-18, AL-2671 N6 PR 1: the route answers both)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ user: null, profile: { id: "stray-profile" } }),
      ),
    );

    const { loadClientAuthState } =
      await import("../../../packages/auth/client-session");

    await expect(loadClientAuthState()).resolves.toEqual({
      user: null,
      profile: null,
      loading: false,
    });
  });

  it("ignores a stale initial load after a later signed-out read (D-18, AL-2671 N6 PR 1: the later read follows the tab signal)", async () => {
    const user = { id: "old-user", email: null };
    const initial = deferred<Response>();

    const answers: (() => Promise<Response>)[] = [
      () => initial.promise,
      async () => Response.json({ user: null, profile: null }),
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const answer = answers.shift();
        assert.isDefined(answer);

        return await answer();
      }),
    );
    await setSignal(user.id);
    const states: unknown[] = [];

    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");

    const stop = subscribeToClientAuthState((state) => {
      states.push(state);
    });

    await setSignal(null);
    returnToTab();
    await flushPromises();
    initial.resolve(Response.json({ user, profile: null }));
    await flushPromises();
    stop();

    expect(states).toEqual([{ user: null, profile: null, loading: false }]);
    expect(cache.clear).toHaveBeenCalledOnce();
    expect(cache.read()).toBeUndefined();
  });

  it("stops following the tab signal once unsubscribed", async () => {
    const route = vi.fn(async () =>
      Response.json({ user: { id: "user-1", email: null }, profile: null }),
    );

    vi.stubGlobal("fetch", route);
    await setSignal("user-1");

    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");

    const stop = subscribeToClientAuthState(vi.fn<() => void>());
    await vi.waitFor(() => expect(route).toHaveBeenCalledOnce());
    stop();
    await setSignal("user-2");
    returnToTab();
    await flushPromises();
    expect(route).toHaveBeenCalledOnce();
  });
});

describe("client session sign-out", () => {
  it("shows the server refusal once when the caller has no notification handler", async () => {
    const notify = vi.fn<(message: string) => void>();
    const redirect = vi.fn<() => void>();
    vi.stubGlobal("alert", notify);

    const { signOutClientSession } =
      await import("../../../packages/auth/client-session");

    const message = "Sign-out could not be completed.";

    const result = await signOutClientSession({
      redirect,
      signOutOnServer: async () => ({ ok: false, message }),
    });

    expect(result).toEqual({ ok: false, redirected: false, message });
    expect(notify).toHaveBeenCalledExactlyOnceWith(message);
    expect(cache.clear).not.toHaveBeenCalled();
    expect(cache.read()).toBe("retained");
    expect(redirect).not.toHaveBeenCalled();
  });

  it("does not redirect when server sign-out fails", async () => {
    const notify = vi.fn<() => void>();
    const redirect = vi.fn<() => void>();

    const signOutOnServer = vi.fn(async () => ({
      ok: false,
      message: "Invalid sign-out request origin.",
    }));

    const { signOutClientSession } =
      await import("../../../packages/auth/client-session");

    const result = await signOutClientSession({
      notify,
      redirect,
      signOutOnServer,
    });

    expect(result).toEqual({
      ok: false,
      redirected: false,
      message: "Invalid sign-out request origin.",
    });
    expect(notify).toHaveBeenCalledWith("Invalid sign-out request origin.");
    expect(redirect).not.toHaveBeenCalled();
  });

  it("fails closed when server sign-out rejects unexpectedly", async () => {
    const logger = { warn: vi.fn() };
    const notify = vi.fn<() => void>();
    const redirect = vi.fn<() => void>();
    const error = new Error("network unavailable");

    const signOutOnServer = vi.fn(async () => {
      throw error;
    });

    const { signOutClientSession } =
      await import("../../../packages/auth/client-session");

    const result = await signOutClientSession({
      logger,
      notify,
      redirect,
      signOutOnServer,
    });

    expect(result).toEqual({
      ok: false,
      redirected: false,
      message: "Unable to sign out. Please try again.",
    });
    expect(logger.warn).toHaveBeenCalledWith(
      "[auth] server signout request failed",
      error,
    );
    expect(notify).toHaveBeenCalledWith(
      "Unable to sign out. Please try again.",
    );
    expect(redirect).not.toHaveBeenCalled();
  });

  it("redirects after server sign-out succeeds, with no browser-side provider call (D-18, AL-2671 N6 PR 1: the server clears the HttpOnly cookie; the browser holds nothing to clear)", async () => {
    const redirect = vi.fn<() => void>();
    const signOutOnServer = vi.fn(async () => ({ ok: true }));

    const { signOutClientSession } =
      await import("../../../packages/auth/client-session");

    const result = await signOutClientSession({ redirect, signOutOnServer });

    expect(result).toEqual({ ok: true, redirected: true });
    expect(cache.clear).toHaveBeenCalledOnce();
    expect(cache.read()).toBeUndefined();
    expect(redirect).toHaveBeenCalledExactlyOnceWith(
      "/login?reason=signed_out",
    );
  });
});

describe.each([
  ["without a named destination", undefined, "/login?reason=signed_out"],
  ["with a named destination", "/login?next=%2Fa", "/login?next=%2Fa"],
])(
  "a sign-out %s and the page's own watch of its session (AL-2671, FR-185)",
  (_kind, redirectTo, destination) => {
    async function signingOut() {
      await setSignal("ada");
      window.sessionStorage.clear();
      vi.spyOn(console, "warn").mockReturnValue();
      const { loadDocument, reload } = observeDocumentLoads();
      const answer = deferred<{ ok: boolean }>();

      const [{ signOutClientSession }, { requestDocumentReload }] =
        await Promise.all([
          import("../../../packages/auth/client-session"),
          import("../../../packages/database/document-reload-claim"),
        ]);

      const signOut = (signOutOnServer: () => Promise<{ ok: boolean }>) =>
        signOutClientSession({
          notify: () => undefined,
          redirectTo,
          signOutOnServer,
        });

      const done = signOut(() => answer.promise);

      return {
        signOutAgain: () => signOut(async () => ({ ok: true })),
        watchAsks: () => requestDocumentReload("refused"),
        answered: async (ok: boolean) => {
          answer.resolve({ ok });
          await done;
        },
        opened: () => ({
          loads: loadDocument.mock.calls.map(([href]) => href),
          reloads: reload.mock.calls.length,
        }),
      };
    }

    const NOTHING = { loads: [], reloads: 0 };
    const LEFT = { loads: [destination], reloads: 0 };
    const RELOADED = { loads: [], reloads: 1 };

    it("leaves once, and only after the server's answer, when the watch sees the end first", async () => {
      const { watchAsks, answered, opened } = await signingOut();
      await setSignal(null);
      expect(watchAsks()).toBe(true);
      expect(opened()).toEqual(NOTHING);

      await answered(true);
      expect(opened()).toEqual(LEFT);
      expect(watchAsks()).toBe(true);
      expect(opened()).toEqual(LEFT);
    });

    it("leaves once when the watch sees the end after the answer", async () => {
      const { watchAsks, answered, opened } = await signingOut();
      await setSignal(null);
      await answered(true);
      expect(watchAsks()).toBe(true);

      expect(opened()).toEqual(LEFT);
    });

    it("reloads after a sign-out that failed, when the watch had seen the end", async () => {
      const { watchAsks, answered, opened } = await signingOut();
      await setSignal(null);
      expect(watchAsks()).toBe(true);
      await answered(false);

      expect(opened()).toEqual(RELOADED);
    });

    it("stays after a sign-out that failed, and reloads once the watch sees the end", async () => {
      const { watchAsks, answered, opened } = await signingOut();
      await answered(false);
      expect(opened()).toEqual(NOTHING);
      await setSignal(null);
      expect(watchAsks()).toBe(true);

      expect(opened()).toEqual(RELOADED);
    });

    it("reloads at once, and does not leave, when another login has taken the session's place", async () => {
      const { watchAsks, answered, opened } = await signingOut();
      await setSignal("bea");
      expect(watchAsks()).toBe(true);
      expect(opened()).toEqual(RELOADED);
      await answered(true);

      expect(opened()).toEqual(RELOADED);
    });

    it("reloads when Back brings the page back after the sign-out", async () => {
      const { watchAsks, answered, opened } = await signingOut();
      await setSignal(null);
      await answered(true);
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      );
      expect(watchAsks()).toBe(true);

      expect(opened()).toEqual({ loads: [destination], reloads: 1 });
    });

    it("leaves again when the person signs out again on a page that stayed", async () => {
      const { signOutAgain, answered, opened } = await signingOut();
      await setSignal(null);
      await answered(true);
      await signOutAgain();

      expect(opened()).toEqual({
        loads: [destination, destination],
        reloads: 0,
      });
    });

    it("reloads, and does not leave, when another login follows the end before the answer", async () => {
      const { watchAsks, answered, opened } = await signingOut();
      await setSignal(null);
      expect(watchAsks()).toBe(true);
      await setSignal("bea");
      await answered(true);

      expect(opened()).toEqual(RELOADED);
    });
  },
);

describe("AL-2671 N6 part 3f notes: a later subscription answered for another person retires the earlier person's records", () => {
  it("discards a late answer after a second subscription has applied the live login", async () => {
    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");

    const late = deferred<Response>();
    const personB = { id: "user-b", email: null };
    const liveState = { user: personB, profile: null, loading: false };

    const read = vi
      .fn(async () => Response.json({ user: personB }))
      .mockReturnValueOnce(late.promise);

    vi.stubGlobal("fetch", read);
    const first = vi.fn<Parameters<typeof subscribeToClientAuthState>[0]>();
    const second = vi.fn<Parameters<typeof subscribeToClientAuthState>[0]>();
    await setSignal("user-a");
    const stopFirst = subscribeToClientAuthState(first);
    await setSignal(personB.id);
    const stopSecond = subscribeToClientAuthState(second);

    const checkout = {
      key: "gift-b",
      mode: "signed_in",
      owner: signalOf(personB.id),
    };

    const giftKey = "asym.checkout.gift-key.v3:owner-b";
    const paymentKey = "asym.checkout.gift-payment.v2";

    const gift = JSON.stringify({
      ...checkout,
      handedOut: true,
      known: false,
      target: "fund:1",
      at: 1,
    });

    const payment = JSON.stringify({
      ...checkout,
      account: "account-b",
      target: "fund:1",
    });

    const sharedKeys = [
      "_payloadClipboard",
      "asym-staff-activity-sent",
      "asym-staff-activity-sending",
      "asym-staff-end-acknowledged",
    ];

    try {
      await vi.waitFor(() => expect(second).toHaveBeenCalledWith(liveState));
      window.localStorage.setItem(giftKey, gift);
      window.sessionStorage.setItem(paymentKey, payment);

      for (const key of sharedKeys) {
        window.localStorage.setItem(key, "b");
      }

      late.resolve(Response.json({ user: { id: "user-a", email: null } }));
      await vi.waitFor(() => expect(first).toHaveBeenCalledWith(liveState));

      expect(window.localStorage.getItem(giftKey)).toBe(gift);
      expect(window.sessionStorage.getItem(paymentKey)).toBe(payment);

      for (const key of sharedKeys) {
        expect(window.localStorage.getItem(key)).toBe("b");
      }

      expect(cache.clear).not.toHaveBeenCalled();
      expect(cache.read()).toBe("retained");
      expect(first.mock.calls).toEqual([[liveState]]);
      expect(second.mock.calls).toEqual([[liveState]]);
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      stopFirst();
      stopSecond();
      window.sessionStorage.removeItem(paymentKey);
      window.localStorage.removeItem(giftKey);

      for (const key of sharedKeys) {
        window.localStorage.removeItem(key);
      }
    }
  });

  it("passes the earlier person's session as the owner, so the live person's saved state and gift key stay", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");

    const policy = (
      await import("../../../packages/database/session-cookie")
    ).browserSessionCookiePolicy();

    assert.isNotNull(policy);

    window.localStorage.clear();
    window.sessionStorage.clear();
    const personA = { id: "user-a", email: null };
    const personB = { id: "user-b", email: null };
    const answers = [personA, personB];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ user: answers.shift() ?? null, profile: null }),
      ),
    );

    const giftKey = (owner: string) =>
      JSON.stringify({
        key: `gift-${owner}`,
        at: 1,
        handedOut: true,
        known: false,
        target: "fund:1",
        mode: "signed_in",
        owner,
      });

    try {
      jsdom.cookieJar.setCookieSync(
        `${policy.signalName}=sig-donor-a; Path=/`,
        document.URL,
      );

      const { subscribeToClientAuthState } =
        await import("../../../packages/auth/client-session");

      const first = vi.fn<() => void>();

      const stopFirst = subscribeToClientAuthState(first, {
        includeProfile: false,
      });

      await vi.waitFor(() =>
        expect(first).toHaveBeenLastCalledWith({
          user: personA,
          profile: null,
          loading: false,
        }),
      );

      window.localStorage.setItem(
        "saved-filters-donors::user-a::tenant-1",
        "[1]",
      );
      window.localStorage.setItem(
        "saved-filters-donors::user-b::tenant-1",
        "[2]",
      );
      window.localStorage.setItem(
        "asym.checkout.gift-key.v3:owner-a",
        giftKey("sig-donor-a"),
      );
      window.localStorage.setItem(
        "asym.checkout.gift-key.v3:owner-b",
        giftKey("sig-donor-b"),
      );
      window.sessionStorage.setItem(
        "asym.checkout.gift-payment.v2",
        JSON.stringify({
          key: "gift-sig-donor-a",
          mode: "signed_in",
          owner: "sig-donor-a",
        }),
      );
      jsdom.cookieJar.setCookieSync(
        `${policy.signalName}=sig-donor-b; Path=/`,
        document.URL,
      );

      const second = vi.fn<() => void>();

      const stopSecond = subscribeToClientAuthState(second, {
        includeProfile: false,
      });

      await vi.waitFor(() =>
        expect(second).toHaveBeenLastCalledWith({
          user: personB,
          profile: null,
          loading: false,
        }),
      );
      stopFirst();
      stopSecond();
      expect(cache.clear).toHaveBeenCalledOnce();
      expect(cache.read()).toBeUndefined();
      expect(
        window.sessionStorage.getItem("asym.checkout.gift-payment.v2"),
      ).toBeNull();

      expect(
        window.localStorage.getItem("saved-filters-donors::user-a::tenant-1"),
      ).toBeNull();
      expect(
        window.localStorage.getItem("saved-filters-donors::user-b::tenant-1"),
      ).toBe("[2]");
      expect(
        window.localStorage.getItem("asym.checkout.gift-key.v3:owner-a"),
      ).toBeNull();
      expect(
        window.localStorage.getItem("asym.checkout.gift-key.v3:owner-b"),
      ).toBe(giftKey("sig-donor-b"));
    } finally {
      jsdom.cookieJar.setCookieSync(
        `${policy.signalName}=; Path=/; Max-Age=0`,
        document.URL,
      );
      vi.unstubAllEnvs();
    }
  });
});

describe("a session read that fails (AL-3338 UI-010)", () => {
  const currentUser = { id: "current", email: null };

  const currentProfile = {
    id: "current-profile",
    user_id: currentUser.id,
    email: null,
    first_name: null,
    last_name: null,
    display_name: null,
    avatar_url: null,
  };

  const signedIn = () =>
    Response.json({ user: currentUser, profile: currentProfile });

  const outage = () => new Response(null, { status: 503 });

  it.each([
    ["sign-out", () => new Response(null, { status: 401 })],
    [
      "scope refusal",
      () =>
        new Response(null, {
          status: 403,
          headers: { "x-asym-scope-refused": "1" },
        }),
    ],
  ] as const)(
    "prevents an older pending read from restoring identity after %s with the same login signal",
    async (_, deny) => {
      const { retryClientAuthState, subscribeToClientAuthState } =
        await import("../../../packages/auth/client-session");

      await setSignal(currentUser.id);
      const initial = deferred<Response>();

      const read = vi
        .fn(async () => deny())
        .mockReturnValueOnce(initial.promise)
        .mockResolvedValueOnce(outage());

      vi.stubGlobal("fetch", read);
      const owner = vi.fn<() => void>();
      const failed = vi.fn<() => void>();
      const stop = subscribeToClientAuthState(owner);
      const close = subscribeToClientAuthState(failed);

      try {
        await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
        await retryClientAuthState();
        initial.resolve(signedIn());
        await flushPromises();
        expect(owner).toHaveBeenCalledExactlyOnceWith({
          user: null,
          profile: null,
          loading: false,
        });
        expect(read).toHaveBeenCalledTimes(3);
      } finally {
        stop();
        close();
      }
    },
  );

  it("keeps a retry shared when the session signal changes before it answers", async () => {
    const { retryClientAuthState, subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");

    const pending = deferred<Response>();

    const read = vi
      .fn(async () => signedIn())
      .mockResolvedValueOnce(outage())
      .mockResolvedValueOnce(outage())
      .mockReturnValueOnce(pending.promise);

    vi.stubGlobal("fetch", read);
    const page = vi.fn<() => void>();

    const stop = subscribeToClientAuthState(vi.fn<() => void>(), {
      includeProfile: false,
    });

    const close = subscribeToClientAuthState(page);

    try {
      await vi.waitFor(() => expect(page).toHaveBeenCalledOnce());
      const retry = retryClientAuthState();

      await setSignal(currentUser.id);
      pending.resolve(new Response(null, { status: 401 }));
      await retry;
      expect(read).toHaveBeenCalledTimes(4);
      expect(page).toHaveBeenLastCalledWith({
        user: currentUser,
        profile: currentProfile,
        loading: false,
      });
      expect(cache.clear).not.toHaveBeenCalled();
    } finally {
      stop();
      close();
    }
  });

  it("uses one answer for a retry without exposing profile fields to a user-only subscriber", async () => {
    const { retryClientAuthState, subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");

    const read = vi
      .fn(async () => signedIn())
      .mockResolvedValueOnce(outage())
      .mockResolvedValueOnce(outage());

    vi.stubGlobal("fetch", read);
    const page = vi.fn<() => void>();
    const account = vi.fn<() => void>();
    const stop = subscribeToClientAuthState(account, { includeProfile: false });
    const close = subscribeToClientAuthState(page);

    try {
      await vi.waitFor(() => expect(page).toHaveBeenCalledOnce());
      await retryClientAuthState();
      expect(read).toHaveBeenCalledTimes(3);
      expect(page).toHaveBeenLastCalledWith({
        user: currentUser,
        profile: currentProfile,
        loading: false,
      });
      expect(account).toHaveBeenLastCalledWith({
        user: currentUser,
        profile: null,
        loading: false,
      });

      read
        .mockResolvedValueOnce(outage())
        .mockResolvedValueOnce(
          Response.json({ user: currentUser, profile: null }),
        );
      const sibling = vi.fn<() => void>();
      const unsubscribe = subscribeToClientAuthState(sibling);

      try {
        await vi.waitFor(() => expect(sibling).toHaveBeenCalledOnce());
        await retryClientAuthState();
        expect(page).toHaveBeenLastCalledWith({
          user: null,
          profile: null,
          loading: false,
        });
        expect(account).toHaveBeenCalledTimes(2);
      } finally {
        unsubscribe();
      }
    } finally {
      stop();
      close();
    }
  });

  it.each([
    [
      "a missing profile",
      () => Response.json({ user: currentUser, profile: null }),
    ],
    ["a sign-out", () => new Response(null, { status: 401 })],
    [
      "a different user",
      () => Response.json({ user: { id: "previous", email: null } }),
    ],
  ] as const)(
    "keeps a newer recovery when an earlier retry returns %s",
    async (_, reply) => {
      const { retryClientAuthState, subscribeToClientAuthState } =
        await import("../../../packages/auth/client-session");

      const old = deferred<Response>();

      const read = vi
        .fn(async () => signedIn())
        .mockResolvedValueOnce(outage())
        .mockReturnValueOnce(old.promise)
        .mockResolvedValueOnce(outage());

      vi.stubGlobal("fetch", read);
      const layout = vi.fn<() => void>();
      const page = vi.fn<() => void>();
      const stop = subscribeToClientAuthState(layout);
      await vi.waitFor(() => expect(layout).toHaveBeenCalledOnce());
      const earlier = retryClientAuthState();
      const close = subscribeToClientAuthState(page);

      try {
        await vi.waitFor(() => expect(page).toHaveBeenCalledOnce());
        await retryClientAuthState();
        old.resolve(reply());
        await earlier;
        expect(page).toHaveBeenLastCalledWith({
          user: currentUser,
          profile: currentProfile,
          loading: false,
        });
        expect(cache.clear).not.toHaveBeenCalled();
      } finally {
        stop();
        close();
      }
    },
  );

  it.each([
    ["sign-out", () => new Response(null, { status: 401 })],
    [
      "scope refusal",
      () =>
        new Response(null, {
          status: 403,
          headers: { "x-asym-scope-refused": "1" },
        }),
    ],
    [
      "another person",
      () => Response.json({ user: { id: "other", email: null } }),
    ],
    [
      "loss of profile",
      () => Response.json({ user: { id: "a", email: null }, profile: null }),
    ],
  ] as const)(
    "retires an earlier profile if the retry confirms %s",
    async (_, answer) => {
      const { retryClientAuthState, subscribeToClientAuthState } =
        await import("../../../packages/auth/client-session");

      const user = { id: "a", email: null };

      const profile = {
        id: "a-profile",
        user_id: user.id,
        email: null,
        first_name: null,
        last_name: null,
        display_name: null,
        avatar_url: null,
      };

      const read = vi
        .fn(async () => answer())
        .mockResolvedValueOnce(Response.json({ user, profile }))
        .mockResolvedValueOnce(new Response(null, { status: 503 }));

      vi.stubGlobal("fetch", read);
      const owner = vi.fn<() => void>();
      const stop = subscribeToClientAuthState(owner);
      const failed = vi.fn<() => void>();

      const close = subscribeToClientAuthState(vi.fn<() => void>(), {
        onReadFailed: failed,
      });

      try {
        await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(true));
        expect(owner).toHaveBeenLastCalledWith({
          user,
          profile,
          loading: false,
        });
        await retryClientAuthState();
        expect(owner).toHaveBeenLastCalledWith(
          expect.objectContaining({ profile: null }),
        );
        expect(read).toHaveBeenCalledTimes(3);
      } finally {
        stop();
        close();
      }
    },
  );

  it("discards a stale retry when the login signal changes before its answer", async () => {
    const { retryClientAuthState, subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");

    const first = { id: "first", email: null };
    const next = { id: "next", email: null };
    const late = deferred<Response>();

    const read = vi
      .fn(async () => Response.json({ user: next }))
      .mockResolvedValueOnce(Response.json({ user: first }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockReturnValueOnce(late.promise);

    vi.stubGlobal("fetch", read);
    await setSignal(first.id);
    const owner = vi.fn<() => void>();
    const page = vi.fn<() => void>();
    const stop = subscribeToClientAuthState(owner);
    const close = subscribeToClientAuthState(page);

    try {
      await vi.waitFor(() => expect(page).toHaveBeenCalledOnce());
      const retry = retryClientAuthState();
      await setSignal(next.id);
      late.resolve(Response.json({ user: first }));
      await retry;
      expect(page).toHaveBeenLastCalledWith({
        user: next,
        profile: null,
        loading: false,
      });
      expect(owner).toHaveBeenLastCalledWith({
        user: null,
        profile: null,
        loading: false,
      });
    } finally {
      stop();
      close();
    }
  });

  it("skips pending, recovered and unsubscribed reads, including retries still in flight", async () => {
    const { retryClientAuthState, subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");

    const initial = deferred<Response>();
    const recovery = deferred<Response>();

    const read = vi
      .fn(async () => new Response(null, { status: 503 }))
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(recovery.promise);

    vi.stubGlobal("fetch", read);
    const listener = vi.fn<() => void>();
    const stop = subscribeToClientAuthState(listener);

    try {
      const pending = retryClientAuthState();
      expect(read).toHaveBeenCalledOnce();
      await pending;
      initial.resolve(new Response(null, { status: 503 }));
      await vi.waitFor(() => expect(listener).toHaveBeenCalledOnce());
      const first = retryClientAuthState();
      const duplicate = retryClientAuthState();
      expect(read).toHaveBeenCalledTimes(2);
      await duplicate;
      recovery.resolve(Response.json({ user: { id: "a", email: null } }));
      await first;
      await retryClientAuthState();
      expect(read).toHaveBeenCalledTimes(2);
      const failed = vi.fn<() => void>();
      const close = subscribeToClientAuthState(failed);
      await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
      close();
      await retryClientAuthState();
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      stop();
    }
  });

  it("marks a 503 or a network failure as failed, not a scope refusal or a signed-in answer, and reads again in place on retry", async () => {
    const user = { id: "user-1", email: null };

    const answers: (() => Promise<Response>)[] = [
      async () => Response.json({ user: null }, { status: 503 }),
      async () => {
        throw new TypeError("Failed to fetch");
      },
      async () =>
        new Response(null, {
          status: 401,
          headers: { "x-asym-scope-refused": "1" },
        }),
      async () => Response.json({ user, profile: null }),
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const answer = answers.shift();
        assert.isDefined(answer);

        return await answer();
      }),
    );

    const { retryClientAuthState, subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");

    const failed: boolean[] = [];
    const users: (string | null)[] = [];
    const clearsBefore = cache.clear.mock.calls.length;

    const stop = subscribeToClientAuthState(
      (state) => {
        users.push(state.user?.id ?? null);
      },
      {
        onReadFailed: (value) => {
          failed.push(value);
        },
      },
    );

    try {
      await vi.waitFor(() => expect(failed).toEqual([true]));
      expect(cache.read()).toBe("retained");

      await retryClientAuthState();
      expect(failed).toEqual([true, true]);

      await retryClientAuthState();
      expect(failed).toEqual([true, true, false]);

      await retryClientAuthState();
      expect(failed).toEqual([true, true, false]);
      await setSignal(user.id);
      returnToTab();
      await vi.waitFor(() =>
        expect(failed).toEqual([true, true, false, false]),
      );
      expect(users).toEqual([null, null, null, "user-1"]);
      expect(cache.clear).toHaveBeenCalledTimes(clearsBefore);
    } finally {
      stop();
    }

    await retryClientAuthState();
    expect(answers).toEqual([]);
  });
});
