import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  readWebStudioCookie,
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
    | { kind: "signed_out" }
    | { kind: "unavailable" };
  cookie?: string;
}

const state = vi.hoisted((): AccessState => ({
  signedIn: { kind: "signed_out" },
  cookie: undefined,
}));

let unexpected: Error | undefined;
const written: { name: string; value: string }[] = [];

function sessionCookies() {
  return [
    {
      name: "__Host-sb-127-auth-token",
      value: JSON.stringify({
        access_token: "offline-user",
        refresh_token: "offline-refresh",
        expires_at: 4_102_444_800,
      }),
    },
  ];
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The assignment reader needs a request-time connection to choose the Web Studio organization. Vitest runs outside a Next render.
vi.mock("next/server", () => ({ connection: async () => undefined }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Supply the selected organization cookie and an unprefixed address without a Next request store so the real gate decides where to redirect.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: (cookie: { name: string; value: string }) => written.push(cookie),
    getAll: () =>
      state.signedIn.kind === "signed_out" ? [] : sessionCookies(),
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

const { requireWebStudioAccess, readWebStudioSelection } =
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

function signedIn(assignments: ReturnType<typeof staff>[]) {
  return {
    kind: "signed_in" as const,
    userId: USER,
    assignments,
    organizationNames: new Map([
      [TA, "Alpha Mission"],
      [TB, "Bravo Mission"],
    ]),
  };
}

const website = {
  id: "00000000-0000-4000-8000-000000000111",
  label: "give.example.org",
};

const other = { id: "00000000-0000-4000-8000-000000000222", label: "Site 2" };

let sites: (typeof website)[] | null = [];

const directory = async () => sites;

async function redirectOf(
  pathname = "/web-studio/collections/pages",
  readSites = directory,
) {
  try {
    await requireWebStudioAccess(pathname, readSites);
  } catch (error) {
    if (isRedirectError(error)) {
      return getURLFromRedirectError(error);
    }

    throw error;
  }

  throw new Error("expected a redirect");
}

beforeEach(() => {
  state.signedIn = signedIn([A, B]);
  state.cookie = undefined;
  written.length = 0;
  sites = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { url, method } = request;
      const project = "http://127.0.0.1:54321";

      if (
        method === "GET" &&
        url === `${project}/auth/v1/user` &&
        state.signedIn.kind !== "signed_out"
      ) {
        return Response.json({ id: USER });
      }

      if (method === "POST" && state.signedIn.kind !== "signed_out") {
        if (url === `${project}/rest/v1/rpc/current_user_assignments`) {
          if (state.signedIn.kind === "unavailable") {
            return Response.json(
              { message: "Assignments unavailable" },
              { status: 500 },
            );
          }

          return Response.json(
            state.signedIn.assignments.map((row) => ({
              id: row.assignmentId,
              user_id: row.userId,
              tenant_id: row.tenantId,
              role: row.membershipRole,
              staff_role: row.staffRole,
              is_tenant_admin: row.isTenantAdmin,
              updated_at: row.revision,
            })),
          );
        }

        if (url === `${project}/rest/v1/rpc/current_user_organizations`) {
          return Response.json(
            state.signedIn.kind === "signed_in"
              ? Array.from(
                  state.signedIn.organizationNames,
                  ([tenant_id, name]) => ({ tenant_id, name }),
                )
              : [],
          );
        }
      }

      unexpected = new Error(`Unexpected request: ${method} ${url}`);

      throw unexpected;
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

describe("requireWebStudioAccess", () => {
  it.each([
    ["production", false],
    ["core-development", true],
    ["preview", true],
    ["", true],
  ] as const)(
    "marks a %s deployment from the server environment",
    async (target, testSystem) => {
      vi.stubEnv("VERCEL_TARGET_ENV", target);
      vi.stubEnv("VERCEL_ENV", "");
      state.signedIn = signedIn([A]);

      const { organization } = await requireWebStudioAccess(
        "/web-studio",
        directory,
      );

      expect(organization.testSystem).toBe(testSystem);
    },
  );

  it("uses the only active website on a legacy choice for renders and server actions", async () => {
    state.signedIn = signedIn([A]);
    sites = [website];

    await expect(
      requireWebStudioAccess("/web-studio", directory),
    ).resolves.toMatchObject({
      scope: { webStudioSiteId: website.id },
      organization: { website: { ...website, canSwitch: false } },
    });
    await expect(readWebStudioSelection(directory)).resolves.toMatchObject({
      kind: "selected",
      siteId: website.id,
    });
  });

  it("asks for a website instead of picking the first one, and keeps the destination", async () => {
    state.signedIn = signedIn([A]);
    sites = [website, other];

    await expect(redirectOf()).resolves.toBe(
      "/web-studio/organization?next=%2Fweb-studio%2Fcollections%2Fpages&website=1",
    );
    await expect(readWebStudioSelection(directory)).resolves.toEqual({
      kind: "choose_website",
      tenantId: TA,
      assignmentId: A.assignmentId,
    });
  });

  it("carries the verified website and refuses a choice that is no longer on the list", async () => {
    sites = [website, other];
    state.cookie = await signWebStudioSelection(
      { tenantId: TB, assignmentId: B.assignmentId, siteId: other.id },
      "unit-test-payload-secret",
    );
    await expect(
      requireWebStudioAccess("/web-studio", directory),
    ).resolves.toMatchObject({
      scope: { webStudioSiteId: other.id },
      organization: { website: { ...other, canSwitch: true } },
    });

    sites = [website];
    await expect(redirectOf()).resolves.toBe(
      "/web-studio/organization?next=%2Fweb-studio%2Fcollections%2Fpages&refused=1&website=1",
    );
    await expect(readWebStudioSelection(directory)).resolves.toEqual({
      kind: "choose_website",
      tenantId: TB,
      assignmentId: B.assignmentId,
    });
  });

  it("opens the empty workspace after the last website is withdrawn", async () => {
    sites = [];
    state.cookie = await signWebStudioSelection(
      { tenantId: TB, assignmentId: B.assignmentId, siteId: other.id },
      "unit-test-payload-secret",
    );

    const { scope, organization } = await requireWebStudioAccess(
      "/web-studio",
      directory,
    );

    expect(scope.webStudioSiteId).toBeUndefined();
    expect(organization.website).toBeUndefined();
    await expect(readWebStudioSelection(directory)).resolves.toMatchObject({
      kind: "selected",
      assignmentId: B.assignmentId,
      tenantId: TB,
    });
  });

  it("reports an unreadable website list separately from an organization without websites", async () => {
    state.signedIn = signedIn([A]);
    sites = null;
    await expect(redirectOf()).resolves.toContain("&website=1");
    await expect(readWebStudioSelection(directory)).resolves.toEqual({
      kind: "unavailable",
    });
    sites = [];
    await expect(
      requireWebStudioAccess("/web-studio", directory),
    ).resolves.toMatchObject({ scope: { tenantId: TA } });
  });

  it("renders for the organization the cookie selects, with that tenant and row as the document scope", async () => {
    state.cookie = await signWebStudioSelection(
      { tenantId: TB, assignmentId: B.assignmentId },
      "unit-test-payload-secret",
    );

    await expect(
      requireWebStudioAccess("/web-studio", directory),
    ).resolves.toEqual({
      scope: {
        userId: USER,
        tenantId: TB,
        assignmentId: B.assignmentId,
        addressPrefix: "",
        sessionSignal: null,
      },
      organization: {
        testSystem: true,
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

    await expect(
      requireWebStudioAccess("/web-studio", directory),
    ).resolves.toMatchObject({
      organization: { missionControlHref: `/${TB}~finance` },
    });
  });

  // Council on the joined release, JC2: the organization a server function
  // must have been rendered for, read as the gate reads it.
  it("reads the row the cookie selects for a server function, or why there is none", async () => {
    state.cookie = await signWebStudioSelection(
      { tenantId: TB, assignmentId: B.assignmentId },
      "unit-test-payload-secret",
    );
    await expect(readWebStudioSelection(directory)).resolves.toEqual({
      kind: "selected",
      tenantId: TB,
      assignmentId: B.assignmentId,
    });
  });

  it("keeps the organization chooser inside Web Studio for an outside return address", async () => {
    await expect(redirectOf("//outside.example/list?sort=title")).resolves.toBe(
      "/web-studio/organization?next=%2Fweb-studio",
    );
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

    await expect(
      requireWebStudioAccess("/web-studio", directory),
    ).resolves.toMatchObject({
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
    await expect(readWebStudioSelection(directory)).resolves.toEqual({
      kind: "none",
    });

    // Last read of the first release, L3 (JR2's rule in Web Studio): rows
    // that could not be read are not "no choice"; the call fails as any
    // other, and the person can try again.
    state.signedIn = { kind: "unavailable" };
    await expect(readWebStudioSelection(directory)).resolves.toEqual({
      kind: "unavailable",
    });

    state.signedIn = { kind: "signed_out" };
    await expect(readWebStudioSelection(directory)).resolves.toEqual({
      kind: "signed_out",
    });
  });
});

describe("confirming the website for the selected membership", () => {
  async function submit(
    tenant = TA,
    assignment = A.assignmentId,
    site = other.id,
  ) {
    const { setChosenWebsite } =
      await import("../../../../apps/admin/app/(auth)/web-studio/organization/website-choice");

    const data = new FormData();
    data.set("tenant", tenant);
    data.set("assignment", assignment);
    data.set("website", site);
    data.set("next", "/web-studio/collections/pages?limit=10");

    return await setChosenWebsite(data, directory);
  }

  beforeEach(async () => {
    state.cookie = await signWebStudioSelection(
      { tenantId: TA, assignmentId: A.assignmentId },
      "unit-test-payload-secret",
    );
    sites = [website, other];
  });

  it("sets one signed choice and clears the clipboard on a verified switch", async () => {
    await expect(submit()).resolves.toBe(
      "/web-studio/collections/pages?limit=10",
    );
    expect(written).toHaveLength(2);
    expect(written[0]?.name).toBe(WEB_STUDIO_TENANT_COOKIE);
    expect(written[1]).toMatchObject({
      name: "asym_clipboard_reset",
      value: "1",
    });
    await expect(
      readWebStudioCookie(written[0]?.value, "unit-test-payload-secret"),
    ).resolves.toEqual({
      kind: "selected",
      selection: {
        tenantId: TA,
        assignmentId: A.assignmentId,
        siteId: other.id,
      },
    });
  });

  it("refuses a removed, unknown or missing website even when there is only one left", async () => {
    sites = [website];

    for (const id of [other.id, "unknown", ""]) {
      const next = await submit(TA, A.assignmentId, id);
      expect(next).toBe(
        "/web-studio/organization?next=%2Fweb-studio%2Fcollections%2Fpages%3Flimit%3D10&refused=1&website=1",
      );
    }

    expect(written).toEqual([]);
  });

  it("cannot use the website form to change memberships, even to one this person holds", async () => {
    await expect(submit(TB, B.assignmentId)).resolves.toContain("&refused=1");
    await expect(submit(TA, B.assignmentId)).resolves.toContain("&refused=1");
    expect(written).toEqual([]);
  });

  it("returns to the website check when the directory fails without setting a cookie", async () => {
    sites = null;
    await expect(submit()).resolves.toBe(
      "/web-studio/organization?next=%2Fweb-studio%2Fcollections%2Fpages%3Flimit%3D10&website=1",
    );
    expect(written).toEqual([]);
  });
});
