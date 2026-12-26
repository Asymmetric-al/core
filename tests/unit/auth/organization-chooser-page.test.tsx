// @vitest-environment jsdom
import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { NextRequest } from "next/server";
import type { SignedInAssignments } from "../../../packages/auth/context";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import type { ActiveAssignment } from "../../../packages/auth/principal/types";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { cleanup, render, screen, within } from "@testing-library/react";
import {
  assert,
  afterEach,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { isValidElement } from "react";
import type { ReactElement } from "react";
import { resolveAsyncElement } from "../helpers/resolve-async-element";

/**
 * The organization chooser's page in Mission Control and the missionary
 * workspace (plan 5.2; AL-2675): every branch of its streamed part.
 */

const DEMO = "00000000-0000-0000-0000-000000000001";

interface ChooserFixture {
  signedIn: SignedInAssignments | null;
}

const state = vi.hoisted((): ChooserFixture => ({
  signedIn: null,
}));

const { default: AdminChooserPage } =
  await import("../../../apps/admin/app/(auth)/choose-organization/page");

const { default: MissionaryChooserPage } =
  await import("../../../apps/missionary/app/choose-organization/page");

const PAGES = [
  ["Mission Control", AdminChooserPage],
  ["the missionary workspace", MissionaryChooserPage],
] as const;

type Params = Record<string, string>;

/** Runs a chooser page's streamed part: the element it renders. */
async function streamedPart(
  Page: (typeof PAGES)[number][1],
  params: Params,
): Promise<ReactElement> {
  const element = Page({ searchParams: Promise.resolve(params) });
  const choices = await resolveAsyncElement(element);
  assert(isValidElement(choices));

  return choices;
}

const session = Buffer.from(
  JSON.stringify({
    access_token: "unit-session",
    refresh_token: "unit-refresh",
    expires_at: 4_102_444_800,
  }),
).toString("base64url");

aroundEach(async (runTest) => {
  const request = new NextRequest("https://localhost/", {
    headers: {
      host: "localhost",
      "x-forwarded-proto": "https",
      cookie: `__Host-sb-example-auth-token=base64-${session}`,
    },
  });

  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  const work = createWorkStore({
    page: "/page",
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: {
        default: { stale: 300, revalidate: 900, expire: 3600 },
      },
      staticPageGenerationTimeout: 60,
      cacheComponents: true,
      validationLevel: "warning",
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 50,
        durableUseCacheEntries: false,
      },
      waitUntil: undefined,
      onClose: () => {},
      onAfterTaskError: undefined,
    },
  });

  await workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, runTest),
  );
});

const unexpected: string[] = [];

async function send(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const endpoint = `${request.method} ${request.url}`;

  if (
    request.headers.get("apikey") === "anon-key" &&
    request.headers.get("authorization") === "Bearer unit-session"
  ) {
    const person = state.signedIn;

    if (endpoint === "GET https://example.supabase.co/auth/v1/user" && person) {
      if (person.kind === "unavailable") {
        return Response.json({ message: "Unavailable" }, { status: 500 });
      }

      if (person.kind === "signed_out") {
        return Response.json({ message: "Signed out" }, { status: 403 });
      }

      return Response.json({ id: person.userId });
    }

    if (person?.kind === "signed_in" && (await request.text()) === "{}") {
      if (
        endpoint ===
        "POST https://example.supabase.co/rest/v1/rpc/current_user_assignments"
      ) {
        return Response.json(
          person.assignments.map((assignment) => ({
            id: assignment.assignmentId,
            user_id: assignment.userId,
            tenant_id: assignment.tenantId,
            role: assignment.membershipRole,
            staff_role: assignment.staffRole,
            is_tenant_admin: assignment.isTenantAdmin,
            updated_at: assignment.revision,
          })),
        );
      }

      if (
        endpoint ===
        "POST https://example.supabase.co/rest/v1/rpc/current_user_organizations"
      ) {
        return Response.json(
          Array.from(person.organizationNames, ([tenant_id, name]) => ({
            tenant_id,
            name,
          })),
        );
      }
    }
  }

  unexpected.push(endpoint);
  throw new Error(`Unexpected provider request: ${endpoint}`);
}

beforeEach(() => {
  vi.stubGlobal("fetch", send);
  stubSupabasePublicEnv();
  state.signedIn = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
  vi.unstubAllEnvs();
  cleanup();
});

// Council round 1, A22: every branch of the chooser's streamed part.
const SECOND = "00000000-0000-0000-0000-000000000002";
const FOREIGN = "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a";
const USER = "00000000-0000-4000-8000-0000000000c1";
let rowNumber = 0;

function row(
  tenantId: string,
  membershipRole: "staff" | "missionary",
  staffRole: ActiveAssignment["staffRole"],
) {
  rowNumber += 1;

  return {
    assignmentId: `00000000-0000-4000-8000-${rowNumber.toString(16).padStart(12, "0")}`,
    userId: USER,
    tenantId,
    revision: "r",
    membershipRole,
    staffRole,
    isTenantAdmin: false,
  };
}

function signedIn(rows: ReturnType<typeof row>[]) {
  state.signedIn = {
    kind: "signed_in",
    userId: USER,
    assignments: rows,
    organizationNames: new Map([
      [DEMO, "Demo Mission"],
      [SECOND, "Second Mission"],
    ]),
  };
}

