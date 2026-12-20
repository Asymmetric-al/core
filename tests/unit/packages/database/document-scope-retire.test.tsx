// @vitest-environment jsdom
import type { JSDOM } from "jsdom";
import { isText } from "../../../../packages/auth/guards";
import { useEffect, useState } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

declare const jsdom: JSDOM;

const signalOf = (person: string) => `session-of-${person}`;

/**
 * Plan 5.2: "a refused assignment or a change of signed-in user reloads
 * too" (council on the joined release, JB1), through the one bounded reload
 * every guard shares, with no page content of the wrong scope on screen
 * meanwhile and a way out when the reload does not happen (JB2).
 *
 * A retired scope sends nothing more (check of the fix lists, JR1): a
 * request with no scope would be resolved to the new person's only row, so
 * a delayed save or a poll of a document rendered for the first person would
 * run as the second, in the second person's organization. The own-API
 * wrapper and the browser client's Data API fetch answer it in the browser
 * with the refusal their callers already know: a 401 marked
 * `x-asym-scope-refused`.
 */

const reloadDocument = vi.fn();

const TENANT = "00000000-0000-0000-0000-000000000001";

const SCOPE = {
  userId: "00000000-0000-4000-8000-0000000000a1",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-000000000101",
  addressPrefix: `/${TENANT}`,
  sessionSignal: signalOf("00000000-0000-4000-8000-0000000000a1"),
};

const PERSON_A = SCOPE.userId;
const PERSON_B = "00000000-0000-4000-8000-0000000000b2";

const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

assert.isDefined(projectUrl);

const SESSION_COOKIE = `sb-${new URL(projectUrl).hostname.split(".")[0]}-auth-token`;
const SIGNAL = "asym-session";

function signInBrowserAs(userId: string | null) {
  jsdom.cookieJar.setCookieSync(`${SIGNAL}=; max-age=0; path=/`, document.URL);

  if (userId === null) {
    return;
  }

  jsdom.cookieJar.setCookieSync(
    `${SIGNAL}=${signalOf(userId)}; path=/`,
    document.URL,
  );
}

async function load() {
  vi.resetModules();
  const scope = await import("../../../../packages/database/document-scope");
  const ownApi = await import("../../../../packages/database/own-api");

  const claim =
    await import("../../../../packages/database/document-reload-claim");

  return { ...scope, ...ownApi, ...claim };
}

/** The refusal the wrappers answer a retired scope with, made in the browser. */
async function expectRefusedInBrowser(response: Response) {
  expect(response.status).toBe(401);
  expect(response.headers.get("x-asym-scope-refused")).toBe("retired");
}

const fetchMock = vi.fn<typeof fetch>(async () => Response.json({}));

function sent(call: number): Headers {
  const headers = fetchMock.mock.calls[call]?.[1]?.headers;
  assert.instanceOf(headers, Headers);

  return headers;
}

const NO_SESSION_SCOPE = { ...SCOPE, sessionSignal: null };

function renderCareScope(
  mod: Awaited<ReturnType<typeof load>>,
  scope: typeof SCOPE | typeof NO_SESSION_SCOPE = SCOPE,
): void {
  render(
    <mod.DocumentScopeProvider scope={scope}>
      <p>care rows of the first organization</p>
    </mod.DocumentScopeProvider>,
  );
}

async function renderCarePage(
  mod: Awaited<ReturnType<typeof load>>,
  scope: typeof SCOPE | typeof NO_SESSION_SCOPE = SCOPE,
): Promise<void> {
  renderCareScope(mod, scope);
  expect(screen.getByText("care rows of the first organization")).toBeTruthy();
}

// Each case loads the modules afresh, and each copy watches the tab's focus
// and visibility; a copy left from an earlier case must not act in the next.
type ListenerCall = [
  string,
  EventListenerOrEventListenerObject,
  (boolean | AddEventListenerOptions)?,
];

let listenerSpies: [
  EventTarget,
  { mock: { calls: ListenerCall[] }; mockRestore: () => void },
][] = [];

