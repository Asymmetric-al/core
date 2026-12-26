// @vitest-environment jsdom
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { startTransition } from "react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { subscribeToClientAuthState } from "../../../../packages/auth/client-session";
import { getQueryClient } from "../../../../packages/database/providers";
import { LoginScreen } from "../../../../packages/ui/components/auth/LoginScreen";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";

import type { ClientAuthState } from "../../../../packages/auth/client-session";

const router = {
  replace: vi.fn(),
  refresh: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  push: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "sign-in",
};

type Sent = { url: string; method: string; body: unknown };

function coreRoutes(answers: {
  availability?: () => Promise<Response>;
  profile?: () => Promise<Response>;
  signIn?: () => Promise<Response> | Response;
  session?: () => Promise<Response> | Response;
  demo?: () => Promise<Response> | Response;
}) {
  const sent: Sent[] = [];

  const fetch = vi.fn(
    async (
      input: string | URL,
      init?: { method?: string; body?: string | null },
    ) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body;
      sent.push({
        url,
        method,
        body:
          body === undefined || body === null || body === ""
            ? null
            : JSON.parse(body),
      });

      if (url.endsWith("/api/auth/sign-in") && method === "POST") {
        return await (answers.signIn ?? (() => Response.json({ ok: true })))();
      }

      if (url.endsWith("/api/auth/session")) {
        return await (
          answers.session ?? (() => Response.json({ user: null }))
        )();
      }

      if (url.endsWith("/api/auth/session?profile=1")) {
        return (
          (await answers.profile?.()) ??
          Response.json({ user: null, profile: null })
        );
      }

      if (url.endsWith("/api/auth/demo-account")) {
        if (method === "POST") {
          return (await answers.demo?.()) ?? Response.json({ ok: true });
        }

        if (method === "GET") {
          return (
            (await answers.availability?.()) ?? Response.json({ roles: {} })
          );
        }
      }

      throw new Error(`Unexpected request from the sign-in screen: ${url}`);
    },
  );

  return { fetch, sent };
}

function holdLoginReads() {
  let release: () => void;

  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });

  return {
    availability: async () => {
      await ready;

      return Response.json({ roles: { donor: true } });
    },
    session: async () => {
      await ready;

      return Response.json({ user: null });
    },
    finish: () => {
      release();

      return ready;
    },
  };
}

function renderLogin(
  nextPath: string | null = "/donor-dashboard",
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
) {
  return render(
    <AppRouterContext value={router}>
      <QueryClientProvider client={client}>
        <LoginScreen appId="donor" nextPath={nextPath} demoOnly={false} />
      </QueryClientProvider>
    </AppRouterContext>,
  );
}

