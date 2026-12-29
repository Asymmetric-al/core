// @vitest-environment jsdom

import type { AuthContext } from "@asym/auth/context";
import {
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
  UNREVIEWED_WORKERS_COUNT_QUERY_KEY,
} from "@asym/database/hooks";
import type { GrantedDestination } from "@asym/config/granted-destination";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MCShell } from "../../../../apps/admin/app/mc-shell";
import { OpeningPage } from "../../../../apps/admin/features/data-tools/components/opening-page";
import { MissionControlHome } from "../../../../apps/admin/features/mission-control/components/tiles/mission-control-home";
import { createAdminAccess } from "../../../../apps/admin/lib/admin-access";
import { DATA_TOOLS_DESTINATION } from "../../../../packages/config/data-tools";
import { STAFF_PERSONAS } from "../../../fixtures/staff-personas";

const router = {
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  bfcacheId: "mission-control",
};

const { role, capabilities, tenantId } =
  STAFF_PERSONAS.member_care_tenant_admin;

const stateWith = (granted: readonly GrantedDestination[]) =>
  createMCBootstrapState({
    role,
    capabilities,
    granted,
    userId: "staff",
    tenantId,
    tenant: { id: tenantId, name: "Give Hope", slug: "give-hope" },
  });

function mount(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { enabled: false, retry: false } },
  });

  client.setQueryData(UNREVIEWED_WORKERS_COUNT_QUERY_KEY, 0);
  client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, {
    groups: [],
    items: [],
  });

  render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <AppRouterContext value={router}>
          <PathnameContext value={location.pathname}>
            {children}
          </PathnameContext>
        </AppRouterContext>
      </QueryClientProvider>
    ),
  });
}

const mountShell = (granted: readonly GrantedDestination[]) => {
  mount(
    <MCShell initialState={stateWith(granted)}>
      <h1>Content</h1>
    </MCShell>,
  );
};

const mountHome = (granted: readonly GrantedDestination[]) => {
  mount(
    <MCProvider initialState={stateWith(granted)}>
      <MissionControlHome />
    </MCProvider>,
  );
};

beforeEach(() => {
  history.replaceState(null, "", "/account");
  vi.stubGlobal("fetch", async () =>
    Response.json({ user: { id: "staff", email: "staff@example.test" } }),
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    onchange: null,
    addListener: vi.fn<() => void>(),
    removeListener: vi.fn<() => void>(),
    addEventListener: vi.fn<() => void>(),
    removeEventListener: vi.fn<() => void>(),
    dispatchEvent: () => false,
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn<() => void>();
      unobserve = vi.fn<() => void>();
      disconnect = vi.fn<() => void>();
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn<() => void>(),
  });
});

afterEach(() => {
  cleanup();

  for (const region of document.querySelectorAll("[data-ui-sdk-announcer]")) {
    region.remove();
  }

  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

const names = (root: HTMLElement) =>
  within(root)
    .getAllByRole("link")
    .map((link) => link.textContent);

describe("#2556 the entry in Mission Control", () => {
  it("names Data Tools while the page is opening, before an import is known", () => {
    render(<OpeningPage />);

    expect(
      screen.getByRole("status", { name: "Loading Data Tools…" }),
    ).toBeTruthy();
  });

  it("updates the same polite region only if the page is still opening", async () => {
    vi.useFakeTimers();

    try {
      const quick = render(<OpeningPage />);

      const region = document.querySelector(
        '[role="status"][aria-live="polite"]',
      );

      expect(region?.textContent).toBe("");
      quick.unmount();
      await vi.advanceTimersByTimeAsync(2000);
      expect(region?.textContent).toBe("");

      render(
        <StrictMode>
          <OpeningPage />
        </StrictMode>,
      );
      await vi.advanceTimersByTimeAsync(2000);

      expect(region?.isConnected).toBe(true);
      expect(region?.textContent).toBe("Loading Data Tools…");
    } finally {
      vi.useRealTimers();
    }
  });

  it("puts one entry right after Admin in System, with no pages under it", () => {
    mountShell([DATA_TOOLS_DESTINATION]);

    const system = names(screen.getByRole("list", { name: "System" }));
    const place = system.indexOf("Data Tools");

    expect(system.filter((name) => name === "Data Tools")).toHaveLength(1);
    expect(system[place - 1]).toMatch(/^Admin/);
    expect(
      screen.queryByRole("button", { name: /Data Tools pages/ }),
    ).toBeNull();
  });

  it("shows no entry without the grant, not even to an administrator", () => {
    mountShell([]);

    expect(document.body.textContent).not.toContain("Data Tools");
    expect(document.body.innerHTML).not.toContain("data-tools");
  });

  it.each([
    [[DATA_TOOLS_DESTINATION], 1],
    [[], 0],
  ] as const)("offers the same in search", (granted, count) => {
    mountShell(granted);
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "Data Tools" },
    });

    expect(
      screen.queryAllByRole("option", { name: "Data Tools" }),
    ).toHaveLength(count);
  });

  it("offers the same on Home", () => {
    mountHome([DATA_TOOLS_DESTINATION]);
    expect(
      screen.getAllByRole("link", { name: /Data Tools/ }).length,
    ).toBeGreaterThan(0);

    cleanup();
    mountHome([]);
    expect(document.body.textContent).not.toContain("Data Tools");
  });
});

describe("#2556 the shell state the server sends", () => {
  const auth: AuthContext = {
    userId: "staff",
    isAuthenticated: true,
    role: "admin",
    tenantId,
    profileId: "profile",
    email: null,
    memberships: [
      {
        tenantId,
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin: true,
      },
    ],
    assignment: {
      assignmentId: "membership",
      userId: "staff",
      tenantId,
      revision: "e2e-bypass",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: true,
    },
  };

  it.each([[[DATA_TOOLS_DESTINATION]], [[]]])(
    "carries exactly what the decision granted",
    async (granted) => {
      vi.stubEnv("E2E_AUTH_BYPASS", "true");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");

      const grantedDestinations = vi
        .fn<() => Promise<readonly GrantedDestination[]>>()
        .mockResolvedValue(granted);

      const access = createAdminAccess({
        getAuthContext: async () => await Promise.resolve(auth),
        readDocumentScope: async () =>
          await Promise.resolve({
            userId: "staff",
            tenantId,
            assignmentId: "membership",
            addressPrefix: `/${tenantId}`,
          }),
        grantedDestinations,
      });

      const { shellState } = await access.getTenantShell("/");

      expect(shellState.granted).toEqual(granted);
      expect(grantedDestinations).toHaveBeenCalledExactlyOnceWith(auth);
      vi.unstubAllEnvs();
    },
  );
});