beforeEach(() => {
  listenerSpies = [
    [window, vi.spyOn(window, "addEventListener")],
    [document, vi.spyOn(document, "addEventListener")],
  ];
  reloadDocument.mockReset();
  vi.stubGlobal("location", {
    origin: document.location.origin,
    protocol: document.location.protocol,
    host: document.location.host,
    hostname: document.location.hostname,
    search: document.location.search,
    hash: document.location.hash,
    get href() {
      return document.location.href;
    },
    get pathname() {
      return document.location.pathname;
    },
    reload: reloadDocument,
  });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => Response.json({}));
  vi.stubGlobal("fetch", fetchMock);
  window.sessionStorage.clear();
  window.history.replaceState(null, "", `${SCOPE.addressPrefix}/care`);
});

afterEach(() => {
  for (const [target, spy] of listenerSpies) {
    for (const [type, listener, options] of spy.mock.calls) {
      target.removeEventListener(type, listener, options);
    }

    spy.mockRestore();
  }

  cleanup();
  vi.unstubAllGlobals();
  signInBrowserAs(null);

  // The real browser client of the Data API case may keep cookies of its own.
  for (const pair of document.cookie.split(";")) {
    const name = pair.trim().split("=")[0];

    if (name?.startsWith("sb-")) {
      jsdom.cookieJar.setCookieSync(
        `${name}=; max-age=0; path=/`,
        document.URL,
      );
    }
  }

  window.history.replaceState(null, "", "/");
});

describe("a change of signed-in person", () => {
  it("reads only the tab signal: a script-visible session cookie of another person beside it retires nothing (D-18, AL-2671 N6 PR 1: the session cookie is HttpOnly and the opaque tab signal says who is signed in)", async () => {
    const json = JSON.stringify({ access_token: "t", user: { id: PERSON_B } });
    jsdom.cookieJar.setCookieSync(
      `${SESSION_COOKIE}=base64-${Buffer.from(json).toString("base64url")}; path=/`,
      document.URL,
    );
    signInBrowserAs(PERSON_A);

    try {
      const mod = await load();
      await renderCarePage(mod);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await act(async () => {
        await mod.ownApiFetch("/api/admin/member-care/dashboard");
      });

      expect(reloadDocument).not.toHaveBeenCalled();
      expect(sent(0).get("x-asym-assignment")).toBe(SCOPE.assignmentId);
    } finally {
      jsdom.cookieJar.setCookieSync(
        `${SESSION_COOKIE}=; max-age=0; path=/`,
        document.URL,
      );
    }
  });

  it.each([PERSON_A, PERSON_B])(
    "a page rendered with no session signal (an identity with no session cookie) has none as its baseline, so a later sign-in in another tab retires the scope (D-18, AL-2671 N6 PR 1: the signal has no unreadable form; addendum 1, A4: the baseline is the server's signal; later %s)",
    async (later) => {
      const mod = await load();
      await renderCarePage(mod, NO_SESSION_SCOPE);

      signInBrowserAs(later);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });

      expect(reloadDocument).toHaveBeenCalledOnce();
    },
  );

  it("retires the scope: the next request is never sent, the page gives way to the notice, and the document reloads once", async () => {
    signInBrowserAs(PERSON_A);
    const mod = await load();
    await renderCarePage(mod);

    // Another tab signs in as someone else; the session cookie is shared.
    signInBrowserAs(PERSON_B);
    let response: Response | undefined;
    await act(async () => {
      response = await mod.ownApiFetch("/api/admin/member-care/dashboard", {
        method: "POST",
        body: "{}",
      });
    });

    expect(fetchMock).not.toHaveBeenCalled();
    assert.isDefined(response);
    await expectRefusedInBrowser(response);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mod.getDocumentScope()).toBeNull();
    expect(
      screen.queryByText("care rows of the first organization"),
    ).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "Loading this page again…",
    );
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  it("retires the scope when the person signed out in another tab, on returning to the tab, with no request made", async () => {
    signInBrowserAs(PERSON_A);
    const mod = await load();
    await renderCarePage(mod);

    signInBrowserAs(null);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(
      screen.queryByText("care rows of the first organization"),
    ).toBeNull();
    expect(reloadDocument).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a person who changed before the page hydrated: the first request is never sent (D-18, fix round 1, R3: the scope carries the server's signal for the session it rendered for; addendum 1, A4: the page gives way at once)", async () => {
    // The page was rendered on the server for person A; by the time it
    // hydrates, the browser's session is person B's.
    signInBrowserAs(PERSON_B);
    const mod = await load();
    renderCareScope(mod);

    let response: Response | undefined;
    await act(async () => {
      response = await mod.ownApiFetch("/api/admin/member-care/dashboard");
    });

    expect(fetchMock).not.toHaveBeenCalled();
    assert.isDefined(response);
    await expectRefusedInBrowser(response);
    expect(
      screen.queryByText("care rows of the first organization"),
    ).toBeNull();
  });

  it("a page outside the segment still calls without a scope, as before, while the scope is not retired", async () => {
    signInBrowserAs(PERSON_A);
    const mod = await load();
    await renderCarePage(mod);

    window.history.replaceState(null, "", "/login");
    await mod.ownApiFetch("/api/auth/session");

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(sent(0).has("x-asym-tenant")).toBe(false);
    expect(sent(0).has("x-asym-assignment")).toBe(false);
  });

  it("keeps the scope of an identity the browser cannot see (no session cookie when it loaded; D-18, addendum 1, A4: the server rendered no signal for it)", async () => {
    signInBrowserAs(null);
    const mod = await load();
    await renderCarePage(mod, NO_SESSION_SCOPE);

    await mod.ownApiFetch("/api/admin/member-care/dashboard");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(sent(0).get("x-asym-assignment")).toBe(SCOPE.assignmentId);
    expect(
      screen.getByText("care rows of the first organization"),
    ).toBeTruthy();
    expect(reloadDocument).not.toHaveBeenCalled();
  });
});

