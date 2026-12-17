// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  administrator,
  callerFetch,
} from "../../packages/api/admin/organization-funds-fixture";
import { afterEach, onTestFinished, describe, expect, it, vi } from "vitest";

import { resolveAsyncElement } from "../../helpers/resolve-async-element";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";

import AppLayout from "../../../../apps/admin/app/(app)/layout";

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  bfcacheId: "reports",
};

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Core awaits Next connection before opening the shell session, and this streamed layout has no Next request store.
vi.mock("next/server", () => ({ connection: async () => undefined }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The outage and access-denied cases need a request cookie and a reports address that jsdom cannot supply to Next headers.
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({
      host: "localhost:3030",
      "x-asym-role-class": "staff",
      "x-asym-pathname": "/reports",
      "x-asym-address-prefix": `/${administrator.tenantId}`,
    }),
  cookies: async () => ({
    getAll: () => [
      {
        name: "sb-admin-auth-token",
        value: JSON.stringify({
          access_token: "fixture",
          refresh_token: "offline",
          expires_at: 4_102_444_800,
        }),
      },
    ],
  }),
}));

function shellFailure(code: string) {
  const allowed = new Set([
    "shell profile",
    "GET /auth/v1/user",
    "GET /rest/v1/profiles",
    "POST /rest/v1/rpc/current_user_assignments",
    "POST /rest/v1/rpc/current_tenant_shell",
  ]);

  const respond = callerFetch(administrator, async (url) => {
    if (
      url.pathname === "/rest/v1/profiles" &&
      url.searchParams.get("user_id") === `eq.${administrator.userId}` &&
      url.searchParams.get("select") === "email,first_name,last_name,avatar_url"
    ) {
      return Response.json([]);
    }

    if (url.pathname === "/rest/v1/rpc/current_tenant_shell") {
      return Response.json(
        { code, message: "Shell unavailable" },
        { status: 400 },
      );
    }

    throw new Error("Unexpected shell query");
  });

  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://admin.invalid");
  const unexpected: string[] = [];

  const offline: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const key = `${request.method} ${url.pathname}`;

    const query =
      key === "GET /rest/v1/profiles" && url.searchParams.get("select") !== "id"
        ? "shell profile"
        : key;

    try {
      if (url.origin !== "https://admin.invalid" || !allowed.delete(query)) {
        throw new Error(`Unexpected request ${key}`);
      }

      return await respond(request);
    } catch (error) {
      unexpected.push(key);
      throw error;
    }
  };

  vi.stubGlobal("fetch", offline);
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    expect(unexpected, unexpected.join(",")).toEqual([]);
    expect([...allowed]).toEqual([]);
  });
}

describe("Mission Control layout outage handling", () => {
  afterEach(cleanup);

  it("fails closed with a retryable unavailable screen and never renders protected content on transient shell outages", async () => {
    shellFailure("08006");

    const tree = await resolveAsyncElement(
      AppLayout({ children: <p>Protected financial ledger</p> }),
    );

    render(
      <AppRouterContext.Provider value={router}>
        {tree}
      </AppRouterContext.Provider>,
    );

    expect(
      screen.queryByRole("main", { name: "Mission Control workspace" }),
    ).toBeNull();
    expect(screen.queryByText("Protected financial ledger")).toBeNull();
    expect(screen.queryByText(/does not have permission/i)).toBeNull();

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/temporarily unavailable/i);

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("rethrows redirects such as /no-access without converting them to an unavailable screen", async () => {
    shellFailure("42501");
    await expect(
      resolveAsyncElement(AppLayout({ children: <p>Protected</p> })),
    ).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
  });
});
