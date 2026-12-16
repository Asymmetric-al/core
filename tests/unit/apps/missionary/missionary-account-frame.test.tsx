// @vitest-environment jsdom

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { setPlatform } from "../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import { renderToString } from "react-dom/server";
import {
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import LoginLoading from "../../../../apps/missionary/app/(auth)/login/loading";
import ForgotPasswordPage from "../../../../apps/missionary/app/forgot-password/page";
import ResetPasswordLoading from "../../../../apps/missionary/app/forgot-password/reset/loading";
import NoAccessPage from "../../../../apps/missionary/app/no-access/page";
import RegisterLoading from "../../../../apps/missionary/app/register/loading";
import { LoginScreen } from "../../../../packages/ui/components/auth/LoginScreen";
import { RegisterScreen } from "../../../../packages/ui/components/auth/RegisterScreen";
import { ResetPasswordScreen } from "../../../../packages/ui/components/auth/ResetPasswordScreen";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";
import { LAYOUT_PREFIX, shellFromLayout } from "./layout-shell";
import type { ReactElement, ReactNode } from "react";

const navigation = vi.hoisted(() => ({
  pathname: "/login",
  bfcacheId: "account",
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}));

// The shell as app/layout.tsx composes it, its workspace gate resolved once
// for a workspace page (council round 1, A24; ./layout-shell.tsx).
// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Resolving the missionary workspace gate needs the incoming tenant path, prefix and cookies outside a Next request.
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [] }),
  headers: async () =>
    new Headers({
      "x-asym-address-prefix": "/00000000-0000-0000-0000-000000000001",
      "x-asym-pathname": "/00000000-0000-0000-0000-000000000001/tasks",
    }),
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: async () => ({
    isAuthenticated: true,
    userId: "00000000-0000-4000-8000-0000000e2e40",
    tenantId: "00000000-0000-0000-0000-000000000001",
    role: "missionary",
    assignment: {
      tenantId: "00000000-0000-0000-0000-000000000001",
      assignmentId: "00000000-0000-4000-8000-0000000e2e41",
      membershipRole: "missionary",
      staffRole: null,
    },
  }),
  hasAnyContextRole: () => true,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The missionary shell reads the font variables during module evaluation. Vitest cannot run the local font build transform.
vi.mock("next/font/local", () => ({
  default: ({ variable }: { variable: string }) => ({ variable }),
}));

const unexpected: string[] = [];

let layoutShell: (children: ReactNode) => ReactElement;

beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");

  try {
    layoutShell = await shellFromLayout();
  } finally {
    vi.unstubAllEnvs();
  }
});

/** The shell exactly as `app/layout.tsx` composes it (A24). */
function Shell({ children }: { children: ReactNode }) {
  return (
    <PathnameContext value={navigation.pathname}>
      <AppRouterContext value={navigation}>
        {layoutShell(children)}
      </AppRouterContext>
    </PathnameContext>
  );
}

const clients: QueryClient[] = [];

const scrollDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollIntoView",
);

