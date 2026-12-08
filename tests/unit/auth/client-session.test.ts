// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { User } from "@supabase/supabase-js";

const signalOf = (person: string) => `session-of-${person}`;

const { clearQueryClientMock, getQueryClientMock } = vi.hoisted(() => ({
  clearQueryClientMock: vi.fn(),
  getQueryClientMock: vi.fn(),
}));

vi.mock("@asym/database/providers", () => ({
  getQueryClient: getQueryClientMock,
}));

beforeEach(() => {
  vi.resetModules();
  clearQueryClientMock.mockReset();
  getQueryClientMock.mockReset();
  getQueryClientMock.mockReturnValue({ clear: clearQueryClientMock });
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = "asym-session=; max-age=0; path=/";
});

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((innerResolve) => {
    resolve = innerResolve;
  });
  return { promise, resolve };
}

async function flushPromises() {
  for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
}

async function setSignal(userId: string | null) {
  document.cookie = "asym-session=; max-age=0; path=/";
  if (userId === null) return;
  document.cookie = `asym-session=${signalOf(userId)}; path=/`;
}

function returnToTab() {
  window.dispatchEvent(new Event("focus"));
}

describe("client session auth state", () => {
  it("reads the signed-in user from Core's session route, never from the provider (D-18, AL-2671 N6 PR 1: no browser client is passed or made)", async () => {
    const user = { id: "user-1", email: "donor@example.com" } as User;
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
    const firstUser = { id: "first" } as User;
    const secondUser = { id: "second" } as User;
    const answers: Array<() => Promise<Response>> = [
      async () => Response.json({ user: firstUser, profile: null }),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => (answers.shift() ?? answers[0]!)()),
    );
    await setSignal(firstUser.id);
    const states = vi.fn();
    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");
    const stop = subscribeToClientAuthState(states);
    await vi.waitFor(() =>
      expect(states).toHaveBeenLastCalledWith({
        user: firstUser,
        profile: null,
        loading: false,
      }),
    );

    returnToTab();
    await flushPromises();
    expect(states).toHaveBeenCalledTimes(1);
    expect(clearQueryClientMock).not.toHaveBeenCalled();

    const next = deferred<Response>();
    answers.push(() => next.promise);
    await setSignal(secondUser.id);
    returnToTab();
    await flushPromises();
    expect(states).toHaveBeenCalledTimes(1);
    next.resolve(Response.json({ user: secondUser, profile: null }));
    await vi.waitFor(() =>
      expect(states).toHaveBeenLastCalledWith({
        user: secondUser,
        profile: null,
        loading: false,
      }),
    );
    expect(clearQueryClientMock).toHaveBeenCalledOnce();
    stop();
  });

  it("loads the current user and profile through one module interface (D-18, AL-2671 N6 PR 1: from Core's session route)", async () => {
    const user = { id: "user-1", email: "donor@example.com" } as User;
    const profile = { id: "profile-1", user_id: "user-1", role: "donor" };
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

    expect(await loadClientAuthState()).toEqual({
      user: null,
      profile: null,
      loading: false,
    });
  });

  it("ignores a stale initial load after a later signed-out read (D-18, AL-2671 N6 PR 1: the later read follows the tab signal)", async () => {
    const user = { id: "old-user" } as User;
    const initial = deferred<Response>();
    const answers: Array<() => Promise<Response>> = [
      () => initial.promise,
      async () => Response.json({ user: null, profile: null }),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answers.shift()!()),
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
    expect(clearQueryClientMock).toHaveBeenCalledOnce();
  });

  it("stops following the tab signal once unsubscribed", async () => {
    const route = vi.fn(async () =>
      Response.json({ user: { id: "user-1" }, profile: null }),
    );
    vi.stubGlobal("fetch", route);
    await setSignal("user-1");
    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");
    const stop = subscribeToClientAuthState(vi.fn());
    await vi.waitFor(() => expect(route).toHaveBeenCalledTimes(1));
    stop();
    await setSignal("user-2");
    returnToTab();
    await flushPromises();
    expect(route).toHaveBeenCalledTimes(1);
  });
});

