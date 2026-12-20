import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuthContextReader } from "../../../packages/auth/context";
import type {
  AuthSession,
  RequestCookieJar,
} from "../../../packages/auth/context";
import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
  E2E_BYPASS_ASSIGNMENT_ID,
  listE2EAuthMemberships,
} from "../../../packages/auth/e2e-auth";
import type { E2EAuthSession } from "../../../packages/auth/e2e-auth";
import { listE2EAuthAssignments } from "../../../packages/auth/principal/e2e-assignments";

const T = "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a";

const NOT_CANONICAL: [string, string | null][] = [
  ["null", null],
  ["the empty string", ""],
  ["spaces", "   "],
  ["a leading space", ` ${T}`],
  ["a trailing tab", `${T}\t`],
  ["a trailing no-break space", `${T} `],
  ["a leading zero-width space", `​${T}`],
  ["upper-case hex", T.toUpperCase()],
  ["a non-UUID", "tenant-123"],
];

beforeEach(() => {
  vi.stubEnv("E2E_AUTH_BYPASS", "true");
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "example-anon-key");
  vi.stubEnv("E2E_AUTH_SECRET", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function session(
  tenantId: string | null,
  role: E2EAuthSession["role"] = "donor",
): E2EAuthSession {
  return { userId: `e2e-${role}-user`, role, tenantId };
}

describe("AL-2676: a bypass session implies a membership only in a byte-exact canonical tenant", () => {
  it.each(NOT_CANONICAL)(
    "implies no membership and no assignment for %s, so the bypass names no demo organization",
    (_label, tenantId) => {
      for (const role of [
        "donor",
        "missionary",
        "staff",
        "admin",
        "super_admin",
      ] as const) {
        expect(listE2EAuthMemberships(session(tenantId, role))).toEqual([]);
        expect(listE2EAuthAssignments(session(tenantId, role))).toEqual([]);
      }
    },
  );

  it("guard: a canonical tenant without a list gives one membership in it, per role", () => {
    expect(listE2EAuthMemberships(session(T, "donor"))).toEqual([
      {
        id: E2E_BYPASS_ASSIGNMENT_ID,
        tenantId: T,
        role: "donor",
        staffRole: null,
        isTenantAdmin: false,
      },
    ]);
    expect(listE2EAuthMemberships(session(T, "missionary"))).toEqual([
      {
        id: E2E_BYPASS_ASSIGNMENT_ID,
        tenantId: T,
        role: "missionary",
        staffRole: null,
        isTenantAdmin: false,
      },
    ]);
    expect(listE2EAuthMemberships(session(T, "staff"))).toEqual([
      {
        id: E2E_BYPASS_ASSIGNMENT_ID,
        tenantId: T,
        role: "staff",
        staffRole: "development",
        isTenantAdmin: false,
      },
    ]);

    for (const role of ["admin", "super_admin"] as const) {
      expect(listE2EAuthMemberships(session(T, role))).toEqual([
        {
          id: E2E_BYPASS_ASSIGNMENT_ID,
          tenantId: T,
          role: "staff",
          staffRole: "development",
          isTenantAdmin: true,
        },
      ]);
    }
  });

  it("guard: an explicit list wins, even an empty one", () => {
    expect(
      listE2EAuthMemberships({ ...session(T, "donor"), memberships: [] }),
    ).toEqual([]);
    expect(
      listE2EAuthMemberships({ ...session(null, "donor"), memberships: [] }),
    ).toEqual([]);
  });
});

function unexpectedRead(): never {
  throw new Error("A signed-out cookie session must not read business data");
}

async function contextsFor(cookieValue: string) {
  const getUser = vi
    .fn<AuthSession["getUser"]>()
    .mockResolvedValue({ data: { user: null }, error: null });

  const { getAuthContext } = createAuthContextReader({
    cookies: async () => ({
      get: (name) =>
        name === E2E_AUTH_COOKIE_NAMES.donor
          ? { value: cookieValue }
          : undefined,
      getAll: () => [],
      set: vi.fn<RequestCookieJar["set"]>(),
    }),
    headers: async () => new Headers({ host: "localhost:3000" }),
    connection: () => Promise.resolve(),
    openSession: () => ({
      getUser,
      readProfile: unexpectedRead,
      assignments: { listActiveAssignments: unexpectedRead },
      readOrganizationNames: unexpectedRead,
    }),
    openBearerSession: () => {
      throw new Error("A cookie-only request must not use a bearer session");
    },
  });

  const ambient = await getAuthContext();

  const forwarded = await getAuthContext(
    new Request("http://localhost:3000/api/donor/portal", {
      headers: { cookie: `${E2E_AUTH_COOKIE_NAMES.donor}=${cookieValue}` },
    }),
  );

  expect(getUser).toHaveBeenCalledTimes(2);

  return { ambient, forwarded };
}

describe("AL-2676: getAuthContext treats a donor bypass cookie naming no canonical tenant as one with no memberships", () => {
  it("selects the named donor assignment for a canonical tenant through both cookie paths", async () => {
    const { ambient, forwarded } = await contextsFor(
      await createE2EAuthCookieValue(session(T, "donor")),
    );

    for (const context of [ambient, forwarded]) {
      expect(context).toMatchObject({
        isAuthenticated: true,
        userId: "e2e-donor-user",
        tenantId: T,
        assignment: {
          assignmentId: E2E_BYPASS_ASSIGNMENT_ID,
          tenantId: T,
          membershipRole: "donor",
        },
      });
    }
  });

  it.each(NOT_CANONICAL)(
    "gives for %s what memberships: [] gives, signed out, not the seed's organization",
    async (_label, tenantId) => {
      const empty = await contextsFor(
        await createE2EAuthCookieValue({
          ...session(T, "donor"),
          memberships: [],
        }),
      );

      const bad = await contextsFor(
        await createE2EAuthCookieValue(session(tenantId, "donor")),
      );

      expect(empty.ambient).toMatchObject({
        isAuthenticated: false,
        tenantId: null,
      });
      expect(empty.forwarded).toMatchObject({
        isAuthenticated: false,
        tenantId: null,
      });
      expect(bad.ambient).toEqual(empty.ambient);
      expect(bad.forwarded).toEqual(empty.forwarded);
    },
  );
});
