// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render as renderScreen,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  registerSessionChangeCleanup,
  runSessionChangeCleanups,
} from "../../../../packages/auth/client-session";
import { PayloadClipboardGuard } from "../../../../apps/admin/src/cms-ui/web-studio/shell/payload-clipboard";
import { LoginScreen } from "../../../../packages/ui/components/auth/LoginScreen";
import { OrganizationChoiceSubmit } from "../../../../packages/ui/components/auth/organization-choice-submit";
import { ResetPasswordScreen } from "../../../../packages/ui/components/auth/ResetPasswordScreen";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { readBrowserSessionSignal } from "../../../../packages/database/document-session";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import { browserSessionCookiePolicy } from "../../../../packages/database/session-cookie";
import { clearClipboardReset, setBrowserCookie } from "./clear-clipboard-reset";
import { observeDocumentLoads } from "../../apps/donor/donor-policy-navigation-fixture";

const router = {
  bfcacheId: "auth-screen",
  back: vi.fn(),
  forward: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
};

function render(screenElement: React.ReactElement) {
  return renderScreen(screenElement, {
    wrapper: ({ children }) => (
      <AppRouterContext.Provider value={router}>
        {children}
      </AppRouterContext.Provider>
    ),
  });
}

let unregister: (() => void) | null = null;
const navigationsAtCleanup: number[] = [];

function watchCleanups() {
  unregister = registerSessionChangeCleanup(() => {
    navigationsAtCleanup.push(router.replace.mock.calls.length);
  });
}

function renderLogin(
  demoOnly: boolean,
  appId: "admin" | "donor" | "missionary" = "admin",
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <LoginScreen appId={appId} nextPath="/web-studio" demoOnly={demoOnly} />
    </QueryClientProvider>,
  );
}

function signInWithPassword() {
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "fixture@example.test" },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: "fixture-password" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

const unexpected: string[] = [];

function answerAuth(refuseSignIn = false) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = input instanceof Request ? input.url : String(input);
      const request = `${init?.method} ${path}`;

      if (refuseSignIn && request === "POST /api/auth/sign-in") {
        return Response.json(
          { ok: false, code: "SIGN_IN_REFUSED", error: "Refused." },
          { status: 401 },
        );
      }

      if (
        ![
          "POST /api/auth/sign-in",
          "POST /api/auth/password",
          "POST /api/auth/demo-account",
          "GET /api/auth/demo-account",
          "GET /api/auth/session",
        ].includes(request)
      ) {
        unexpected.push(request);
        throw new Error(`Unexpected auth request: ${request}`);
      }

      return Response.json(
        refuseSignIn ? { user: null, roles: {} } : { ok: true, roles: {} },
      );
    }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  navigationsAtCleanup.length = 0;
  unexpected.length = 0;
  answerAuth();
});

afterEach(() => {
  unregister?.();
  unregister = null;
  cleanup();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected auth requests: ${unexpected.join(", ")}`);
  }
});

describe("a change of person or organization runs the session-change cleanups when it completes (WP6 rest, pull request 2, round 2, G1)", () => {
  it.each(["donor", "missionary"] as const)(
    "clears the first person's Web Studio copy on the next admin page after a second person signs in on %s",
    async (app) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      stubSupabasePublicEnv();
      const signal = browserSessionCookiePolicy()?.signalName;

      try {
        clearClipboardReset();
        setBrowserCookie(`${signal}=second-person; Path=/`);
        expect(readBrowserSessionSignal()).toBe("second-person");
        localStorage.setItem("_payloadClipboard", "first person's copy");
        renderLogin(false, app);
        signInWithPassword();
        await waitFor(() =>
          expect(router.replace).toHaveBeenCalledWith("/web-studio"),
        );
        expect(document.cookie).toContain("asym_clipboard_reset=1");
        cleanup();
        render(<PayloadClipboardGuard />);
        expect(localStorage.getItem("_payloadClipboard")).toBeNull();
      } finally {
        localStorage.clear();
        setBrowserCookie(`${signal}=; Path=/; Max-Age=0`);
        clearClipboardReset();
        vi.unstubAllEnvs();
      }
    },
  );

  it("runs every registered cleanup, and none once it is unregistered", () => {
    const first = vi.fn<() => void>();
    const second = vi.fn<() => void>();
    const dropFirst = registerSessionChangeCleanup(first);
    const dropSecond = registerSessionChangeCleanup(second);
    runSessionChangeCleanups();
    dropFirst();
    runSessionChangeCleanups();
    dropSecond();
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledTimes(2);
  });

  it("runs them when a password sign-in succeeds, before the page moves on", async () => {
    watchCleanups();
    renderLogin(false);
    signInWithPassword();
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/web-studio"),
    );
    expect(navigationsAtCleanup).toEqual([0]);
  });

  it("does not run them when the password sign-in is refused", async () => {
    answerAuth(true);
    watchCleanups();
    renderLogin(false);
    signInWithPassword();
    await expect(screen.findByRole("alert")).resolves.toBeTruthy();
    expect(navigationsAtCleanup).toEqual([]);
  });

  it("runs them when the demo sign-in succeeds, before the page moves on", async () => {
    watchCleanups();
    renderLogin(true);
    fireEvent.click(screen.getByRole("button", { name: "Demo access" }));
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/web-studio"),
    );
    expect(navigationsAtCleanup).toEqual([0]);
  });

  it("runs them when a new password is saved, before the page moves on", async () => {
    const { loadDocument } = observeDocumentLoads();
    unregister = registerSessionChangeCleanup(() => {
      navigationsAtCleanup.push(loadDocument.mock.calls.length);
    });
    render(
      <ResetPasswordScreen
        appId="admin"
        recovery={{ email: "ada@example.com", secondsLeft: 3600 }}
      />,
    );
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "long enough phrase" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "long enough phrase" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
    await waitFor(() => expect(loadDocument).toHaveBeenCalledOnce());
    expect(navigationsAtCleanup).toEqual([0]);
  });

  it("runs them when an organization is chosen", () => {
    watchCleanups();
    const choose = vi.fn((event: Event) => event.preventDefault());
    render(
      <form onSubmit={(event) => choose(event.nativeEvent)}>
        <OrganizationChoiceSubmit>Open Second Tenant</OrganizationChoiceSubmit>
      </form>,
    );
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Open Second Tenant" }),
      );
    });
    expect(navigationsAtCleanup).toEqual([0]);
    expect(choose).toHaveBeenCalledOnce();
  });
});