describe("client session sign-out", () => {
  it("does not redirect when server sign-out fails", async () => {
    const notify = vi.fn();
    const redirect = vi.fn();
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
    const notify = vi.fn();
    const redirect = vi.fn();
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
    const redirect = vi.fn();
    const signOutOnServer = vi.fn(async () => ({ ok: true }));
    const { signOutClientSession } =
      await import("../../../packages/auth/client-session");

    const result = await signOutClientSession({ redirect, signOutOnServer });

    expect(result).toEqual({ ok: true, redirected: true });
    expect(clearQueryClientMock).toHaveBeenCalledOnce();
    expect(redirect).toHaveBeenCalledWith("/login");
  });
});

describe("sign-out clears scoped browser storage keys while preserving guest checkout keys and tolerating storage errors (AL-2671 N6 part 3f)", () => {
  const SIGNED_IN_GIFT_KEY = "asym.checkout.gift-key.v3:signed-in-digest";
  const GUEST_GIFT_KEY = "asym.checkout.gift-key.v3:guest-digest";
  const GIFT_PAYMENT_KEY = "asym.checkout.gift-payment.v2";

  it("clears all scoped keys on successful sign-out while preserving guest checkout keys and unrelated keys", async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();

    window.localStorage.setItem(
      "saved-filters-donors::user-1::tenant-1",
      JSON.stringify([{ id: "f1" }]),
    );
    window.localStorage.setItem(
      "data-table-column-sizing-donors::user-1::tenant-1",
      JSON.stringify({ name: 240 }),
    );
    window.localStorage.setItem(
      SIGNED_IN_GIFT_KEY,
      JSON.stringify({
        key: "signed-in-k1",
        at: Date.now(),
        handedOut: true,
        known: false,
        target: "fund:1",
        mode: "signed_in",
      }),
    );
    window.localStorage.setItem(
      GUEST_GIFT_KEY,
      JSON.stringify({
        key: "guest-k1",
        at: Date.now(),
        handedOut: true,
        known: false,
        target: "fund:1",
        mode: "guest",
      }),
    );
    window.localStorage.setItem(
      "_payloadClipboard",
      JSON.stringify({ block: 1 }),
    );
    window.localStorage.setItem(
      "asym-staff-activity-sent",
      JSON.stringify({ at: 1 }),
    );
    window.localStorage.setItem("asym-staff-activity-sending", "1");
    window.localStorage.setItem("asym-staff-end-acknowledged", "1");
    window.localStorage.setItem("theme", "light");

    window.sessionStorage.setItem(
      GIFT_PAYMENT_KEY,
      JSON.stringify({
        key: "signed-in-k1",
        clientSecret: "cs_signed_in",
        account: "acct_1",
        publishableKey: "pk_test",
        target: null,
        mode: "signed_in",
      }),
    );
    window.sessionStorage.setItem(
      "asym:document-reload",
      JSON.stringify({ "/": 1 }),
    );
    window.sessionStorage.setItem(
      "asym:document-reload-refused",
      JSON.stringify({ "/": 1 }),
    );

    const redirect = vi.fn();
    const { signOutClientSession } =
      await import("../../../packages/auth/client-session");
    const result = await signOutClientSession({
      redirect,
      signOutOnServer: async () => ({ ok: true }),
    });

    expect(result).toEqual({ ok: true, redirected: true });
    expect(
      window.localStorage.getItem("saved-filters-donors::user-1::tenant-1"),
    ).toBeNull();
    expect(
      window.localStorage.getItem(
        "data-table-column-sizing-donors::user-1::tenant-1",
      ),
    ).toBeNull();
    expect(window.localStorage.getItem(SIGNED_IN_GIFT_KEY)).toBeNull();
    expect(window.localStorage.getItem("_payloadClipboard")).toBeNull();
    expect(window.localStorage.getItem("asym-staff-activity-sent")).toBeNull();
    expect(
      window.localStorage.getItem("asym-staff-activity-sending"),
    ).toBeNull();
    expect(
      window.localStorage.getItem("asym-staff-end-acknowledged"),
    ).toBeNull();
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_KEY)).toBeNull();
    expect(window.sessionStorage.getItem("asym:document-reload")).toBeNull();
    expect(
      window.sessionStorage.getItem("asym:document-reload-refused"),
    ).toBeNull();

    expect(window.localStorage.getItem(GUEST_GIFT_KEY)).not.toBeNull();
    expect(window.localStorage.getItem("theme")).toBe("light");
  });

  it("preserves a guest checkout payment in sessionStorage on sign-out", async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.sessionStorage.setItem(
      GIFT_PAYMENT_KEY,
      JSON.stringify({
        key: "guest-k2",
        clientSecret: "cs_guest",
        account: "acct_1",
        publishableKey: "pk_test",
        target: null,
        mode: "guest",
      }),
    );

    const redirect = vi.fn();
    const { signOutClientSession } =
      await import("../../../packages/auth/client-session");
    await signOutClientSession({
      redirect,
      signOutOnServer: async () => ({ ok: true }),
    });

    expect(window.sessionStorage.getItem(GIFT_PAYMENT_KEY)).not.toBeNull();
  });

  it("completes sign-out and redirects even when browser storage throws SecurityError", async () => {
    const localSpy = vi
      .spyOn(window, "localStorage", "get")
      .mockImplementation(() => {
        throw new DOMException("blocked", "SecurityError");
      });
    const sessionSpy = vi
      .spyOn(window, "sessionStorage", "get")
      .mockImplementation(() => {
        throw new DOMException("blocked", "SecurityError");
      });
    try {
      const redirect = vi.fn();
      const { signOutClientSession } =
        await import("../../../packages/auth/client-session");
      const result = await signOutClientSession({
        redirect,
        signOutOnServer: async () => ({ ok: true }),
      });
      expect(result).toEqual({ ok: true, redirected: true });
      expect(redirect).toHaveBeenCalledWith("/login");
    } finally {
      localSpy.mockRestore();
      sessionSpy.mockRestore();
    }
  });

  it("B1: explicit sign-out removes pre-upgrade untagged sessionStorage payment while keeping explicit guest payment", async () => {
    window.sessionStorage.setItem(
      "asym.checkout.gift-payment.v2",
      JSON.stringify({
        key: "legacy-payment-key",
        clientSecret: "pi_legacy_secret",
        account: "acct_1",
        publishableKey: "pk_test_1",
        target: { kind: "fund", id: "fund-1" },
      }),
    );

    const { signOutClientSession } =
      await import("../../../packages/auth/client-session");
    const result = await signOutClientSession({
      signOutOnServer: async () => ({ ok: true }),
      redirect: vi.fn(),
    });

    expect(result).toEqual({ ok: true, redirected: true });
    expect(
      window.sessionStorage.getItem("asym.checkout.gift-payment.v2"),
    ).toBeNull();
  });

  it("B3: async sign-out completing after another donor signed in does not erase the new donor's active checkout key", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
    const policy = (
      await import("../../../packages/database/session-cookie")
    ).browserSessionCookiePolicy()!;
    document.cookie = `${policy.signalName}=sig-donor-a; Path=/`;

    window.localStorage.setItem(
      "asym.checkout.gift-key.v3:owner-a",
      JSON.stringify({
        key: "gift-a",
        at: 1,
        handedOut: true,
        known: false,
        target: "fund:1",
        mode: "signed_in",
        owner: "sig-donor-a",
      }),
    );
    window.localStorage.setItem(
      "asym.checkout.gift-key.v3:owner-b",
      JSON.stringify({
        key: "gift-b",
        at: 2,
        handedOut: true,
        known: false,
        target: "fund:1",
        mode: "signed_in",
        owner: "sig-donor-b",
      }),
    );

    const { signOutClientSession } =
      await import("../../../packages/auth/client-session");
    const result = await signOutClientSession({
      signOutOnServer: async () => {
        document.cookie = `${policy.signalName}=sig-donor-b; Path=/`;
        return { ok: true };
      },
      redirect: vi.fn(),
    });

    expect(result.ok).toBe(true);
    expect(
      window.localStorage.getItem("asym.checkout.gift-key.v3:owner-a"),
    ).toBeNull();
    expect(
      window.localStorage.getItem("asym.checkout.gift-key.v3:owner-b"),
    ).not.toBeNull();
    document.cookie = `${policy.signalName}=; Path=/; Max-Age=0`;
  });

  it("B4: transient 503 or network session lookup failure does not wipe valid donor checkout recovery storage", async () => {
    window.localStorage.setItem(
      "asym.checkout.gift-key.v3:active-donor",
      JSON.stringify({
        key: "gift-active",
        at: 1,
        handedOut: true,
        known: false,
        target: "fund:1",
        mode: "signed_in",
        owner: "sig-active",
      }),
    );
    window.localStorage.setItem(
      "saved-filters-donors::user-active::tenant-1",
      "[1]",
    );

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Service unavailable" }), {
          status: 503,
        }),
      )
      .mockRejectedValueOnce(new Error("network down"));
    vi.stubGlobal("fetch", fetchMock);

    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");
    const states: Array<{ user: unknown }> = [];
    const unsubscribe503 = subscribeToClientAuthState((s) => states.push(s), {
      includeProfile: false,
    });
    await vi.waitFor(() => expect(states).toHaveLength(1));
    unsubscribe503();

    expect(states[0]?.user).toBeNull();
    expect(
      window.localStorage.getItem("asym.checkout.gift-key.v3:active-donor"),
    ).not.toBeNull();
    expect(
      window.localStorage.getItem(
        "saved-filters-donors::user-active::tenant-1",
      ),
    ).toBe("[1]");

    const unsubscribeNet = subscribeToClientAuthState((s) => states.push(s), {
      includeProfile: false,
    });
    await vi.waitFor(() => expect(states).toHaveLength(2));
    unsubscribeNet();

    expect(
      window.localStorage.getItem("asym.checkout.gift-key.v3:active-donor"),
    ).not.toBeNull();
  });

  it("B1 R2: explicit sign-out clears pre-upgrade untagged sessionStorage payment even when initial auth lookup resolves for the same donor mid-sign-out", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
    const policy = (
      await import("../../../packages/database/session-cookie")
    ).browserSessionCookiePolicy()!;
    document.cookie = `${policy.signalName}=sig-donor-a; Path=/`;

    window.sessionStorage.setItem(
      "asym.checkout.gift-payment.v2",
      JSON.stringify({
        key: "legacy-payment-key",
        clientSecret: "pi_legacy_secret",
        account: "acct_1",
        publishableKey: "pk_test_1",
        target: { kind: "fund", id: "fund-1" },
      }),
    );

    let resolveInitialFetch!: (res: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveInitialFetch = resolve;
          }),
      ),
    );

    const mod = await import("../../../packages/auth/client-session");
    const states: Array<{ user: unknown }> = [];
    const unsubscribe = mod.subscribeToClientAuthState((s) => states.push(s), {
      includeProfile: false,
    });

    const redirect = vi.fn();
    const result = await mod.signOutClientSession({
      redirect,
      signOutOnServer: async () => {
        resolveInitialFetch(
          new Response(
            JSON.stringify({
              user: { id: "user-a", email: "a@example.test" },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
        await vi.waitFor(() => expect(states).toHaveLength(1));
        document.cookie = `${policy.signalName}=; Path=/; Max-Age=0`;
        return { ok: true };
      },
    });
    unsubscribe();

    expect(
      window.sessionStorage.getItem("asym.checkout.gift-payment.v2"),
    ).toBeNull();
    expect(result).toEqual({ ok: true, redirected: true });
    expect(redirect).toHaveBeenCalledTimes(1);
  });

  it("B3 R2: local document-scope refusal 401 from ownApiFetch never erases a live donor's active checkout retry guard", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
    const policy = (
      await import("../../../packages/database/session-cookie")
    ).browserSessionCookiePolicy()!;
    const { retiredScopeResponse } =
      await import("../../../packages/database/request-scope-headers");
    document.cookie = `${policy.signalName}=sig-donor-b; Path=/`;

    window.localStorage.setItem(
      "asym.checkout.gift-key.v3:live-b",
      JSON.stringify({
        key: "gift-b",
        at: 2,
        handedOut: true,
        known: false,
        target: "fund:1",
        mode: "signed_in",
        owner: "sig-donor-b",
      }),
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => retiredScopeResponse({ error: "Unauthorized" })),
    );

    const mod = await import("../../../packages/auth/client-session");
    const states: Array<{ user: unknown }> = [];
    const unsubscribe = mod.subscribeToClientAuthState((s) => states.push(s), {
      includeProfile: false,
    });
    await vi.waitFor(() => expect(states).toHaveLength(1));
    unsubscribe();

    expect(states[0]?.user).toBeNull();
    expect(
      window.localStorage.getItem("asym.checkout.gift-key.v3:live-b"),
    ).not.toBeNull();
    document.cookie = `${policy.signalName}=; Path=/; Max-Age=0`;
  });

  it("B1 R3: mounted RetainedDraftProvider moving from loading to same donor mid-sign-out still clears legacy untagged sessionStorage payment when cookie is cleared", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
    const React = await import("react");
    const { render } = await import("@testing-library/react");
    const policy = (
      await import("../../../packages/database/session-cookie")
    ).browserSessionCookiePolicy()!;
    const { RetainedDraftProvider } =
      await import("../../../packages/ui/hooks/retained-draft");
    const mod = await import("@asym/auth/client-session");

    document.cookie = `${policy.signalName}=sig-donor-a; Path=/`;
    window.sessionStorage.setItem(
      "asym.checkout.gift-payment.v2",
      JSON.stringify({
        key: "legacy-payment-key",
        clientSecret: "pi_legacy_secret",
        account: "acct_1",
        publishableKey: "pk_test_1",
        target: { kind: "fund", id: "fund-1" },
      }),
    );

    const view = render(
      React.createElement(
        RetainedDraftProvider,
        { owner: null },
        React.createElement("div", null, "checkout"),
      ),
    );
    const redirect = vi.fn();
    let result:
      Awaited<ReturnType<typeof mod.signOutClientSession>> | undefined;
    try {
      result = await mod.signOutClientSession({
        redirect,
        signOutOnServer: async () => {
          view.rerender(
            React.createElement(
              RetainedDraftProvider,
              {
                owner: {
                  userId: "user-a",
                  tenantId: "tenant-a",
                  contextId: "profile-a",
                },
              },
              React.createElement("div", null, "checkout"),
            ),
          );
          document.cookie = `${policy.signalName}=; Path=/; Max-Age=0`;
          return { ok: true };
        },
      });
    } finally {
      view.unmount();
    }

    expect(result).toEqual({ ok: true, redirected: true });
    expect(redirect).toHaveBeenCalledTimes(1);
    expect(
      window.sessionStorage.getItem("asym.checkout.gift-payment.v2"),
    ).toBeNull();
  });

  it("B1 R3: mounted RetainedDraftProvider moving to a distinct live donor mid-sign-out preserves the new donor drafts and payment", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
    const React = await import("react");
    const { render } = await import("@testing-library/react");
    const policy = (
      await import("../../../packages/database/session-cookie")
    ).browserSessionCookiePolicy()!;
    const { RetainedDraftProvider } =
      await import("../../../packages/ui/hooks/retained-draft");
    const mod = await import("@asym/auth/client-session");

    document.cookie = `${policy.signalName}=sig-donor-a; Path=/`;
    const view = render(
      React.createElement(
        RetainedDraftProvider,
        {
          owner: {
            userId: "user-a",
            tenantId: "tenant-a",
            contextId: "profile-a",
          },
        },
        React.createElement("div", null, "checkout"),
      ),
    );
    const redirect = vi.fn();
    let result:
      Awaited<ReturnType<typeof mod.signOutClientSession>> | undefined;
    try {
      result = await mod.signOutClientSession({
        redirect,
        signOutOnServer: async () => {
          document.cookie = `${policy.signalName}=sig-donor-b; Path=/`;
          window.sessionStorage.setItem(
            "asym.checkout.gift-payment.v2",
            JSON.stringify({
              mode: "signed_in",
              owner: "sig-donor-b",
              key: "donor-b-payment-key",
              clientSecret: "pi_donor_b_secret",
              account: "acct_1",
              publishableKey: "pk_test_1",
              target: { kind: "fund", id: "fund-1" },
            }),
          );
          view.rerender(
            React.createElement(
              RetainedDraftProvider,
              {
                owner: {
                  userId: "user-b",
                  tenantId: "tenant-b",
                  contextId: "profile-b",
                },
              },
              React.createElement("div", null, "checkout"),
            ),
          );
          return { ok: true };
        },
      });
    } finally {
      view.unmount();
      document.cookie = `${policy.signalName}=; Path=/; Max-Age=0`;
    }

    expect(result).toEqual({ ok: true, redirected: false });
    expect(redirect).not.toHaveBeenCalled();
    expect(
      window.sessionStorage.getItem("asym.checkout.gift-payment.v2"),
    ).toContain("pi_donor_b_secret");
  });
});