function signIn(view: ReturnType<typeof render>) {
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "fixture@example.test" },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: "fixture-password" },
  });
  act(() => {
    const form = view.container.querySelector("form");
    assert.isNotNull(form);
    form.requestSubmit();
  });
}

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the sign-in screen goes through Core (AL-2671 N4 PR 1)", () => {
  it("offers donor demo access when the first signed-out profile clears pending login queries", async ({
    onTestFinished,
  }) => {
    const reads = holdLoginReads();
    const routes = coreRoutes(reads);
    const client = getQueryClient();
    const demoKey = ["auth", "demo-availability", "donor"];

    vi.stubGlobal("fetch", routes.fetch);
    onTestFinished(() => client.clear());
    renderLogin("/donor-dashboard", client);

    const initial = client.getQueryCache().find({ queryKey: demoKey });

    expect(initial?.state.fetchStatus).toBe("fetching");

    const onState = vi.fn<(state: ClientAuthState) => void>();

    onTestFinished(subscribeToClientAuthState(onState));
    await waitFor(() =>
      expect(onState).toHaveBeenCalledWith({
        user: null,
        profile: null,
        loading: false,
      }),
    );
    expect(client.getQueryCache().getAll()).not.toContain(initial);

    await act(reads.finish);

    const button = await screen.findByRole("button", { name: "Demo access" });

    expect(router.replace).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/donor-dashboard"),
    );
    expect(router.replace).toHaveBeenCalledOnce();
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(routes.sent.filter(({ method }) => method === "POST")).toEqual([
      {
        url: "/api/auth/demo-account",
        method: "POST",
        body: { role: "donor" },
      },
    ]);
  });

  it("uses a fresh session and role after a clear, even when the old reads finish last", async () => {
    const reads = holdLoginReads();

    const availability = vi
      .fn<() => Promise<Response>>()
      .mockImplementationOnce(reads.availability)
      .mockResolvedValueOnce(Response.json({ roles: { missionary: true } }));

    const session = vi
      .fn<() => Promise<Response>>()
      .mockImplementationOnce(reads.session)
      .mockResolvedValueOnce(
        Response.json({ user: { id: "signed-in", email: null } }),
      );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    vi.stubGlobal("fetch", coreRoutes({ availability, session }).fetch);
    renderLogin("/donor-dashboard/giving", client);
    expect(availability).toHaveBeenCalledOnce();
    expect(session).toHaveBeenCalledOnce();

    act(() => client.clear());
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/donor-dashboard/giving"),
    );
    await act(reads.finish);
    expect(availability).toHaveBeenCalledTimes(2);
    expect(session).toHaveBeenCalledTimes(2);

    expect(client.getQueryData(["auth", "demo-availability", "donor"])).toBe(
      false,
    );
    expect(client.getQueryData(["auth", "session-existing"])).toEqual({
      id: "signed-in",
      email: null,
    });
    expect(screen.queryByRole("button", { name: "Demo access" })).toBeNull();
    expect(router.replace).toHaveBeenCalledOnce();
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("reconnects a removed session without disturbing completed demo availability", async () => {
    const reads = holdLoginReads();

    const session = vi
      .fn<() => Promise<Response>>()
      .mockImplementationOnce(reads.session)
      .mockResolvedValueOnce(
        Response.json({ user: { id: "new", email: null } }),
      );

    const availability = vi.fn(async () =>
      Response.json({ roles: { donor: true } }),
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    vi.stubGlobal("fetch", coreRoutes({ availability, session }).fetch);
    renderLogin("/donor-dashboard", client);
    await screen.findByRole("button", { name: "Demo access" });
    act(() => client.removeQueries({ queryKey: ["auth", "session-existing"] }));
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/donor-dashboard"),
    );
    await act(reads.finish);

    expect(session).toHaveBeenCalledTimes(2);
    expect(availability).toHaveBeenCalledOnce();
    expect(router.replace).toHaveBeenCalledOnce();
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("keeps a completed offer when an email edit interrupts a cache clear", async () => {
    const session = vi.fn(async () => Response.json({ user: null }));

    const availability = vi.fn(async () =>
      Response.json({ roles: { donor: true } }),
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    vi.stubGlobal("fetch", coreRoutes({ availability, session }).fetch);
    renderLogin("/donor-dashboard", client);
    const button = await screen.findByRole("button", { name: "Demo access" });
    act(() => {
      startTransition(() => client.clear());
      fireEvent.change(screen.getByLabelText("Email"), {
        target: { value: "reader@example.com" },
      });
    });
    await waitFor(() => expect(session).toHaveBeenCalledTimes(2));
    expect(availability).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Demo access" })).toBe(button);
  });

  it("replaces an invalidated offer when cleanup interrupts its refresh", async () => {
    const reads = holdLoginReads();

    const availability = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ roles: { donor: true } }))
      .mockImplementationOnce(reads.availability)
      .mockResolvedValueOnce(Response.json({ roles: { donor: false } }));

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    vi.stubGlobal("fetch", coreRoutes({ availability }).fetch);
    renderLogin("/donor-dashboard", client);
    await screen.findByRole("button", { name: "Demo access" });

    const key = ["auth", "demo-availability", "donor"];
    const refresh = client.invalidateQueries({ queryKey: key });
    expect(availability).toHaveBeenCalledTimes(2);
    act(() => client.clear());
    await waitFor(() => expect(client.getQueryData(key)).toBe(false));
    await act(reads.finish);
    await refresh;

    expect(availability).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("button", { name: "Demo access" })).toBeNull();
  });

  it("sends the email and password to Core's sign-in route only, then continues to the page asked for", async () => {
    const routes = coreRoutes({});
    vi.stubGlobal("fetch", routes.fetch);
    const view = renderLogin();
    signIn(view);

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/donor-dashboard"),
    );
    expect(router.refresh).toHaveBeenCalledOnce();

    const passwordSends = routes.sent.filter((request) =>
      JSON.stringify(request.body ?? "").includes("fixture-password"),
    );

    expect(passwordSends).toEqual([
      {
        url: "/api/auth/sign-in",
        method: "POST",
        body: { email: "fixture@example.test", password: "fixture-password" },
      },
    ]);
  });

  it("shows Core's own answer to a refusal and stays on the form", async () => {
    vi.stubGlobal(
      "fetch",
      coreRoutes({
        signIn: () =>
          Response.json(
            {
              ok: false,
              code: "SIGN_IN_REFUSED",
              error: "We couldn’t sign you in with that email and password.",
            },
            { status: 401 },
          ),
      }).fetch,
    );
    const view = renderLogin();
    signIn(view);

    await expect(
      screen.findByText(
        "We couldn’t sign you in with that email and password.",
      ),
    ).resolves.toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("says sign-in is unavailable when Core's route cannot be reached, without a technical message", async () => {
    vi.stubGlobal(
      "fetch",
      coreRoutes({
        signIn: () => {
          throw new TypeError("Failed to fetch");
        },
      }).fetch,
    );
    const view = renderLogin();
    signIn(view);

    await expect(screen.findByText("Unable to sign in.")).resolves.toBeTruthy();
    expect(screen.queryByText(/failed to fetch/i)).toBeNull();
  });

  describe("marks the fields invalid only when Core refuses the email and password (UI-076)", () => {
    function fields() {
      return [
        screen.getByLabelText("Email"),
        screen.getByLabelText("Password"),
      ];
    }

    it.each([
      [
        "SIGN_IN_REFUSED",
        401,
        "We couldn’t sign you in with that email and password.",
      ],
      ["SIGN_IN_INVALID", 400, "Enter your email and password to sign in."],
    ] as const)(
      "marks both fields when Core refuses the pair with %s, without saying which one",
      async (code, status, error) => {
        vi.stubGlobal(
          "fetch",
          coreRoutes({
            signIn: () => Response.json({ ok: false, code, error }, { status }),
          }).fetch,
        );
        signIn(renderLogin());

        const alert = await screen.findByRole("alert");

        for (const field of fields()) {
          expect(field.getAttribute("aria-invalid")).toBe("true");
          expect(field.getAttribute("aria-describedby")).toBe(alert.id);
        }
      },
    );

    it.each([
      [
        "an outage",
        () =>
          Response.json(
            {
              ok: false,
              code: "SIGN_IN_UNAVAILABLE",
              error:
                "Sign-in isn’t available right now. Try again in a few minutes.",
            },
            { status: 503 },
          ),
      ],
      [
        "an unreachable route",
        () => {
          throw new TypeError("Failed to fetch");
        },
      ],
    ])("leaves the fields unmarked after %s", async (_name, answer) => {
      vi.stubGlobal("fetch", coreRoutes({ signIn: answer }).fetch);
      signIn(renderLogin());

      const alert = await screen.findByRole("alert");

      for (const field of fields()) {
        expect(field.getAttribute("aria-invalid")).toBeNull();
        expect(field.getAttribute("aria-describedby")).toBe(alert.id);
      }
    });

    it("clears credential marks when a pending demo request reports an outage", async () => {
      const demo = Promise.withResolvers<Response>();
      vi.stubGlobal(
        "fetch",
        coreRoutes({
          availability: async () => Response.json({ roles: { donor: true } }),
          demo: () => demo.promise,
          signIn: () =>
            Response.json(
              { ok: false, code: "SIGN_IN_REFUSED", error: "Sign-in refused." },
              { status: 401 },
            ),
        }).fetch,
      );
      const view = renderLogin();
      fireEvent.click(
        await screen.findByRole("button", { name: "Demo access" }),
      );
      signIn(view);
      await screen.findByText("Sign-in refused.");

      for (const field of fields()) {
        expect(field.getAttribute("aria-invalid")).toBe("true");
      }

      demo.resolve(
        Response.json(
          { ok: false, error: "Demo login unavailable." },
          { status: 503 },
        ),
      );
      await screen.findByText("Demo login unavailable.");

      for (const field of fields()) {
        expect(field.getAttribute("aria-invalid")).toBeNull();
      }
    });

    it("leaves the fields unmarked when demo access fails", async () => {
      vi.stubGlobal(
        "fetch",
        coreRoutes({
          availability: async () => Response.json({ roles: { donor: true } }),
          demo: () =>
            Response.json(
              { ok: false, error: "Demo login unavailable." },
              { status: 503 },
            ),
        }).fetch,
      );
      renderLogin();

      fireEvent.click(
        await screen.findByRole("button", { name: "Demo access" }),
      );

      await expect(screen.findByRole("alert")).resolves.toBeTruthy();

      for (const field of fields()) {
        expect(field.getAttribute("aria-invalid")).toBeNull();
      }
    });
  });

  it("reads an existing session from Core's session route, never the provider, and continues", async () => {
    const routes = coreRoutes({
      session: () => Response.json({ user: { id: "signed-in", email: null } }),
    });

    vi.stubGlobal("fetch", routes.fetch);
    renderLogin("/donor-dashboard/giving");

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/donor-dashboard/giving"),
    );
    expect(routes.sent.some(({ url }) => url === "/api/auth/session")).toBe(
      true,
    );
  });
});

