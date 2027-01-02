// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setBrowserCookie } from "./clear-clipboard-reset";
import { observeDocumentLoads } from "../../apps/donor/donor-policy-navigation-fixture";

const router = {
  bfcacheId: "close-account",
  back: vi.fn(),
  forward: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
};

const CLOSE = "POST /api/auth/account-closure";
const CLOSED = "Your account is closed";
const OWNER = "session-of-owner";
const OTHER = "session-of-someone-else";

const closed = (stopsMonthlyGifts = true) =>
  Response.json({ ok: true, status: "closed", stopsMonthlyGifts });

const refusal = (code: string, status = 503) =>
  Response.json(
    { ok: false, code, error: "Your account is still open." },
    { status },
  );

function signIn(signal: string) {
  setBrowserCookie(`asym-session=${signal}; path=/`);
}

const storedInTab = () => JSON.stringify(Object.entries(window.sessionStorage));

function signOut() {
  setBrowserCookie("asym-session=; path=/; max-age=0");
}

async function openSettings() {
  vi.resetModules();
  signIn(OWNER);
  const cookieStore = new EventTarget();
  vi.stubGlobal("cookieStore", cookieStore);
  const { loadDocument, reload } = observeDocumentLoads();
  let answer = Promise.withResolvers<Response>();
  const closeRequests = vi.fn<() => void>();

  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(
        input instanceof Request ? input : new URL(input, location.href),
        init,
      );

      const key = `${request.method} ${new URL(request.url).pathname.replace(/^\/missionary/, "")}`;

      if (key === "GET /api/auth/account-closure") {
        return Response.json({ available: true });
      }

      if (key === CLOSE) {
        closeRequests();

        return await answer.promise;
      }

      return Response.json({ ok: true, delivery: "sent" });
    }),
  );

  const [{ ScopeReloadNotices }, { SessionDocument }, { CloseAccount }] =
    await Promise.all([
      import("../../../../packages/ui/components/scope-reload-notices"),
      import("../../../../packages/database/document-scope"),
      import("../../../../packages/ui/components/auth/close-account"),
    ]);

  render(
    <ScopeReloadNotices>
      <SessionDocument signal={OWNER}>
        <CloseAccount />
      </SessionDocument>
    </ScopeReloadNotices>,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Send a code" }));
  fireEvent.change(
    await screen.findByRole("textbox", { name: "Code from the email" }),
    { target: { value: "12345678" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Check code" }));
  await screen.findByRole("alertdialog");

  return {
    async press() {
      answer = Promise.withResolvers<Response>();
      const before = closeRequests.mock.calls.length;
      fireEvent.click(screen.getByRole("button", { name: "Close my account" }));
      await waitFor(() =>
        expect(closeRequests).toHaveBeenCalledTimes(before + 1),
      );
    },
    sessionBecomes: (signal: string | null) =>
      act(async () => {
        if (signal === null) {
          signOut();
        } else {
          signIn(signal);
        }

        cookieStore.dispatchEvent(new Event("change"));
      }),
    answered: (response: Response) =>
      act(async () => {
        answer.resolve(response);
        await answer.promise;
      }),
    lost: () =>
      act(async () => {
        answer.reject(new TypeError("offline"));
        await answer.promise.catch(() => null);
      }),
    loads: () => loadDocument.mock.calls,
    reloads: () => reload.mock.calls.length,
  };
}

type Settings = Awaited<ReturnType<typeof openSettings>>;

async function leftFor(settings: Settings): Promise<string> {
  await waitFor(() => expect(settings.loads()).toHaveLength(1));
  const [[href, options] = ["", null]] = settings.loads();
  expect(options).toEqual({ replace: true });
  expect(settings.reloads()).toBe(0);

  return href;
}

async function openSignIn(
  href: string,
  kind: "shared" | "organization" = "shared",
) {
  cleanup();
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => Response.json({ user: null, roles: {} })),
  );
  window.history.replaceState(null, "", href);

  const [
    { ScopeReloadNotices },
    { LoginScreen },
    { EmailFirstScreen },
    { QueryClient, QueryClientProvider },
    { runSessionChangeCleanups },
  ] = await Promise.all([
    import("../../../../packages/ui/components/scope-reload-notices"),
    import("../../../../packages/ui/components/auth/LoginScreen"),
    import("../../../../packages/ui/components/auth/EmailFirstScreen"),
    import("../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js"),
    import("../../../../packages/auth/client-session"),
  ]);

  await act(async () => {
    render(
      <AppRouterContext.Provider value={router}>
        <QueryClientProvider client={new QueryClient()}>
          <ScopeReloadNotices>
            {kind === "shared" ? (
              <LoginScreen appId="donor" nextPath={null} demoOnly={false} />
            ) : (
              <EmailFirstScreen
                organization="Hope Mission"
                title="Sign in to Hope Mission"
                subtitle="Access your donor account"
                nextPath={null}
                codeAsked={false}
              />
            )}
          </ScopeReloadNotices>
        </QueryClientProvider>
      </AppRouterContext.Provider>,
    );
  });

  return { runSessionChangeCleanups };
}

beforeEach(() => window.sessionStorage.clear());

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  signOut();
  window.history.replaceState(null, "", "/");
});

