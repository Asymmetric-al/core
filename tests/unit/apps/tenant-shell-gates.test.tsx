import {
  sessionCookie,
  withRequestStore,
} from "../../../packages/api/tests/unit/next-request-store";
import { NextRequest } from "next/server";
import { isValidElement } from "react";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { ADDRESS_PREFIX_HEADER } from "../../../packages/auth/request-headers";
import { isString } from "../helpers/workflow-values";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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
  userId: "11111111-1111-4111-8111-111111111111",
  tenantId: TENANT,
  assignmentId: "11111111-1111-4111-8111-111111111112",
  addressPrefix: `/${TENANT}`,
  sessionSignal: null,
};

interface ShellState {
  signedIn: boolean;
  allowed: boolean;
  scope: typeof SCOPE | null;
  pathname: string;
}

const state: ShellState = {
  signedIn: true,
  allowed: true,
  scope: null,
  pathname: "/",
};

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The missionary root layout imports compiled fonts. Vitest has no Next font transform when exercising the workspace gate.
vi.mock("next/font/local", () => ({
  default: ({ variable }: { variable: string }) => ({ variable }),
}));

function inShell<T>(run: () => T) {
  const headers = new Headers({ "x-asym-pathname": state.pathname });

  if (state.scope) {
    headers.set(ADDRESS_PREFIX_HEADER, state.scope.addressPrefix);
  }

  if (state.signedIn) {
    headers.set("cookie", `__Host-sb-example-auth-token=${sessionCookie()}`);
  }

  return withRequestStore(
    new NextRequest(new URL(state.pathname, "https://example.test"), {
      headers,
    }),
    run,
  );
}

const unexpected: string[] = [];
const pending = new Set<string>();

async function shellFetch(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const method = request.method;
  const address = input instanceof Request ? input.url : input;

  if (!URL.canParse(address)) {
    unexpected.push("invalid URL");
    throw new TypeError("Invalid tenant shell URL");
  }

  const url = new URL(address);

  if (
    url.origin === "https://example.supabase.co" &&
    request.headers.get("authorization") === "Bearer offline-user" &&
    request.headers.get("apikey") === "anon-key" &&
    state.signedIn &&
    state.pathname !== "/login"
  ) {
    if (method === "GET" && url.pathname === "/auth/v1/user" && !url.search) {
      return Response.json({ id: SCOPE.userId });
    }

    if (
      method === "GET" &&
      url.pathname === "/rest/v1/profiles" &&
      url.searchParams.get("select") === "id" &&
      url.searchParams.get("user_id") === `eq.${SCOPE.userId}` &&
      url.searchParams.size === 2
    ) {
      return Response.json({ id: "profile-one" });
    }

    if (
      method === "POST" &&
      url.pathname === "/rest/v1/rpc/current_user_assignments" &&
      !url.search &&
      (await request.text()) === "{}"
    ) {
      const role = state.pathname.startsWith("/care") ? "staff" : "missionary";

      return Response.json([
        {
          id: SCOPE.assignmentId,
          user_id: SCOPE.userId,
          tenant_id: TENANT,
          role: state.allowed ? role : "donor",
          staff_role: state.allowed && role === "staff" ? "finance" : null,
          is_tenant_admin: false,
          updated_at: "2026-11-01T00:00:00Z",
        },
      ]);
    }

    assert.strictEqual(request.headers.get("x-asym-tenant"), TENANT);
    assert.strictEqual(
      request.headers.get("x-asym-assignment"),
      SCOPE.assignmentId,
    );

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
      url.searchParams.get("user_id") === `eq.${SCOPE.userId}` &&
      url.searchParams.size === 2 &&
      pending.delete(url.pathname)
    ) {
      return Response.json([]);
    }
  }

  unexpected.push(`${method} ${url.pathname}`);
  throw new Error("Unexpected tenant shell request");
}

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
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
  pending.clear();
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        return await shellFetch(input, init);
      } catch (error) {
        unexpected.push("rejected shell request");
        throw error;
      }
    },
  );
  state.signedIn = true;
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
      redirectOf(() => inShell(() => getTenantShell("/care/directory"))),
    ).resolves.toBe(
      `/choose-organization?next=${encodeURIComponent("/care/directory")}`,
    );
  });

  it("gives the page its scope when the proxy decided one", async () => {
    const { getTenantShell } =
      await import("../../../apps/admin/lib/admin-access");

    pending.add("/rest/v1/profiles");
    pending.add("/rest/v1/rpc/current_tenant_shell");
    expect((await inShell(() => getTenantShell("/care"))).scope).toEqual(SCOPE);
    expect(pending.size).toBe(0);
  });

  it("sends a signed-out person to sign-in and a person without access to /no-access", async () => {
    const { getTenantShell } =
      await import("../../../apps/admin/lib/admin-access");

    state.signedIn = false;
    await expect(
      redirectOf(() => inShell(() => getTenantShell("/care"))),
    ).resolves.toBe(`/login?next=${encodeURIComponent("/care")}`);
    state.signedIn = true;
    state.allowed = false;
    await expect(
      redirectOf(() => inShell(() => getTenantShell("/care"))),
    ).resolves.toBe("/no-access");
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
      const rendered = await inShell(() =>
        resolveAsyncElement(shell.props.workspace),
      );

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
    state.signedIn = false;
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