describe("a refused assignment", () => {
  it("retires the scope on a response marked x-asym-scope-refused, and on no other 401 or 403", async () => {
    signInBrowserAs(PERSON_A);
    const mod = await load();
    await renderCarePage(mod);

    for (const status of [401, 403]) {
      fetchMock.mockImplementationOnce(async () =>
        Response.json({ error: "Forbidden" }, { status }),
      );
      await act(async () => {
        await mod.ownApiFetch("/api/admin/member-care/dashboard");
      });
    }

    expect(
      screen.getByText("care rows of the first organization"),
    ).toBeTruthy();
    expect(reloadDocument).not.toHaveBeenCalled();

    fetchMock.mockImplementationOnce(async () =>
      Response.json(
        { error: "Unauthorized" },
        {
          status: 401,
          headers: { "x-asym-scope-refused": "not_owned_or_inactive" },
        },
      ),
    );
    await act(async () => {
      await mod.ownApiFetch("/api/admin/member-care/dashboard");
    });

    expect(
      screen.queryByText("care rows of the first organization"),
    ).toBeNull();
    expect(reloadDocument).toHaveBeenCalledOnce();
    // Retired: the next request is answered in the browser, never sent.
    await expectRefusedInBrowser(
      await mod.ownApiFetch("/api/admin/member-care/dashboard"),
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe("the bounded reload", () => {
  it("reloads at most once; then the notice offers a way out and takes focus", async () => {
    signInBrowserAs(PERSON_A);
    const mod = await load();
    await renderCarePage(mod);
    // This address was already reloaded a moment ago, for a retired scope
    // (a crossing's claim would not bound it; JR3).
    expect(mod.claimDocumentReload("refused")).toBe(true);

    signInBrowserAs(PERSON_B);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(reloadDocument).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe(
      "This page could not load again.",
    );
    const reload = screen.getByRole("button", { name: "Reload" });
    expect(document.activeElement).toBe(reload);
    expect(
      screen.getByRole("link", { name: "Go to home" }).getAttribute("href"),
    ).toBe("/");
    expect(
      screen.queryByText("care rows of the first organization"),
    ).toBeNull();
  });

  // Check of the fix lists, JR3: a render no longer forgets the reload, so
  // a page whose first scoped call is refused every time does not reload
  // for ever (claim, reload, render, forget, refuse).
  it("render, refuse, reload, render, refuse: the second refusal does not reload", async () => {
    signInBrowserAs(PERSON_A);

    const refuse = async () =>
      Response.json(
        { error: "Unauthorized" },
        {
          status: 401,
          headers: { "x-asym-scope-refused": "not_owned_or_inactive" },
        },
      );

    const first = await load();
    await renderCarePage(first);
    fetchMock.mockImplementationOnce(refuse);
    await act(async () => {
      await first.ownApiFetch("/api/admin/member-care/dashboard");
    });
    expect(reloadDocument).toHaveBeenCalledOnce();

    // The reload: a new document at the same address renders in its scope,
    // and its first scoped call is refused again.
    cleanup();
    const second = await load();
    await renderCarePage(second);
    fetchMock.mockImplementationOnce(refuse);
    await act(async () => {
      await second.ownApiFetch("/api/admin/member-care/dashboard");
    });

    expect(reloadDocument).toHaveBeenCalledOnce();
    expect(screen.getByRole("status").textContent).toBe(
      "This page could not load again.",
    );
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  });

  it("offers the way out when the reload has not happened after a while (Stop, offline)", async () => {
    vi.useFakeTimers();

    try {
      signInBrowserAs(PERSON_A);
      const mod = await load();
      await renderCarePage(mod);
      signInBrowserAs(PERSON_B);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(reloadDocument).toHaveBeenCalledOnce();
      expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();

      act(() => {
        vi.advanceTimersByTime(6000);
      });
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("AL-2671 N6 part 3f: scope retirement clears scoped storage keys and SessionDocument hydrates without mismatch", () => {
  it.each(["login:person@example.test", "user:person"])(
    "clears an untagged %s checkout key and its paired payment only when the retiring session is alone",
    async (owner) => {
      const { clearScopedBrowserStorage } =
        await import("../../../../packages/database/document-storage-cleanup");

      const slot = "asym.checkout.gift-key.v3:legacy";
      const payment = "asym.checkout.gift-payment.v2";
      const guest = "asym.checkout.gift-key.v3:guest-legacy";
      window.localStorage.setItem(
        slot,
        JSON.stringify({ key: "held", target: `${owner}|fund:1` }),
      );
      window.localStorage.setItem(
        guest,
        JSON.stringify({ key: "guest", target: "guest|fund:1" }),
      );
      window.sessionStorage.setItem(payment, JSON.stringify({ key: "held" }));

      clearScopedBrowserStorage({ owner: "sig-1", liveOwner: "sig-2" });
      expect(window.localStorage.getItem(slot)).not.toBeNull();
      expect(window.sessionStorage.getItem(payment)).not.toBeNull();

      clearScopedBrowserStorage({ owner: "sig-1", liveOwner: null });
      expect(window.localStorage.getItem(slot)).toBeNull();
      expect(window.sessionStorage.getItem(payment)).toBeNull();
      expect(window.localStorage.getItem(guest)).not.toBeNull();
    },
  );

  it("clears scoped storage keys on scope retirement while keeping guest checkout keys and the refused-reload loop guard", async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem(
      "saved-filters-donors::user-a::tenant-a",
      JSON.stringify([{ id: "f1" }]),
    );
    window.localStorage.setItem(
      "data-table-column-sizing-donors::user-a::tenant-a",
      JSON.stringify({ name: 200 }),
    );
    window.localStorage.setItem(
      "_payloadClipboard",
      JSON.stringify({ block: 1 }),
    );
    window.localStorage.setItem("asym-staff-activity-sent", "1");
    window.localStorage.setItem("asym-staff-activity-sending", "1");
    window.localStorage.setItem("asym-staff-end-acknowledged", "1");
    window.localStorage.setItem(
      "asym.checkout.gift-key.v3:signed",
      JSON.stringify({
        key: "k-signed",
        at: Date.now(),
        handedOut: true,
        known: false,
        target: "fund:1",
        mode: "signed_in",
      }),
    );
    window.localStorage.setItem(
      "asym.checkout.gift-key.v3:guest",
      JSON.stringify({
        key: "k-guest",
        at: Date.now(),
        handedOut: true,
        known: false,
        target: "fund:1",
        mode: "guest",
      }),
    );
    window.sessionStorage.setItem(
      "asym.checkout.gift-payment.v2",
      JSON.stringify({
        key: "k-signed",
        clientSecret: "cs_signed",
        account: "acct_1",
        publishableKey: "pk_test",
        target: null,
        mode: "signed_in",
      }),
    );
    window.sessionStorage.setItem(
      "asym:document-reload",
      JSON.stringify({ [window.location.href]: Date.now() }),
    );

    signInBrowserAs(PERSON_A);
    const mod = await load();
    await renderCarePage(mod);

    signInBrowserAs(null);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(
      window.localStorage.getItem("saved-filters-donors::user-a::tenant-a"),
    ).toBeNull();
    expect(
      window.localStorage.getItem(
        "data-table-column-sizing-donors::user-a::tenant-a",
      ),
    ).toBeNull();
    expect(window.localStorage.getItem("_payloadClipboard")).toBeNull();
    expect(window.localStorage.getItem("asym-staff-activity-sent")).toBeNull();
    expect(
      window.localStorage.getItem("asym-staff-activity-sending"),
    ).toBeNull();
    expect(
      window.localStorage.getItem("asym-staff-end-acknowledged"),
    ).toBeNull();
    expect(
      window.localStorage.getItem("asym.checkout.gift-key.v3:signed"),
    ).toBeNull();
    expect(
      window.sessionStorage.getItem("asym.checkout.gift-payment.v2"),
    ).toBeNull();
    expect(window.sessionStorage.getItem("asym:document-reload")).toBeNull();
    expect(
      window.localStorage.getItem("asym.checkout.gift-key.v3:guest"),
    ).not.toBeNull();
    expect(
      window.sessionStorage.getItem("asym:document-reload-refused"),
    ).not.toBeNull();
  });

  it("Carry 9: hydrates SessionDocument after peer sign-out with zero React hydration mismatch, then shows ScopeReloadNotice and clears scoped storage", async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem(
      "saved-filters-donors::user-a::tenant-a",
      JSON.stringify([{ id: "f1" }]),
    );
    window.localStorage.setItem(
      "_payloadClipboard",
      JSON.stringify({ block: 1 }),
    );

    signInBrowserAs(PERSON_A);
    const serverMod = await load();

    const serverMarkup = renderToString(
      <serverMod.SessionDocument signal={signalOf(PERSON_A)}>
        <main>choose organization</main>
      </serverMod.SessionDocument>,
    );

    expect(serverMarkup).toContain("<main>choose organization</main>");

    signInBrowserAs(null);
    const clientMod = await load();
    const container = document.createElement("div");
    container.innerHTML = serverMarkup;
    document.body.append(container);

    const onRecoverableError = vi.fn<() => void>();

    const errorSpy = vi.spyOn(console, "error").mockReturnValue(undefined);

    let root: ReturnType<typeof hydrateRoot> | null = null;

    try {
      await act(async () => {
        root = hydrateRoot(
          container,
          <clientMod.SessionDocument signal={signalOf(PERSON_A)}>
            <main>choose organization</main>
          </clientMod.SessionDocument>,
          { onRecoverableError },
        );
      });

      expect(onRecoverableError).not.toHaveBeenCalled();

      const hydrationErrors = errorSpy.mock.calls.filter((args) =>
        args.some((arg) => isText(arg) && /hydrat/i.test(arg)),
      );

      expect(hydrationErrors).toEqual([]);

      expect(container.querySelector("main")).toBeNull();
      expect(container.querySelector('[role="status"]')).not.toBeNull();
      expect(reloadDocument).toHaveBeenCalledOnce();
      expect(
        window.localStorage.getItem("saved-filters-donors::user-a::tenant-a"),
      ).toBeNull();
      expect(window.localStorage.getItem("_payloadClipboard")).toBeNull();
    } finally {
      await act(async () => {
        root?.unmount();
      });
      container.remove();
      errorSpy.mockRestore();
    }
  });

  it("B3 & Note 1: late retirement of an old tab clears only the retiring owner's keys, protects the new donor's active checkout guard, and discards unrelated prior refused URLs", async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    const sigA = signalOf(PERSON_A);
    const sigB = signalOf(PERSON_B);

    window.localStorage.setItem(
      `saved-filters-a::${PERSON_A}::tenant-a`,
      "[1]",
    );
    window.localStorage.setItem(
      `saved-filters-b::${PERSON_B}::tenant-b`,
      "[2]",
    );
    window.localStorage.setItem(
      "asym.checkout.gift-key.v3:old-a",
      JSON.stringify({
        key: "gift-a",
        at: 1,
        handedOut: true,
        known: false,
        target: "fund:1",
        mode: "signed_in",
        owner: sigA,
      }),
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
        owner: sigB,
      }),
    );
    signInBrowserAs(PERSON_A);
    const mod = await load();
    const here = mod.opaqueReloadAddressKey(window.location.href);
    const reloadedAt = Date.now() - 1000;
    window.sessionStorage.setItem(
      "asym:document-reload-refused",
      JSON.stringify({
        "https://secret.example/org-a/private-donor-123": Date.now(),
        [here]: reloadedAt,
      }),
    );
    await renderCarePage(mod);

    signInBrowserAs(PERSON_B);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(
      window.localStorage.getItem(`saved-filters-a::${PERSON_A}::tenant-a`),
    ).toBeNull();
    expect(
      window.localStorage.getItem(`saved-filters-b::${PERSON_B}::tenant-b`),
    ).toBe("[2]");
    expect(
      window.localStorage.getItem("asym.checkout.gift-key.v3:old-a"),
    ).toBeNull();
    expect(
      window.localStorage.getItem("asym.checkout.gift-key.v3:live-b"),
    ).not.toBeNull();
    expect(
      JSON.parse(
        window.sessionStorage.getItem("asym:document-reload-refused") ?? "null",
      ),
    ).toEqual({ [here]: reloadedAt });
    expect(reloadDocument).not.toHaveBeenCalled();
  });

  it("B5: hydrating SessionDocument after peer sign-out or session replacement produces zero hydration mismatch AND synchronously blocks child effects from sending outbound reads", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      Response.json(
        { ok: true },
        {
          status: 200,
          headers: { "content-type": "text/plain;charset=UTF-8" },
        },
      ),
    );

    vi.stubGlobal("fetch", fetchSpy);

    const serverMod = await load();

    const sends: Promise<Response>[] = [];

    function EffectfulChild({
      path,
      fetcher,
    }: {
      path: string;
      fetcher: typeof serverMod.ownApiFetch;
    }) {
      useEffect(() => {
        sends.push(fetcher(path, { method: "GET" }));
      }, [fetcher, path]);

      return <main>Protected</main>;
    }

    const htmlLost = renderToString(
      <serverMod.SessionDocument signal={signalOf(PERSON_A)}>
        <EffectfulChild
          path="/api/checkout/config"
          fetcher={serverMod.ownApiFetch}
        />
      </serverMod.SessionDocument>,
    );

    signInBrowserAs(null);
    const clientLost = await load();
    const containerLost = document.createElement("div");
    containerLost.innerHTML = htmlLost;
    document.body.append(containerLost);
    const onRecoverableLost = vi.fn<() => void>();
    let rootLost: ReturnType<typeof hydrateRoot> | undefined;

    try {
      await act(async () => {
        rootLost = hydrateRoot(
          containerLost,
          <clientLost.SessionDocument signal={signalOf(PERSON_A)}>
            <EffectfulChild
              path="/api/checkout/config"
              fetcher={clientLost.ownApiFetch}
            />
          </clientLost.SessionDocument>,
          { onRecoverableError: onRecoverableLost },
        );
      });
      expect(onRecoverableLost).not.toHaveBeenCalled();
      await Promise.all(sends);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(containerLost.querySelector('[role="status"]')).not.toBeNull();
    } finally {
      act(() => rootLost?.unmount());
      containerLost.remove();
    }

    fetchSpy.mockClear();
    const serverReplaced = await load();

    const htmlReplaced = renderToString(
      <serverReplaced.BrowserSessionDocument>
        <serverReplaced.SessionDocument signal={signalOf(PERSON_A)}>
          <EffectfulChild
            path="/api/operator/mfa"
            fetcher={serverReplaced.ownApiFetch}
          />
        </serverReplaced.SessionDocument>
      </serverReplaced.BrowserSessionDocument>,
    );

    signInBrowserAs(PERSON_B);
    const clientReplaced = await load();
    const containerReplaced = document.createElement("div");
    containerReplaced.innerHTML = htmlReplaced;
    document.body.append(containerReplaced);
    const onRecoverableReplaced = vi.fn<() => void>();
    let rootReplaced: ReturnType<typeof hydrateRoot> | undefined;

    try {
      await act(async () => {
        rootReplaced = hydrateRoot(
          containerReplaced,
          <clientReplaced.BrowserSessionDocument>
            <clientReplaced.SessionDocument signal={signalOf(PERSON_A)}>
              <EffectfulChild
                path="/api/operator/mfa"
                fetcher={clientReplaced.ownApiFetch}
              />
            </clientReplaced.SessionDocument>
          </clientReplaced.BrowserSessionDocument>,
          { onRecoverableError: onRecoverableReplaced },
        );
      });
      expect(onRecoverableReplaced).not.toHaveBeenCalled();
      await Promise.all(sends);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(containerReplaced.querySelector('[role="status"]')).not.toBeNull();
    } finally {
      act(() => rootReplaced?.unmount());
      containerReplaced.remove();
    }
  });
});

describe("AL-2671 N6 part 3f notes: retirement names the person who is leaving", () => {
  const sigA = signalOf(PERSON_A);
  const sigB = signalOf(PERSON_B);
  const SCOPE_B = { ...SCOPE, userId: PERSON_B, sessionSignal: sigB };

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

  function seed() {
    window.localStorage.clear();
    window.localStorage.setItem(
      `saved-filters-a::${PERSON_A}::tenant-a`,
      "[1]",
    );
    window.localStorage.setItem(
      `saved-filters-b::${PERSON_B}::tenant-b`,
      "[2]",
    );
    window.localStorage.setItem("asym.checkout.gift-key.v3:a", giftKey(sigA));
    window.localStorage.setItem("asym.checkout.gift-key.v3:b", giftKey(sigB));
  }

  const stored = (name: string) => window.localStorage.getItem(name);

  it("a scope rendered for the person who left, under a document bound to the live person, clears that person's saved state", async () => {
    seed();
    signInBrowserAs(PERSON_B);
    const mod = await load();
    await act(async () => {
      render(
        <mod.SessionDocument signal={sigB}>
          <mod.DocumentScopeProvider scope={SCOPE}>
            <p>care rows of the first organization</p>
          </mod.DocumentScopeProvider>
        </mod.SessionDocument>,
      );
    });

    expect(stored(`saved-filters-a::${PERSON_A}::tenant-a`)).toBeNull();
    expect(stored(`saved-filters-b::${PERSON_B}::tenant-b`)).toBe("[2]");
    expect(stored("asym.checkout.gift-key.v3:a")).toBeNull();
    expect(stored("asym.checkout.gift-key.v3:b")).toBe(giftKey(sigB));
  });

  it("a server render for the new person, after the browser changed person, retires the person the document was bound to", async () => {
    seed();
    signInBrowserAs(PERSON_A);
    const mod = await load();

    const view = render(
      <mod.SessionDocument signal={sigA}>
        <p>page</p>
      </mod.SessionDocument>,
    );

    signInBrowserAs(PERSON_B);
    await act(async () => {
      view.rerender(
        <mod.SessionDocument signal={sigB}>
          <p>page</p>
        </mod.SessionDocument>,
      );
    });

    expect(stored(`saved-filters-b::${PERSON_B}::tenant-b`)).toBe("[2]");
    expect(stored("asym.checkout.gift-key.v3:a")).toBeNull();
    expect(stored("asym.checkout.gift-key.v3:b")).toBe(giftKey(sigB));
  });

  it("a scope for the new person, mounted after the browser changed person, retires the person the document was bound to", async () => {
    seed();
    signInBrowserAs(PERSON_A);
    const mod = await load();
    let show: (scope: typeof SCOPE_B) => void = () => undefined;

    function Pages() {
      const [scope, setScope] = useState<typeof SCOPE_B | null>(null);
      show = setScope;

      return scope ? (
        <mod.DocumentScopeProvider scope={scope}>
          <p>portal</p>
        </mod.DocumentScopeProvider>
      ) : (
        <p>home</p>
      );
    }

    render(
      <mod.SessionDocument signal={sigA}>
        <Pages />
      </mod.SessionDocument>,
    );

    signInBrowserAs(PERSON_B);
    await act(async () => {
      show(SCOPE_B);
    });

    expect(stored(`saved-filters-b::${PERSON_B}::tenant-b`)).toBe("[2]");
    expect(stored("asym.checkout.gift-key.v3:a")).toBeNull();
    expect(stored("asym.checkout.gift-key.v3:b")).toBe(giftKey(sigB));
  });
});
