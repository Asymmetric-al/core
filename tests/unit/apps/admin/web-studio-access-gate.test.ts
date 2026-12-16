import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "../../../../packages/auth/web-studio";

/**
 * The Web Studio layout's gate (plan 5.2; AL-2675, WP2b slice C): every Web
 * Studio page renders for the organization the signed Web Studio cookie
 * selects, judged against the person's live staff rows, and carries that
 * tenant and row as its document scope. Nothing falls back to a profile's
 * tenant, a first membership or another surface's address.
 */

const USER = "00000000-0000-4000-8000-0000000000c1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";

interface AccessState {
  signedIn:
    | ReturnType<typeof signedIn>
    | { kind: "signed_out" | "unavailable" };
  cookie?: string;
}

const state = vi.hoisted((): AccessState => ({
  signedIn: { kind: "signed_out" },
  cookie: undefined,
}));

vi.mock("@asym/auth/context", () => ({
  getSignedInAssignments: async () => state.signedIn,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === WEB_STUDIO_TENANT_COOKIE && state.cookie !== undefined
        ? { name, value: state.cookie }
        : undefined,
  }),
  // A Web Studio request carries no tenant address prefix (the proxy sets
  // one only inside the tenant segment), so slice A's redirectInTenant sends
  // each address unchanged.
  headers: async () => new Headers(),
}));

class RedirectError extends Error {
  readonly target: string;

  constructor(target: string) {
    super(`NEXT_REDIRECT:${target}`);
    this.name = "RedirectError";
    this.target = target;
  }
}

vi.mock("next/navigation", () => ({
  redirect: (target: string) => {
    throw new RedirectError(target);
  },
  unstable_rethrow: () => undefined,
}));

const { requireWebStudioAccess } =
  await import("../../../../apps/admin/src/cms/web-studio-access");

function staff(id: string, tenantId: string, membershipRole = "staff") {
  return {
    assignmentId: id,
    userId: USER,
    tenantId,
    revision: "r",
    membershipRole,
    staffRole: membershipRole === "staff" ? "development" : null,
    isTenantAdmin: false,
  };
}

const A = staff("00000000-0000-4000-8000-0000000000a1", TA);
const B = staff("00000000-0000-4000-8000-0000000000b1", TB);

function signedIn(assignments: unknown[]) {
  return {
    kind: "signed_in",
    userId: USER,
    assignments,
    organizationNames: new Map([
      [TA, "Alpha Mission"],
      [TB, "Bravo Mission"],
    ]),
  };
}

async function redirectOf(pathname = "/web-studio/collections/pages") {
  try {
    await requireWebStudioAccess(pathname);
  } catch (error) {
    if (error instanceof RedirectError) {
      return error.target;
    }

    throw error;
  }

  throw new Error("expected a redirect");
}

beforeEach(() => {
  state.signedIn = signedIn([A, B]);
  state.cookie = undefined;
});

describe("requireWebStudioAccess", () => {
  it("renders for the organization the cookie selects, with that tenant and row as the document scope", async () => {
    state.cookie = await signWebStudioSelection(
      { tenantId: TB, assignmentId: B.assignmentId },
      "unit-test-payload-secret",
    );

    await expect(requireWebStudioAccess("/web-studio")).resolves.toEqual({
      scope: {
        userId: USER,
        tenantId: TB,
        assignmentId: B.assignmentId,
        addressPrefix: "",
      },
      organization: {
        name: "Bravo Mission",
        canSwitch: true,
        // Council on the joined release, JC3: the way back goes to this
        // organization's home in Mission Control.
        missionControlHref: `/${TB}`,
      },
    });
  });

  it("sends the way back to the selected row's own address when the person holds several rows there (JC3)", async () => {
    const finance = {
      ...staff("00000000-0000-4000-8000-0000000000b2", TB),
      staffRole: "finance",
    };

    state.signedIn = signedIn([A, B, finance]);
    state.cookie = await signWebStudioSelection(
      { tenantId: TB, assignmentId: finance.assignmentId },
      "unit-test-payload-secret",
    );

    await expect(requireWebStudioAccess("/web-studio")).resolves.toMatchObject({
      organization: { missionControlHref: `/${TB}~finance` },
    });
  });

  // Council on the joined release, JC2: the organization a server function
  // must have been rendered for, read as the gate reads it.
  it("reads the row the cookie selects for a server function, or why there is none", async () => {
    const { readWebStudioSelection } =
      await import("../../../../apps/admin/src/cms/web-studio-access");

    state.cookie = await signWebStudioSelection(
      { tenantId: TB, assignmentId: B.assignmentId },
      "unit-test-payload-secret",
    );
    await expect(readWebStudioSelection()).resolves.toEqual({
      kind: "selected",
      tenantId: TB,
      assignmentId: B.assignmentId,
    });
  });

  it("sends a person in two organizations without a cookie to the Web Studio chooser", async () => {
    await expect(redirectOf()).resolves.toBe(
      "/web-studio/organization?next=%2Fweb-studio%2Fcollections%2Fpages",
    );
  });

  it("needs no choice from a person with one staff row, and offers no switch", async () => {
    state.signedIn = signedIn([
      A,
      staff("00000000-0000-4000-8000-0000000000b2", TB, "donor"),
    ]);

    await expect(requireWebStudioAccess("/web-studio")).resolves.toMatchObject({
      scope: { tenantId: TA, assignmentId: A.assignmentId },
      organization: { name: "Alpha Mission", canSwitch: false },
    });
  });

  it("never falls back when the cookie names a row the person no longer holds", async () => {
    state.signedIn = signedIn([A]);
    state.cookie = await signWebStudioSelection(
      { tenantId: TB, assignmentId: B.assignmentId },
      "unit-test-payload-secret",
    );

    await expect(redirectOf("/web-studio")).resolves.toBe(
      "/web-studio/organization?next=%2Fweb-studio",
    );
  });

  it("refuses a person with no staff row, and sends a signed-out one to sign in", async () => {
    state.signedIn = signedIn([
      staff("00000000-0000-4000-8000-0000000000b2", TB, "donor"),
    ]);
    await expect(redirectOf()).resolves.toBe("/no-access");

    state.signedIn = { kind: "signed_out" };
    await expect(redirectOf()).resolves.toBe(
      "/login?next=%2Fweb-studio%2Fcollections%2Fpages",
    );
  });

  it("sends an unreadable assignment to the chooser to retry the original page", async () => {
    state.signedIn = { kind: "unavailable" };
    await expect(redirectOf()).resolves.toBe(
      "/web-studio/organization?next=%2Fweb-studio%2Fcollections%2Fpages",
    );
  });

  it("reads no row for a server function without a usable choice, or without a session (JC2)", async () => {
    const { readWebStudioSelection } =
      await import("../../../../apps/admin/src/cms/web-studio-access");

    await expect(readWebStudioSelection()).resolves.toEqual({ kind: "none" });

    // Last read of the first release, L3 (JR2's rule in Web Studio): rows
    // that could not be read are not "no choice"; the call fails as any
    // other, and the person can try again.
    state.signedIn = { kind: "unavailable" };
    await expect(readWebStudioSelection()).resolves.toEqual({
      kind: "unavailable",
    });

    state.signedIn = { kind: "signed_out" };
    await expect(readWebStudioSelection()).resolves.toEqual({
      kind: "signed_out",
    });
  });
});
