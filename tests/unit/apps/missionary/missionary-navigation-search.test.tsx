// @vitest-environment jsdom

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { getQueryClient } from "@asym/database/providers";
import { QueryClientProvider } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { setPlatform } from "../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { LAYOUT_PREFIX, shellFromLayout } from "./layout-shell";

import type { ReactElement, ReactNode } from "react";

const navigation = {
  pathname: "/",
  bfcacheId: "missionary",
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
};

// The shell as app/layout.tsx composes it, its workspace gate resolved once
// for a workspace page (council round 1, A24; ./layout-shell.tsx).
// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Provide the workspace path, tenant prefix and empty cookie store to the server gate outside a Next request.
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () =>
    new Headers({
      "x-asym-address-prefix": "/00000000-0000-0000-0000-000000000001",
      "x-asym-pathname": "/00000000-0000-0000-0000-000000000001/tasks",
    }),
}));

vi.mock("@asym/auth/context", async (original) => ({
  ...(await original<typeof import("@asym/auth/context")>()),
  getAuthContext: async () => ({
    isAuthenticated: true,
    userId: "00000000-0000-4000-8000-0000000e2e40",
    tenantId: "00000000-0000-0000-0000-000000000001",
    role: "missionary",
    memberships: [
      {
        tenantId: "00000000-0000-0000-0000-000000000001",
        role: "missionary",
        staffRole: null,
        isActive: true,
        isTenantAdmin: false,
      },
    ],
    assignment: {
      tenantId: "00000000-0000-0000-0000-000000000001",
      assignmentId: "00000000-0000-4000-8000-0000000e2e41",
      membershipRole: "missionary",
      staffRole: null,
    },
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The layout imports local fonts whose build-time Next transform does not run in Vitest.
vi.mock("next/font/local", () => ({ default: () => ({ variable: "" }) }));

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
    <AppRouterContext value={navigation}>
      <PathnameContext value={navigation.pathname}>
        <QueryClientProvider client={getQueryClient()}>
          {layoutShell(children)}
        </QueryClientProvider>
      </PathnameContext>
    </AppRouterContext>
  );
}

const scrollDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollIntoView",
);

beforeEach(() => {
  vi.stubGlobal("fetch", (path: string, init: RequestInit = {}) => {
    if (
      init.method === "GET" &&
      [
        "/api/auth/session?profile=1",
        "/api/missionary/portal",
        "/api/follower-requests?status=pending",
      ].includes(path)
    ) {
      return new Promise<Response>(() => {});
    }

    unexpected.push(`${init.method} ${path}`);
    throw new Error(`Unexpected path ${path}`);
  });
  setPlatform("other");
  navigation.pathname = LAYOUT_PREFIX;
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();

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

test("mounts one missionary palette with the existing sidebar destinations", async () => {
  const view = render(
    <Shell>
      <h1>Workspace</h1>
    </Shell>,
  );

  fireEvent.click(
    view.getByRole("button", { name: "Search missionary pages" }),
  );

  const search = await view.findByRole("combobox", {
    name: "Search missionary navigation",
  });

  expect(view.getAllByRole("dialog")).toHaveLength(1);
  expect(view.getAllByRole("option").map((item) => item.textContent)).toEqual([
    "Home",
    "Partners",
    "Tasks",
    "Updates",
    "Analytics",
    "Giving page",
    "Settings",
    "About this app",
  ]);
  expect(
    view.queryByRole("option", { name: /Sign out|Admin|Checkout/ }),
  ).toBeNull();
  fireEvent.change(search, { target: { value: "tasks" } });
  fireEvent.click(await view.findByRole("option", { name: "Tasks" }));
  // The tenant router carries the organization's prefix.
  expect(navigation.push).toHaveBeenCalledExactlyOnceWith(
    `${LAYOUT_PREFIX}/tasks`,
  );
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

test.each([
  "/login",
  "/register",
  "/forgot-password",
  "/no-access",
  // The public site pages the workspace never had left its public routes
  // (A13); /auth/callback and /api paths are route handlers, never pages,
  // where the layout's gate renders nothing (A24).
  "/boneyard",
  "/boneyard/capture",
  "/login/recovery",
])("keeps public %s free of workspace search and its shortcut", (pathname) => {
  navigation.pathname = pathname;

  const view = render(
    <Shell>
      <h1>Sign in</h1>
    </Shell>,
  );

  expect(view.getByRole("heading", { name: "Sign in" })).toBeTruthy();
  expect(
    view.queryByRole("button", { name: "Search missionary pages" }),
  ).toBeNull();

  const shortcut = new KeyboardEvent("keydown", {
    key: "k",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });

  fireEvent(document.body, shortcut);
  expect(shortcut.defaultPrevented).toBe(false);
  expect(view.queryByRole("dialog")).toBeNull();
  expect(navigation.push).not.toHaveBeenCalled();
});

test("releases an open workspace palette and its shortcut when returning to login", async () => {
  const content = (
    <Shell>
      <h1>Current page</h1>
    </Shell>
  );

  const view = render(content);
  fireEvent.click(
    view.getByRole("button", { name: "Search missionary pages" }),
  );
  await view.findByRole("dialog", { name: "Missionary navigation" });

  navigation.pathname = "/login";
  view.rerender(
    <Shell>
      <h1>Sign in</h1>
    </Shell>,
  );
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());

  const shortcut = new KeyboardEvent("keydown", {
    key: "k",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });

  fireEvent(document.body, shortcut);
  expect(shortcut.defaultPrevented).toBe(false);
  expect(view.queryByRole("dialog")).toBeNull();
  expect(navigation.push).not.toHaveBeenCalled();
});