beforeEach(() => {
  setPlatform("other");
  navigation.pathname = "/login";
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const request = `${init?.method ?? "GET"} ${path}`;

      if (
        [
          "GET /api/auth/session?profile=1",
          "GET /api/missionary/portal",
          "GET /api/follower-requests?status=pending",
        ].includes(request)
      ) {
        return await new Promise<Response>(() => {});
      }

      if (request === "GET /api/auth/session") {
        return Response.json({ user: null });
      }

      if (request === "GET /api/auth/demo-account") {
        return Response.json({ roles: {} });
      }

      unexpected.push(request);
      throw new Error(request);
    }),
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: media.includes("max-width"),
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }

  if (scrollDescriptor) {
    Object.defineProperty(
      HTMLElement.prototype,
      "scrollIntoView",
      scrollDescriptor,
    );
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

function compose(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  clients.push(client);

  return (
    <QueryClientProvider client={client}>
      <Shell>{children}</Shell>
    </QueryClientProvider>
  );
}

function renderServerMarkup(markup: string) {
  const view = render(<div />);
  const host = view.container.firstElementChild;
  assert.isNotNull(host);
  host.innerHTML = markup;

  return view;
}

function expectStandalone(view: ReturnType<typeof render>) {
  expect(view.container.querySelector("header, footer")).toBeNull();
  expect(view.queryByRole("banner")).toBeNull();
  expect(view.queryByRole("contentinfo")).toBeNull();
  expect(view.queryByRole("button", { name: "Toggle Sidebar" })).toBeNull();
  expect(view.queryByRole("button", { name: "Sign out" })).toBeNull();
  expect(
    view.queryByRole("button", { name: "Search missionary pages" }),
  ).toBeNull();
  expect(
    view.container.querySelector('[data-slot="sidebar-wrapper"]'),
  ).toBeNull();
  expect(view.getAllByRole("main")).toHaveLength(1);
}

test("server-renders login loading without any dashboard chrome", () => {
  const markup = renderToString(
    <Shell>
      <LoginLoading />
    </Shell>,
  );

  const view = renderServerMarkup(markup);
  expectStandalone(view);
  expect(view.getByRole("main").getAttribute("aria-busy")).toBe("true");
  expect(view.getByRole("status", { name: "Loading sign-in" })).toBeTruthy();
});

test("server-renders registration loading with one full-page content landmark", () => {
  navigation.pathname = "/register";

  const markup = renderToString(
    <Shell>
      <RegisterLoading />
    </Shell>,
  );

  const view = renderServerMarkup(markup);
  expect(view.getAllByRole("main")).toHaveLength(1);
  expect(view.getByRole("main").getAttribute("aria-busy")).toBe("true");
  expect(
    view.getByRole("status", { name: "Loading registration" }),
  ).toBeTruthy();
});

const accountScreens = [
  [
    "/login",
    <LoginScreen
      key="login"
      appId="missionary"
      nextPath="/tasks"
      demoOnly={false}
    />,
  ],
  [
    "/register",
    <RegisterScreen
      key="register-unavailable"
      appId="missionary"
      enabled={false}
      title="Registration unavailable"
    />,
  ],
  ["/forgot-password", <ForgotPasswordPage key="forgot-password" />],
  [
    "/forgot-password/reset",
    <ResetPasswordScreen
      key="reset-without-recovery"
      appId="missionary"
      recovery={null}
    />,
  ],
  [
    "/forgot-password/reset",
    <ResetPasswordScreen
      key="reset-with-recovery"
      appId="missionary"
      recovery={{ email: "missionary@example.com", secondsLeft: 3600 }}
    />,
  ],
  ["/forgot-password/reset", <ResetPasswordLoading key="reset-loading" />],
  ["/no-access", <NoAccessPage key="no-access" />],
] as const;

test.each(accountScreens)(
  "renders %s standalone before hydration and on mount",
  (pathname, content) => {
    navigation.pathname = pathname;

    const serverView = renderServerMarkup(renderToString(compose(content)));
    expectStandalone(serverView);
    serverView.unmount();
    const view = render(compose(content));
    expectStandalone(view);
    // The account component owns the frame; no padded workspace ancestor remains.
    expect(view.container.firstElementChild).toBe(view.getByRole("main"));

    expect(
      view.queryByText(/Self-service registration is not available/) !== null,
    ).toBe(pathname === "/register");
    expect(view.queryByRole("button", { name: "Create account" })).toBeNull();
    expect(
      view.queryByRole("button", { name: "Send reset link" }) !== null,
    ).toBe(pathname === "/forgot-password");

    const back =
      pathname === "/forgot-password"
        ? view.getByRole("link", { name: "Back to sign in" })
        : null;

    expect(back?.getAttribute("href")).toBe(
      pathname === "/forgot-password" ? "/login" : undefined,
    );
  },
);

test.each([
  "/login/anything",
  "/register/step",
  "/forgot-password/sent",
  "/no-access/anything",
])("keeps the account sub-route %s outside the workspace shell", (pathname) => {
  navigation.pathname = pathname;

  const view = render(
    compose(
      <main>
        <h1>Account page</h1>
      </main>,
    ),
  );

  expectStandalone(view);
  expect(view.container.firstElementChild).toBe(view.getByRole("main"));
});

// /workers and /checkout left this list with the public routes the workspace
// never had pages for (council round 1, A13). Workspace pages are tenant
// addresses; /auth/callback is a route handler, where the layout's gate
// renders nothing (A24).
test.each([
  LAYOUT_PREFIX,
  `${LAYOUT_PREFIX}/tasks`,
  `${LAYOUT_PREFIX}/login-history`,
])("preserves the existing shell on %s", (pathname) => {
  navigation.pathname = pathname;
  const view = render(compose(<h1>Existing page</h1>));
  expect(view.getByRole("banner")).toBeTruthy();
  // The workspace has no footer, and sign-out lives in the account menu.
  expect(view.queryByRole("contentinfo")).toBeNull();
  expect(view.queryByRole("button", { name: "Sign out" })).toBeNull();
  expect(
    view.getAllByRole("button", { name: "Toggle Sidebar" }).length,
  ).toBeGreaterThan(0);
  expect(
    view.getByRole("button", { name: "Search missionary pages" }),
  ).toBeTruthy();
});

test.each(["/boneyard", "/boneyard/capture"])(
  "preserves the special capture frame on %s",
  (pathname) => {
    navigation.pathname = pathname;
    const view = render(compose(<h1>Capture</h1>));
    expect(view.queryByRole("banner")).toBeNull();
    expect(view.queryByRole("contentinfo")).toBeNull();
    expect(view.container.firstElementChild?.tagName).toBe("DIV");
    expect(view.getByRole("heading", { name: "Capture" }).parentElement).toBe(
      view.container.firstElementChild,
    );
  },
);

test.each(["palette", "sidebar"])(
  "unmounts an open %s portal and both workspace shortcuts on login, then restores navigation",
  async (overlay) => {
    navigation.pathname = `${LAYOUT_PREFIX}/tasks`;
    const view = render(compose(<h1>Tasks</h1>));

    const entry = view.getAllByRole("button", {
      name:
        overlay === "palette" ? "Search missionary pages" : "Toggle Sidebar",
    })[0];

    assert.isDefined(entry);
    fireEvent.click(entry);
    await view.findByRole("dialog", {
      name: overlay === "palette" ? "Missionary navigation" : "Sidebar",
    });

    navigation.pathname = "/login";
    view.rerender(compose(<LoginLoading />));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expectStandalone(view);

    for (const key of ["b", "k"]) {
      const shortcut = new KeyboardEvent("keydown", {
        key,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });

      fireEvent(document.body, shortcut);
      expect(shortcut.defaultPrevented).toBe(false);
    }

    navigation.pathname = `${LAYOUT_PREFIX}/tasks`;
    view.rerender(compose(<h1>Tasks</h1>));

    const shortcut = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });

    fireEvent(document.body, shortcut);
    expect(shortcut.defaultPrevented).toBe(true);
    await view.findByRole("dialog", { name: "Missionary navigation" });
    fireEvent.click(view.getByRole("option", { name: "Home" }));
    expect(navigation.push).toHaveBeenCalledWith(LAYOUT_PREFIX);
  },
);