function pendingResponse() {
  let finish: (response: Response | PromiseLike<Response>) => void;

  const promise = new Promise<Response>((resolve) => {
    finish = resolve;
  });

  return {
    promise,
    resolve: (response: Response | PromiseLike<Response>) => finish(response),
  };
}

function demoButton() {
  return screen.queryByRole("button", { name: /demo access/i });
}

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function renderMissionaryLogin({ offline = false } = {}) {
  vi.resetModules();

  const { getQueryClient: getFreshClient } =
    await import("../../../../packages/database/providers");

  const { LoginScreen: FreshLoginScreen } =
    await import("../../../../packages/ui/components/auth/LoginScreen");

  const { SessionRetainedDraftProvider } =
    await import("../../../../packages/ui/hooks/retained-draft");

  vi.useFakeTimers();
  const client = getFreshClient();
  client.setQueryData(["previous"], "must be cleared");
  const profile = pendingResponse();
  const demo = pendingResponse();
  const availability = vi.fn(async () => (await demo.promise).clone());

  const { fetch } = coreRoutes({
    availability,
    profile: () => profile.promise,
  });

  vi.stubGlobal("fetch", fetch);

  if (offline) {
    onlineManager.setOnline(false);
  }

  const view = render(
    <FreshLoginScreen
      appId="missionary"
      nextPath="/settings"
      demoOnly={false}
    />,
    {
      wrapper: ({ children }) => (
        <AppRouterContext value={router}>
          <QueryClientProvider client={client}>
            <SessionRetainedDraftProvider>
              {children}
            </SessionRetainedDraftProvider>
          </QueryClientProvider>
        </AppRouterContext>
      ),
    },
  );

  await settle();
  expect(screen.getByRole("heading", { name: /sign in/i })).toBeTruthy();
  expect(demoButton()).toBeNull();

  async function finishSignedOutRead() {
    profile.resolve(Response.json({ user: null }));
    await settle();
    expect(client.getQueryData(["previous"])).toBeUndefined();
  }

  function switchToDonor() {
    const donor = pendingResponse();
    availability.mockReturnValueOnce(donor.promise);
    view.rerender(
      <FreshLoginScreen appId="donor" nextPath={null} demoOnly={false} />,
    );

    return donor;
  }

  return { demo, availability, finishSignedOutRead, switchToDonor };
}

