// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { subscribeToClientAuthState } from "../../../../packages/auth/client-session";
import { getQueryClient } from "../../../../packages/database/providers";
import { LoginScreen } from "../../../../packages/ui/components/auth/LoginScreen";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";

import type { ClientAuthState } from "../../../../packages/auth/client-session";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

type Sent = { url: string; method: string; body: unknown };

function coreRoutes(answers: {
  availability?: () => Promise<Response>;
  signIn?: () => Promise<Response> | Response;
  session?: () => Promise<Response> | Response;
}) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    sent.push({
      url,
      method,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    if (url.endsWith("/api/auth/sign-in") && method === "POST")
      return (answers.signIn ?? (() => Response.json({ ok: true })))();
    if (url.endsWith("/api/auth/session"))
      return (answers.session ?? (() => Response.json({ user: null })))();

    if (url.endsWith("/api/auth/session?profile=1")) {
      return Response.json({ user: null, profile: null });
    }

    if (url.endsWith("/api/auth/demo-account")) {
      if (method === "POST") {
        return Response.json({ ok: true });
      }

      return (await answers.availability?.()) ?? Response.json({ roles: {} });
    }

    throw new Error(`Unexpected request from the sign-in screen: ${url}`);
  });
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
    <QueryClientProvider client={client}>
      <LoginScreen appId="donor" nextPath={nextPath} demoOnly={false} />
    </QueryClientProvider>,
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
    view.container.querySelector("form")!.requestSubmit();
  });
}

beforeEach(() => {
  vi.resetAllMocks();
});
afterEach(() => {
  cleanup();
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
      .mockResolvedValueOnce(Response.json({ user: { id: "signed-in" } }));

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
    });
    expect(screen.queryByRole("button", { name: "Demo access" })).toBeNull();
    expect(router.replace).toHaveBeenCalledOnce();
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("sends the email and password to Core's sign-in route only, then continues to the page asked for", async () => {
    const routes = coreRoutes({});
    vi.stubGlobal("fetch", routes.fetch);
    const view = renderLogin();
    signIn(view);

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/donor-dashboard"),
    );
    expect(router.refresh).toHaveBeenCalledTimes(1);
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

    expect(
      await screen.findByText(
        "We couldn’t sign you in with that email and password.",
      ),
    ).toBeTruthy();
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

    expect(await screen.findByText("Unable to sign in.")).toBeTruthy();
    expect(screen.queryByText(/failed to fetch/i)).toBeNull();
  });

  it("reads an existing session from Core's session route, never the provider, and continues", async () => {
    const routes = coreRoutes({
      session: () => Response.json({ user: { id: "signed-in" } }),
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
