// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  onlineManager,
  QueryClientProvider,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));

async function renderLogin({ offline = false } = {}) {
  vi.resetModules();
  const { getQueryClient } =
    await import("../../../../packages/database/providers");
  const { LoginScreen } =
    await import("../../../../packages/ui/components/auth/LoginScreen");
  const { SessionRetainedDraftProvider } =
    await import("../../../../packages/ui/hooks/retained-draft");

  vi.useFakeTimers();
  const client = getQueryClient();
  client.setQueryData(["previous"], "must be cleared");
  const profile = Promise.withResolvers<Response>();
  const demo = Promise.withResolvers<Response>();
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") {
      switch (String(input)) {
        case "/api/auth/session?profile=1":
          return profile.promise;
        case "/api/auth/session":
          return Response.json({ user: null });
        case "/api/auth/demo-account":
          return demo.promise;
      }
    }
    throw new Error(`Unexpected login request: ${String(input)}`);
  });
  vi.stubGlobal("fetch", fetch);
  if (offline) onlineManager.setOnline(false);
  const view = render(
    <LoginScreen appId="missionary" nextPath="/settings" demoOnly={false} />,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <SessionRetainedDraftProvider>
            {children}
          </SessionRetainedDraftProvider>
        </QueryClientProvider>
      ),
    },
  );
  await settle();
  expect(screen.getByRole("heading", { name: /sign in/i })).toBeTruthy();
  if (offline) {
    expect(demoButton()).toBeNull();
    onlineManager.setOnline(true);
    await settle();
  }
  expect(fetch).toHaveBeenCalledWith(
    "/api/auth/demo-account",
    expect.objectContaining({ method: "GET" }),
  );
  expect(demoButton()).toBeNull();

  async function finishSignedOutRead() {
    profile.resolve(Response.json({ user: null }));
    await settle();
    expect(client.getQueryData(["previous"])).toBeUndefined();
  }

  function switchToDonor() {
    const donor = Promise.withResolvers<Response>();
    fetch.mockReturnValueOnce(donor.promise);
    view.rerender(
      <LoginScreen appId="donor" nextPath={null} demoOnly={false} />,
    );
    return donor;
  }

  return { demo, fetch, finishSignedOutRead, switchToDonor };
}

function demoButton() {
  return screen.queryByRole("button", { name: /demo access/i });
}

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Demo Access on the full sign-in screen", () => {
  it("shows a valid result that arrives after the initial signed-out read clears the cache", async () => {
    const { demo, finishSignedOutRead } = await renderLogin();
    await finishSignedOutRead();
    expect(demoButton()).toBeNull();
    demo.resolve(Response.json({ availableRoles: { missionary: true } }));
    await settle();
    expect(demoButton()).toBeTruthy();
  });

  it("keeps a valid result through an email edit when the signed-out read finishes second", async () => {
    const { demo, fetch, finishSignedOutRead } = await renderLogin();
    demo.resolve(Response.json({ availableRoles: { missionary: true } }));
    await settle();
    expect(demoButton()).toBeTruthy();
    await finishSignedOutRead();
    expect(demoButton()).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "reader@example.com" },
    });
    expect(demoButton()).toBeTruthy();
    expect(
      fetch.mock.calls.filter(([url]) => url === "/api/auth/demo-account"),
    ).toHaveLength(1);
  });

  it("can finish the availability check when the page starts offline", async () => {
    const { demo } = await renderLogin({ offline: true });
    demo.resolve(Response.json({ availableRoles: { missionary: true } }));
    await settle();
    expect(demoButton()).toBeTruthy();
  });

  it("ignores a late result for the previous role until the current role is available", async () => {
    const { demo, switchToDonor } = await renderLogin();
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
    const { demo } = await renderLogin();
    demo.resolve(answer());
    await settle();
    expect(demoButton()).toBeNull();
  });
});
