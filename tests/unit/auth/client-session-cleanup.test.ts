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

declare const jsdom: {
  cookieJar: {
    setCookieSync: (
      cookie: string,
      url: string,
      options: { http: boolean; ignoreError: boolean },
    ) => void;
  };
};

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  jsdom.cookieJar.setCookieSync(
    "asym-session=; max-age=0; path=/",
    document.URL,
    { http: false, ignoreError: true },
  );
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

    const redirect = vi.fn<() => void>();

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

    const redirect = vi.fn<() => void>();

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
      const redirect = vi.fn<() => void>();

      const { signOutClientSession } =
        await import("../../../packages/auth/client-session");

      const result = await signOutClientSession({
        redirect,
        signOutOnServer: async () => ({ ok: true }),
      });

      expect(result).toEqual({ ok: true, redirected: true });
      expect(redirect).toHaveBeenCalledWith("/login?reason=signed_out");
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
      redirect: vi.fn<() => void>(),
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
    ).browserSessionCookiePolicy();

    assert.isNotNull(policy);

    jsdom.cookieJar.setCookieSync(
      `${policy.signalName}=sig-donor-a; Path=/`,
      document.URL,
      { http: false, ignoreError: true },
    );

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
        jsdom.cookieJar.setCookieSync(
          `${policy.signalName}=sig-donor-b; Path=/`,
          document.URL,
          { http: false, ignoreError: true },
        );

        return { ok: true };
      },
      redirect: vi.fn<() => void>(),
    });

    expect(result.ok).toBe(true);
    expect(
      window.localStorage.getItem("asym.checkout.gift-key.v3:owner-a"),
    ).toBeNull();
    expect(
      window.localStorage.getItem("asym.checkout.gift-key.v3:owner-b"),
    ).not.toBeNull();
    jsdom.cookieJar.setCookieSync(
      `${policy.signalName}=; Path=/; Max-Age=0`,
      document.URL,
      { http: false, ignoreError: true },
    );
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
        Response.json(
          { error: "Service unavailable" },
          {
            status: 503,
          },
        ),
      )
      .mockRejectedValueOnce(new Error("network down"));

    vi.stubGlobal("fetch", fetchMock);

    const { subscribeToClientAuthState } =
      await import("../../../packages/auth/client-session");

    const states: { user: unknown }[] = [];

    const unsubscribe503 = subscribeToClientAuthState(
      (s) => {
        states.push(s);
      },
      {
        includeProfile: false,
      },
    );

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

    const unsubscribeNet = subscribeToClientAuthState(
      (s) => {
        states.push(s);
      },
      {
        includeProfile: false,
      },
    );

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
    ).browserSessionCookiePolicy();

    assert.isNotNull(policy);

    jsdom.cookieJar.setCookieSync(
      `${policy.signalName}=sig-donor-a; Path=/`,
      document.URL,
      { http: false, ignoreError: true },
    );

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
    const states: { user: unknown }[] = [];

    const unsubscribe = mod.subscribeToClientAuthState(
      (s) => {
        states.push(s);
      },
      {
        includeProfile: false,
      },
    );

    const redirect = vi.fn<() => void>();

    const result = await mod.signOutClientSession({
      redirect,
      signOutOnServer: async () => {
        resolveInitialFetch(
          Response.json(
            {
              user: { id: "user-a", email: "a@example.test" },
            },
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
        await vi.waitFor(() => expect(states).toHaveLength(1));
        jsdom.cookieJar.setCookieSync(
          `${policy.signalName}=; Path=/; Max-Age=0`,
          document.URL,
          { http: false, ignoreError: true },
        );

        return { ok: true };
      },
    });

    unsubscribe();

    expect(
      window.sessionStorage.getItem("asym.checkout.gift-payment.v2"),
    ).toBeNull();
    expect(result).toEqual({ ok: true, redirected: true });
    expect(redirect).toHaveBeenCalledOnce();
  });

  it("B3 R2: local document-scope refusal 401 from ownApiFetch never erases a live donor's active checkout retry guard", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");

    const policy = (
      await import("../../../packages/database/session-cookie")
    ).browserSessionCookiePolicy();

    assert.isNotNull(policy);

    const { retiredScopeResponse } =
      await import("../../../packages/database/request-scope-headers");

    jsdom.cookieJar.setCookieSync(
      `${policy.signalName}=sig-donor-b; Path=/`,
      document.URL,
      { http: false, ignoreError: true },
    );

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
    const states: { user: unknown }[] = [];

    const unsubscribe = mod.subscribeToClientAuthState(
      (s) => {
        states.push(s);
      },
      {
        includeProfile: false,
      },
    );

    await vi.waitFor(() => expect(states).toHaveLength(1));
    unsubscribe();

    expect(states[0]?.user).toBeNull();
    expect(
      window.localStorage.getItem("asym.checkout.gift-key.v3:live-b"),
    ).not.toBeNull();
    jsdom.cookieJar.setCookieSync(
      `${policy.signalName}=; Path=/; Max-Age=0`,
      document.URL,
      { http: false, ignoreError: true },
    );
  });

  it("B1 R3: mounted RetainedDraftProvider moving from loading to same donor mid-sign-out still clears legacy untagged sessionStorage payment when cookie is cleared", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
    const React = await import("react");
    const { render } = await import("@testing-library/react");

    const policy = (
      await import("../../../packages/database/session-cookie")
    ).browserSessionCookiePolicy();

    assert.isNotNull(policy);

    const { RetainedDraftProvider } =
      await import("../../../packages/ui/hooks/retained-draft");

    const mod = await import("@asym/auth/client-session");

    jsdom.cookieJar.setCookieSync(
      `${policy.signalName}=sig-donor-a; Path=/`,
      document.URL,
      { http: false, ignoreError: true },
    );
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
      React.createElement(RetainedDraftProvider, {
        owner: null,
        children: React.createElement("div", null, "checkout"),
      }),
    );

    const redirect = vi.fn<() => void>();

    let result:
      | Awaited<ReturnType<typeof mod.signOutClientSession>>
      | undefined;

    try {
      result = await mod.signOutClientSession({
        redirect,
        signOutOnServer: async () => {
          view.rerender(
            React.createElement(RetainedDraftProvider, {
              owner: {
                userId: "user-a",
                tenantId: "tenant-a",
                contextId: "profile-a",
              },
              children: React.createElement("div", null, "checkout"),
            }),
          );
          jsdom.cookieJar.setCookieSync(
            `${policy.signalName}=; Path=/; Max-Age=0`,
            document.URL,
            { http: false, ignoreError: true },
          );

          return { ok: true };
        },
      });
    } finally {
      view.unmount();
    }

    expect(result).toEqual({ ok: true, redirected: true });
    expect(redirect).toHaveBeenCalledOnce();
    expect(
      window.sessionStorage.getItem("asym.checkout.gift-payment.v2"),
    ).toBeNull();
  });

  it("B1 R3: mounted RetainedDraftProvider moving to a distinct live donor mid-sign-out preserves the new donor drafts and payment", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
    const React = await import("react");
    const { act, render } = await import("@testing-library/react");

    const policy = (
      await import("../../../packages/database/session-cookie")
    ).browserSessionCookiePolicy();

    assert.isNotNull(policy);

    const { createDraftResource, RetainedDraftProvider, useRetainedDraft } =
      await import("../../../packages/ui/hooks/retained-draft");

    const mod = await import("@asym/auth/client-session");

    const checkoutNote = createDraftResource<{ note: string }>("checkout-note");

    let currentDraft!: ReturnType<typeof useRetainedDraft<{ note: string }>>;

    function DraftProbe() {
      currentDraft = useRetainedDraft(checkoutNote);

      return React.createElement(
        "div",
        { "data-testid": "draft" },
        currentDraft.value?.note ?? "",
      );
    }

    jsdom.cookieJar.setCookieSync(
      `${policy.signalName}=sig-donor-a; Path=/`,
      document.URL,
      { http: false, ignoreError: true },
    );

    const view = render(
      React.createElement(RetainedDraftProvider, {
        owner: {
          userId: "user-a",
          tenantId: "tenant-a",
          contextId: "profile-a",
        },
        children: React.createElement(DraftProbe),
      }),
    );

    const redirect = vi.fn<() => void>();

    let result:
      | Awaited<ReturnType<typeof mod.signOutClientSession>>
      | undefined;

    try {
      result = await mod.signOutClientSession({
        redirect,
        signOutOnServer: async () => {
          jsdom.cookieJar.setCookieSync(
            `${policy.signalName}=sig-donor-b; Path=/`,
            document.URL,
            { http: false, ignoreError: true },
          );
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
          act(() => {
            view.rerender(
              React.createElement(RetainedDraftProvider, {
                owner: {
                  userId: "user-b",
                  tenantId: "tenant-b",
                  contextId: "profile-b",
                },
                children: React.createElement(DraftProbe),
              }),
            );
          });
          act(() => {
            currentDraft.update({ note: "Donor B gift note" });
          });

          return { ok: true };
        },
      });
      expect(currentDraft.read()).toEqual({ note: "Donor B gift note" });
      expect(view.getByTestId("draft").textContent).toBe("Donor B gift note");
      expect(currentDraft.active).toBe(true);
    } finally {
      view.unmount();
      jsdom.cookieJar.setCookieSync(
        `${policy.signalName}=; Path=/; Max-Age=0`,
        document.URL,
        { http: false, ignoreError: true },
      );
    }

    expect(result).toEqual({ ok: true, redirected: false });
    expect(redirect).not.toHaveBeenCalled();
    expect(
      window.sessionStorage.getItem("asym.checkout.gift-payment.v2"),
    ).toContain("pi_donor_b_secret");
  });
});