describe("Demo Access on the full sign-in screen", () => {
  it("shows a valid result that arrives after the initial signed-out read clears the cache", async () => {
    const { demo, availability, finishSignedOutRead } =
      await renderMissionaryLogin();

    expect(availability).toHaveBeenCalledOnce();
    await finishSignedOutRead();
    expect(availability).toHaveBeenCalledTimes(2);
    expect(demoButton()).toBeNull();
    demo.resolve(Response.json({ availableRoles: { missionary: true } }));
    await settle();
    expect(demoButton()).toBeTruthy();
  });

  it("keeps a valid result through an email edit when the signed-out read finishes second", async () => {
    const { demo, availability, finishSignedOutRead } =
      await renderMissionaryLogin();

    demo.resolve(Response.json({ availableRoles: { missionary: true } }));
    await settle();
    const button = screen.getByRole("button", { name: /demo access/i });
    await finishSignedOutRead();
    expect(demoButton()).toBe(button);
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "reader@example.com" },
    });
    expect(demoButton()).toBe(button);
    expect(availability).toHaveBeenCalledOnce();
  });

  it("can finish the availability check when the page starts offline", async () => {
    const { demo, availability } = await renderMissionaryLogin({
      offline: true,
    });

    expect(availability).not.toHaveBeenCalled();
    onlineManager.setOnline(true);
    await settle();
    expect(availability).toHaveBeenCalledOnce();
    demo.resolve(Response.json({ availableRoles: { missionary: true } }));
    await settle();
    expect(demoButton()).toBeTruthy();
  });

  it("ignores a late result for the previous role until the current role is available", async () => {
    const { demo, switchToDonor } = await renderMissionaryLogin();
    const donor = switchToDonor();
    demo.resolve(Response.json({ availableRoles: { missionary: true } }));
    await settle();
    expect(demoButton()).toBeNull();
    donor.resolve(Response.json({ roles: { donor: true } }));
    await settle();
    expect(demoButton()).toBeTruthy();
  });

  it.each([
    [
      "explicitly unavailable",
      () => Response.json({ availableRoles: { missionary: false } }),
    ],
    [
      "an explicit roles refusal with a positive fallback",
      () =>
        Response.json({
          roles: { missionary: false },
          availableRoles: { missionary: true },
        }),
    ],
    [
      "an empty primary role map with an enabled fallback",
      () => Response.json({ roles: {}, availableRoles: { missionary: true } }),
    ],
    [
      "a truthy non-boolean for the requested role",
      () => Response.json({ roles: { missionary: 1 } }),
    ],
    ["another role only", () => Response.json({ roles: { donor: true } })],
    [
      "a non-boolean value",
      () => Response.json({ availableRoles: { missionary: "false" } }),
    ],
    [
      "an HTTP error",
      () => Response.json({ roles: { missionary: true } }, { status: 503 }),
    ],
    ["malformed JSON", () => new Response("{")],
    ["a network error", () => Promise.reject(new TypeError("offline"))],
  ] as const)("hides the option for %s", async (_, answer) => {
    const { demo } = await renderMissionaryLogin();
    demo.resolve(answer());
    await settle();
    expect(demoButton()).toBeNull();
  });
});