describe("the confirmation after the sign-in is gone", () => {
  it.each(["shared", "organization"] as const)(
    "is on the %s sign-in page when the cookies clear before the answer is read",
    async (kind) => {
      const settings = await openSettings();
      await settings.press();
      const body = new TransformStream<Uint8Array, Uint8Array>();
      await settings.answered(new Response(body.readable, { status: 200 }));
      await settings.sessionBecomes(null);
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(settings.loads()).toEqual([]);
      expect(settings.reloads()).toBe(0);

      const writer = body.writable.getWriter();
      await act(async () => {
        await writer.write(
          new TextEncoder().encode(
            '{"ok":true,"status":"closed","stopsMonthlyGifts":true}',
          ),
        );
        await writer.close();
      });

      const href = await leftFor(settings);
      expect(href).toMatch(/^\/login\?/);
      await openSignIn(href, kind);
      const notice = screen.getByText(CLOSED).closest('[role="status"]');
      expect(notice?.textContent).toMatch(/monthly gift.*being stopped/);
      expect(document.activeElement).toBe(notice);
    },
  );

  it("leaves once when the cookies clear after the answer", async () => {
    const settings = await openSettings();
    await settings.press();
    await settings.answered(closed(false));
    const href = await leftFor(settings);
    await settings.sessionBecomes(null);
    expect(settings.loads()).toHaveLength(1);
    expect(settings.reloads()).toBe(0);
    await openSignIn(href);
    expect(screen.getByText(CLOSED)).toBeDefined();
    expect(document.body.textContent).not.toMatch(/monthly gift/);
  });

  it("keeps to the app's own base path", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    const settings = await openSettings();
    await settings.press();
    await settings.answered(closed());
    const href = await leftFor(settings);
    expect(href).toMatch(/^\/missionary\/login\?/);
  });

  it("puts nothing personal in the address or the tab's storage", async () => {
    const settings = await openSettings();
    await settings.press();
    await settings.answered(closed());
    const href = await leftFor(settings);
    const kept = storedInTab();
    expect(`${href}${kept}`).not.toContain(OWNER);
    expect(href).not.toMatch(/closed|gift/);
  });

  it("says nothing at an address that no closure in this tab gave", async () => {
    const settings = await openSettings();
    await settings.press();
    await settings.answered(closed());
    const href = await leftFor(settings);

    await openSignIn("/login?reason=signed_out");
    expect(screen.queryByText(CLOSED)).toBeNull();

    await openSignIn(`${href}0`);
    expect(screen.queryByText(CLOSED)).toBeNull();

    window.sessionStorage.clear();
    await openSignIn(href);
    expect(screen.queryByText(CLOSED)).toBeNull();
  });

  it("survives a reload, and ends with the next sign-in", async () => {
    const settings = await openSettings();
    await settings.press();
    await settings.answered(closed());
    await settings.sessionBecomes(null);
    const href = await leftFor(settings);
    await openSignIn(href);
    await openSignIn(href);
    expect(screen.getByText(CLOSED)).toBeDefined();

    const { runSessionChangeCleanups } = await openSignIn(href);
    act(() => runSessionChangeCleanups());
    expect(screen.queryByText(CLOSED)).toBeNull();
    await openSignIn(href);
    expect(screen.queryByText(CLOSED)).toBeNull();
  });

  it("is never shown to a browser that is signed in, and not for long", async () => {
    const settings = await openSettings();
    await settings.press();
    await settings.answered(closed());
    await settings.sessionBecomes(null);
    const href = await leftFor(settings);

    signIn(OTHER);
    await openSignIn(href);
    expect(screen.queryByText(CLOSED)).toBeNull();

    signOut();
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] });
    await openSignIn(href);
    expect(screen.queryByText(CLOSED)).toBeNull();
  });

  it("leaves nothing for another person who signed in meanwhile", async () => {
    const settings = await openSettings();
    await settings.press();
    await settings.sessionBecomes(OTHER);
    await settings.answered(closed());
    await waitFor(() => expect(settings.reloads()).toBe(1));
    expect(settings.loads()).toEqual([]);
    expect(screen.queryByText(CLOSED)).toBeNull();
    expect(storedInTab()).not.toContain("closed");
  });
});

describe("a close whose answer never came", () => {
  it("says on the sign-in page that the account may be closed", async () => {
    const settings = await openSettings();
    await settings.press();
    await settings.sessionBecomes(null);
    await settings.lost();
    const href = await leftFor(settings);
    await openSignIn(href);
    expect(screen.queryByText(CLOSED)).toBeNull();
    expect(screen.getByText(/may already be closed/)).toBeDefined();
  });

  it("reloads for a person who signed out elsewhere before a plain refusal", async () => {
    const settings = await openSettings();
    await settings.press();
    await settings.sessionBecomes(null);
    await settings.answered(refusal("ACCOUNT_CLOSURE_SIGNED_OUT", 401));
    await waitFor(() => expect(settings.reloads()).toBe(1));
    expect(settings.loads()).toEqual([]);
  });

  it("still reloads for a changed sign-in after a refused close", async () => {
    const settings = await openSettings();
    await settings.press();
    await settings.answered(refusal("ACCOUNT_CLOSURE_LAST_ADMINISTRATOR", 409));
    expect(settings.reloads()).toBe(0);
    await settings.sessionBecomes(null);
    expect(settings.reloads()).toBe(1);
    expect(settings.loads()).toEqual([]);
  });
});