describe("AL-2671 N6 part 3f notes: a later subscription answered for another person retires the earlier person's records", () => {
  it("discards a late answer after a second subscription has applied the live login", async () => {
    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");
    const late = deferred<Response>();
    const personB = { id: "user-b" };
    const liveState = { user: personB, profile: null, loading: false };
    const read = vi
      .fn(async () => Response.json({ user: personB }))
      .mockImplementationOnce(() => late.promise);
    vi.stubGlobal("fetch", read);
    const first = vi.fn();
    const second = vi.fn();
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
      for (const key of sharedKeys) window.localStorage.setItem(key, "b");

      late.resolve(Response.json({ user: { id: "user-a" } }));
      await vi.waitFor(() => expect(first).toHaveBeenCalled());

      expect(window.localStorage.getItem(giftKey)).toBe(gift);
      expect(window.sessionStorage.getItem(paymentKey)).toBe(payment);
      for (const key of sharedKeys)
        expect(window.localStorage.getItem(key)).toBe("b");
      expect(clearQueryClientMock).not.toHaveBeenCalled();
      expect(first.mock.calls).toEqual([[liveState]]);
      expect(second.mock.calls).toEqual([[liveState]]);
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      stopFirst();
      stopSecond();
      window.sessionStorage.removeItem(paymentKey);
      window.localStorage.removeItem(giftKey);
      for (const key of sharedKeys) window.localStorage.removeItem(key);
    }
  });

  it("passes the earlier person's session as the owner, so the live person's saved state and gift key stay", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
    const policy = (
      await import("../../../packages/database/session-cookie")
    ).browserSessionCookiePolicy()!;
    window.localStorage.clear();
    window.sessionStorage.clear();
    const personA = { id: "user-a" } as User;
    const personB = { id: "user-b" } as User;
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
      document.cookie = `${policy.signalName}=sig-donor-a; Path=/`;
      const { subscribeToClientAuthState } =
        await import("../../../packages/auth/client-session");
      const first = vi.fn();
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
      document.cookie = `${policy.signalName}=sig-donor-b; Path=/`;

      const second = vi.fn();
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
      expect(clearQueryClientMock).toHaveBeenCalledOnce();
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
      document.cookie = `${policy.signalName}=; Path=/; Max-Age=0`;
      vi.unstubAllEnvs();
    }
  });
});
