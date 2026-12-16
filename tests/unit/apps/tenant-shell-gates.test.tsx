import { isValidElement } from "react";
import { isObject, isString } from "../helpers/workflow-values";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolveAsyncElement } from "../helpers/resolve-async-element";

import type { ReactElement, ReactNode } from "react";

/**
 * Council round 1, A22: the signed-in shells' own redirects, which had no
 * test. Mission Control's `getTenantShell` (apps/admin/lib/admin-access.ts)
 * and the missionary root layout's workspace gate. The proxy decides
 * membership before either runs; these are the defence behind it.
 */

const TENANT = "00000000-0000-0000-0000-000000000001";

const SCOPE = {
  userId: "user-1",
  tenantId: TENANT,
  assignmentId: "assignment-1",
  addressPrefix: `/${TENANT}`,
};

interface ShellState {
  auth: typeof SIGNED_IN | { isAuthenticated: false; userId: null } | null;
  allowed: boolean;
  scope: typeof SCOPE | null;
  pathname: string;
}

const state = vi.hoisted((): ShellState => ({
  auth: null,
  allowed: true,
  scope: null,
  pathname: "/",
}));

vi.mock("server-only", () => ({}));

vi.mock("@asym/ui/fonts", () => ({ fontVariables: "" }));

// The shell's reads take their request scope from the real `requestScopeOf`
// (slice B, AL-2675); only the session and the role check are stubbed.
vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: async () => state.auth,
  hasAnyContextRole: () => state.allowed,
}));

vi.mock("@asym/auth/tenant-server", () => ({
  readDocumentScope: async () => state.scope,
  redirectInTenant: async (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  },
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-asym-pathname": state.pathname }),
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({ url: "https://example.supabase.co" }),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: null }),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    rpc: async () => ({
      data: [{ id: TENANT, name: "Fixture tenant", slug: "fixture" }],
      error: null,
    }),
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null }) }),
      }),
    }),
  }),
}));

vi.mock("@asym/lib/mission-control/bootstrap", () => ({
  createMCBootstrapState: (input: unknown) => input,
}));

const SIGNED_IN = {
  isAuthenticated: true,
  userId: "user-1",
  tenantId: TENANT,
  role: "staff",
};

async function redirectOf<T>(run: () => Promise<T>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (isObject(error) && "to" in error && isString(error.to)) {
      return error.to;
    }

    throw error;
  }

  throw new Error("expected a redirect");
}

beforeEach(() => {
  state.auth = SIGNED_IN;
  state.allowed = true;
  state.scope = SCOPE;
  state.pathname = "/care";
});

describe("Mission Control's tenant shell", () => {
  it("sends a page that arrives without a document scope to the chooser, keeping the page", async () => {
    const { getTenantShell } =
      await import("../../../apps/admin/lib/admin-access");

    state.scope = null;
    await expect(
      redirectOf(() => getTenantShell("/care/directory")),
    ).resolves.toBe(
      `/choose-organization?next=${encodeURIComponent("/care/directory")}`,
    );
  });

  it("gives the page its scope when the proxy decided one", async () => {
    const { getTenantShell } =
      await import("../../../apps/admin/lib/admin-access");

    expect((await getTenantShell("/care")).scope).toEqual(SCOPE);
  });

  it("sends a signed-out person to sign-in and a person without access to /no-access", async () => {
    const { getTenantShell } =
      await import("../../../apps/admin/lib/admin-access");

    state.auth = { isAuthenticated: false, userId: null };
    await expect(redirectOf(() => getTenantShell("/care"))).resolves.toBe(
      `/login?next=${encodeURIComponent("/care")}`,
    );
    state.auth = SIGNED_IN;
    state.allowed = false;
    await expect(redirectOf(() => getTenantShell("/care"))).resolves.toBe(
      "/no-access",
    );
  });
});

/** Finds the first element in a rendered tree whose component is `type`. */
function findElement(
  node: unknown,
  type: unknown,
): ReactElement<{ workspace?: ReactNode }> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);

      if (found) {
        return found;
      }
    }

    return null;
  }

  if (!isValidElement<{ workspace?: ReactNode }>(node)) {
    return null;
  }

  if (node.type === type) {
    return node;
  }

  for (const value of Object.values(node.props)) {
    const found = findElement(value, type);

    if (found) {
      return found;
    }
  }

  return null;
}

async function missionaryWorkspace() {
  const { default: RootLayout } =
    await import("../../../apps/missionary/app/layout");

  const { MissionaryLayoutShell } =
    await import("../../../apps/missionary/app/_providers/missionary-layout-shell");

  const tree = RootLayout({ children: <p>page</p> });
  const shell = findElement(tree, MissionaryLayoutShell);

  if (!shell) {
    throw new Error("MissionaryLayoutShell not found in the layout");
  }

  return {
    run: async () => {
      const rendered = await resolveAsyncElement(shell.props.workspace);

      if (
        !isValidElement<{ scope?: unknown }>(rendered) ||
        isString(rendered.type)
      ) {
        throw new Error("Expected a workspace component");
      }

      return { type: rendered.type, props: rendered.props };
    },
  };
}

describe("the missionary workspace's gate", () => {
  it("does no auth work on an account screen, and loads a new document if the workspace shows there", async () => {
    state.pathname = "/login";
    const rendered = await (await missionaryWorkspace()).run();
    expect(rendered.type.name).toBe("ReloadAcrossSegment");
  });

  it("sends a signed-out person to sign-in, keeping the page", async () => {
    state.pathname = `/${TENANT}/tasks`;
    state.auth = { isAuthenticated: false, userId: null };
    const to = await redirectOf((await missionaryWorkspace()).run);
    expect(to.startsWith("/login?next=")).toBe(true);
    expect(new URL(to, "https://app.test").searchParams.get("next")).toBe(
      `/${TENANT}/tasks`,
    );
  });

  it("sends a person who is not a missionary to /no-access", async () => {
    state.pathname = `/${TENANT}/tasks`;
    state.allowed = false;
    await expect(redirectOf((await missionaryWorkspace()).run)).resolves.toBe(
      "/no-access",
    );
  });

  it("sends a page that arrives without a document scope to the chooser", async () => {
    state.pathname = `/${TENANT}/tasks`;
    state.scope = null;
    await expect(redirectOf((await missionaryWorkspace()).run)).resolves.toBe(
      `/choose-organization?next=${encodeURIComponent(`/${TENANT}/tasks`)}`,
    );
  });

  it("renders the page in its document scope otherwise", async () => {
    state.pathname = `/${TENANT}/tasks`;
    const rendered = await (await missionaryWorkspace()).run();
    expect(rendered.type.name).toBe("TenantDocument");
    expect(rendered.props.scope).toEqual(SCOPE);
  });
});
