import { createAuthMiddleware } from "@asym/auth/middleware";
import { resolveUserRoleFromDatabase } from "@asym/auth/resolve-user-role";
import { describe, expect, it, vi } from "vitest";

import type * as AuthMiddleware from "@asym/auth/middleware";

vi.mock("@asym/auth/middleware", async (importOriginal) => {
  const actual = await importOriginal<typeof AuthMiddleware>();

  return {
    ...actual,
    createAuthMiddleware: vi.fn(actual.createAuthMiddleware),
  };
});

const { isMissionaryRoleGatePublicPath, MISSIONARY_PUBLIC_ROUTES } =
  await import("../../../../apps/missionary/lib/route-policy");

/**
 * Every signed-in route in this app lives under the tenant in the page
 * address, and the edge decides membership in that tenant before the page
 * shell; `app/layout.tsx` repeats the gate behind it. The behaviour is
 * covered in `tests/unit/auth/middleware.test.ts` and
 * `middleware-tenant-address.test.ts`; these assertions cover the config
 * that decides whether the behaviour is reached at all.
 */
await import("../../../../apps/missionary/proxy");

const options = vi.mocked(createAuthMiddleware).mock.calls[0]?.[0];

describe("missionary edge gate", () => {
  // Council round 1, A13: the entries the workspace has no page for went
  // (public site pages, a signing page, root files the matcher never runs
  // on); each one left lies outside the tenant segment. Only narrower: a
  // removed path now needs a signed-in person.
  it("keeps the proxy's public routes exactly (AL-2671 N4 2a adds the doorway's /auth/link)", () => {
    expect(MISSIONARY_PUBLIC_ROUTES).toEqual([
      "/auth/callback",
      "/register",
      "/forgot-password",
      "/invite",
      "/auth/link",
      "/api/auth/demo-account",
      "/no-access",
      "/boneyard",
    ]);
  });

  it.each([
    ["/login", true],
    ["/login/recovery", true],
    ["/register", true],
    ["/auth/callback", true],
    ["/forgot-password", true],
    ["/invite", true],
    ["/invite/selector-example", true],
    ["/no-access", true],
    ["/choose-organization", true],
    ["/api/example", true],
    ["/boneyard/capture", true],
    ["/", false],
    ["/donors", false],
    ["/settings", false],
    ["/login-history", false],
    ["/about", false],
    ["/checkout", false],
    ["/boneyard", false],
  ] as const)(
    "retains the role gate's existing early return for %s",
    (path, expected) => {
      expect(isMissionaryRoleGatePublicPath(path)).toBe(expected);
    },
  );

  it("does not list the dashboard home as public", () => {
    // `packages/auth/middleware.ts` checks publicRoutes before authentication
    // and returns early, so an entry here silently cancels every check below it
    // -- an anonymous GET / would answer 200 with the dashboard frame.
    expect(
      options?.publicRoutes,
      "The missionary dashboard must require sign-in",
    ).not.toContain("/");
    expect(
      options?.publicRoutes,
      "The missionary proxy must mount the public routes from its policy",
    ).toEqual(MISSIONARY_PUBLIC_ROUTES);
  });

  it("protects every route and enforces a role", () => {
    expect(
      options?.protectedRoutePrefixes,
      "The missionary role gate must cover every route",
    ).toEqual(["/"]);
    expect(
      options?.tenantAddress,
      "The missionary role gate must use the tenant in the address",
    ).toBe(true);
    expect(
      options?.allowedRoles,
      "The missionary role gate must allow only the missionary role",
    ).toEqual(["missionary"]);
    expect(
      options?.resolveUserRole,
      "The missionary role gate must resolve membership from the database",
    ).toBe(resolveUserRoleFromDatabase);
  });

  it("bounces a rejected visitor somewhere terminal", () => {
    // With "/" protected, `unauthorizedRedirectTo: "/"` re-enters the failing
    // role check on every hop and ends in ERR_TOO_MANY_REDIRECTS.
    expect(
      options?.unauthorizedRedirectTo,
      "Rejected missionary visitors must land on /no-access",
    ).toBe("/no-access");
    expect(
      options?.publicRoutes,
      "The missionary /no-access destination must be public",
    ).toContain("/no-access");
  });
});