async function redirectOf(
  Page: (typeof PAGES)[number][1],
  params: Params,
): Promise<string | null> {
  try {
    await streamedPart(Page, params);

    return null;
  } catch (error) {
    if (isRedirectError(error)) {
      const to = getURLFromRedirectError(error);

      return to;
    }

    throw error;
  }
}

describe("the chooser's redirects", () => {
  const ROWS = {
    "Mission Control": {
      one: () => [row(DEMO, "staff", "development")],
      several: () => [
        row(DEMO, "staff", "finance"),
        row(SECOND, "staff", "hr"),
      ],
    },
    "the missionary workspace": {
      one: () => [row(DEMO, "missionary", null)],
      several: () => [
        row(DEMO, "missionary", null),
        row(SECOND, "missionary", null),
      ],
    },
  } as const;

  it.each(PAGES)(
    "%s sends a signed-out person to sign-in",
    async (_s, Page) => {
      state.signedIn = { kind: "signed_out" };
      await expect(redirectOf(Page, {})).resolves.toBe("/login");
    },
  );

  it.each(PAGES)(
    "%s sends a person with no choice there to /no-access (an organization they do not belong to)",
    async (surface, Page) => {
      signedIn(ROWS[surface].several());
      await expect(redirectOf(Page, { tenant: FOREIGN })).resolves.toBe(
        "/no-access",
      );
      signedIn([]);
      await expect(redirectOf(Page, {})).resolves.toBe("/no-access");
    },
  );

  it.each(PAGES)(
    "%s takes a person with one choice straight to it, with the page they asked for",
    async (surface, Page) => {
      signedIn(ROWS[surface].one());
      await expect(
        redirectOf(Page, { next: "/settings?tab=account" }),
      ).resolves.toBe(`/${DEMO}/settings?tab=account`);
    },
  );

  it.each(PAGES)(
    "%s shows the choices to a person with several",
    async (surface, Page) => {
      signedIn(ROWS[surface].several());
      await expect(redirectOf(Page, {})).resolves.toBeNull();
      render(await streamedPart(Page, {}));
      expect(screen.getAllByRole("link")).toHaveLength(2);
    },
  );
});

// Council round 1, A9: a failed read used to throw, and with no error
// boundary on the route the person got the global error page.
// Council round 1, A13: the accessible name of each choice reads once,
// "Open Acme", not "Acme: Open Acme"; a role names its organization.
describe("the chooser's choices", () => {
  it("are named once, with the organization where a role alone would not say it", async () => {
    const { OrganizationChooser } =
      await import("../../../packages/ui/components/auth/organization-chooser");

    render(
      <OrganizationChooser
        organizations={[
          {
            tenantId: DEMO,
            name: "Acme",
            options: [{ subRole: null, href: `/${DEMO}` }],
          },
          {
            tenantId: "00000000-0000-0000-0000-000000000002",
            name: "Beta",
            options: [
              { subRole: "finance", href: "/b~finance" },
              { subRole: "hr", href: "/b~hr" },
            ],
          },
        ]}
      />,
    );

    expect(
      screen
        .getAllByRole("link")
        .map((link) => link.textContent?.replaceAll(/\s+/g, " ").trim()),
    ).toEqual(["Open Acme", "Beta: Finance", "Beta: HR"]);
  });

  it("head an organization only where its choices show roles alone", async () => {
    const { OrganizationChooser } =
      await import("../../../packages/ui/components/auth/organization-chooser");

    render(
      <OrganizationChooser
        organizations={[
          {
            tenantId: DEMO,
            name: "Acme",
            options: [{ subRole: null, href: `/${DEMO}` }],
          },
          {
            tenantId: "00000000-0000-0000-0000-000000000002",
            name: "Beta",
            options: [{ subRole: null, href: "/b" }],
          },
          {
            tenantId: "00000000-0000-0000-0000-000000000003",
            name: "Gamma",
            options: [{ subRole: "finance", href: "/g~finance" }],
          },
        ]}
      />,
    );

    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["Gamma"]);
    expect(
      screen
        .getAllByRole("link")
        .map((link) => link.textContent?.replaceAll(/\s+/g, " ").trim()),
    ).toEqual(["Open Acme", "Open Beta", "Gamma: Finance"]);
  });
});

describe("when the person's organizations cannot be read", () => {
  it.each(PAGES)(
    "%s shows an alert with a way to try again, not an error page",
    async (_surface, Page) => {
      state.signedIn = { kind: "unavailable" };

      render(await streamedPart(Page, {}));

      expect(
        screen.getByRole("heading", { level: 1, name: /organization/i }),
      ).toBeTruthy();
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toMatch(/could not be loaded/i);
      const retry = within(alert).getByRole("link", { name: "Try again" });
      expect(retry.getAttribute("href")).toBe("/choose-organization");
    },
  );

  it.each(PAGES)(
    "%s tries again with the same tenant and next page",
    async (_surface, Page) => {
      state.signedIn = { kind: "unavailable" };
      const next = `/${DEMO}/care?tab=open`;

      render(await streamedPart(Page, { tenant: DEMO, next }));

      const href = screen
        .getByRole("link", { name: "Try again" })
        .getAttribute("href");

      assert.isNotNull(href);

      const url = new URL(href, "https://app.test");
      expect(url.origin).toBe("https://app.test");
      expect(url.pathname).toBe("/choose-organization");
      expect(url.searchParams.get("tenant")).toBe(DEMO);
      expect(url.searchParams.get("next")).toBe(next);
    },
  );
});
