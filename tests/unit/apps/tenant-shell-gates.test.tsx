import { isValidElement } from "react";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { ADDRESS_PREFIX_HEADER } from "../../../packages/auth/request-headers";
import { isString } from "../helpers/workflow-values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  sessionSignal: null,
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

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The missionary root layout imports compiled fonts. Vitest has no Next font transform when exercising the workspace gate.
vi.mock("next/font/local", () => ({
  default: ({ variable }: { variable: string }) => ({ variable }),
}));

// The shell's reads take their request scope from the real `requestScopeOf`
// (slice B, AL-2675); only the session and the role check are stubbed.
vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: async () => state.auth,
  hasAnyContextRole: () => state.allowed,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Supply the proxy pathname and optional tenant prefix with an empty cookie jar so the real scope reader and redirects can run outside a Next request.
vi.mock("next/headers", () => ({
  headers: async () => {
    const headers = new Headers({ "x-asym-pathname": state.pathname });

    if (state.scope) {
      headers.set(ADDRESS_PREFIX_HEADER, state.scope.addressPrefix);
    }

    return headers;
  },
  cookies: async () => ({ getAll: () => [], set: vi.fn() }),
}));

const unexpected: string[] = [];
const pending = new Set<string>();

async function shellFetch(input: RequestInfo | URL, init?: RequestInit) {
  const method = init?.method ?? "GET";
  const address = input instanceof Request ? input.url : input;

  if (!URL.canParse(address)) {
    unexpected.push("invalid URL");
    throw new TypeError("Invalid tenant shell URL");
  }

  const url = new URL(address);

  if (url.origin === "https://example.supabase.co") {
    if (
      method === "POST" &&
      url.pathname === "/rest/v1/rpc/current_tenant_shell" &&
      !url.search &&
      pending.delete(url.pathname)
    ) {
      return Response.json([
        { id: TENANT, name: "Fixture tenant", slug: "fixture" },
      ]);
    }

    if (
      method === "GET" &&
      url.pathname === "/rest/v1/profiles" &&
      url.searchParams.get("select") ===
        "email,first_name,last_name,avatar_url" &&
      url.searchParams.get("user_id") === "eq.user-1" &&
      url.searchParams.size === 2 &&
      pending.delete(url.pathname)
    ) {
      return Response.json([]);
    }
  }

  unexpected.push(`${method} ${url.pathname}`);
  throw new Error("Unexpected tenant shell request");
}

const SIGNED_IN = {
  isAuthenticated: true,
  userId: "user-1",
  tenantId: TENANT,
  role: "staff",
  assignment: {
    tenantId: TENANT,
    assignmentId: SCOPE.assignmentId,
    membershipRole: "staff",
    staffRole: null,
  },
};

async function redirectOf<T>(run: () => Promise<T>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (isRedirectError(error)) {
      return getURLFromRedirectError(error);
    }

    throw error;
  }

  throw new Error("expected a redirect");
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
  pending.clear();
  vi.stubGlobal("fetch", shellFetch);
  state.auth = SIGNED_IN;
  state.allowed = true;
  state.scope = SCOPE;
  state.pathname = "/care";
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(
      `Unexpected shell requests: ${unexpected.splice(0).join(", ")}`,
    );
  }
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

    pending.add("/rest/v1/profiles");
    pending.add("/rest/v1/rpc/current_tenant_shell");
    expect((await getTenantShell("/care")).scope).toEqual(SCOPE);
    expect(pending.size).toBe(0);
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
