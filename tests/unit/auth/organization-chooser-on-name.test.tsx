// @vitest-environment jsdom
import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { NextRequest } from "next/server";
import type { SignedInAssignments } from "../../../packages/auth/context";
import type { ActiveAssignment } from "../../../packages/auth/principal/types";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { cleanup, render, screen } from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { ReactElement } from "react";

const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const USER = "00000000-0000-4000-8000-0000000000c1";

interface ChooserFixture {
  signedIn: SignedInAssignments | null;
  headers: Map<string, string>;
}

const state = vi.hoisted((): ChooserFixture => ({
  signedIn: null,
  headers: new Map<string, string>(),
}));

function inRequest<T>(request: NextRequest, read: () => Promise<T>) {
  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  const work = createWorkStore({
    page: request.nextUrl.pathname,
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: { default: { stale: 0, revalidate: 0, expire: 60 } },
      cacheComponents: true,
      validationLevel: "warning",
      staticPageGenerationTimeout: 60,
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 60_000,
        durableUseCacheEntries: false,
      },
      waitUntil: undefined,
      onClose: vi.fn<(callback: () => void) => void>(),
      onAfterTaskError: undefined,
    },
  });

  return workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, read),
  );
}

const token = "fixture-access";

function cookieFor(userId: string) {
  const session = {
    access_token: token,
    refresh_token: "fixture-refresh",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: userId },
  };

  return `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
}

const unexpected: string[] = [];

async function provider(input: RequestInfo | URL, init?: RequestInit) {
  const req = new Request(input, init);
  const user = state.signedIn;

  if (
    req.headers.get("authorization") === `Bearer ${token}` &&
    req.headers.get("apikey") === "anon-key"
  ) {
    if (
      req.method === "GET" &&
      req.url === "https://example.supabase.co/auth/v1/user"
    ) {
      return Response.json({ id: USER });
    }

    if (
      req.method === "POST" &&
      req.url ===
        "https://example.supabase.co/rest/v1/rpc/current_user_assignments"
    ) {
      if (user?.kind === "unavailable") {
        return Response.json({ message: "unavailable" }, { status: 400 });
      }

      if (user?.kind === "signed_in") {
        return Response.json(
          user.assignments.map((held) => ({
            id: held.assignmentId,
            user_id: held.userId,
            tenant_id: held.tenantId,
            role: held.membershipRole,
            staff_role: held.staffRole,
            is_tenant_admin: held.isTenantAdmin,
            updated_at: held.revision,
          })),
        );
      }
    }

    if (
      req.method === "POST" &&
      req.url ===
        "https://example.supabase.co/rest/v1/rpc/current_user_organizations"
    ) {
      if (user?.kind === "unavailable") {
        return Response.json([]);
      }

      if (user?.kind === "signed_in") {
        return Response.json(
          Array.from(user.organizationNames, ([tenant_id, name]) => ({
            tenant_id,
            name,
          })),
        );
      }
    }
  }

  unexpected.push(`${req.method} ${req.url}`);
  throw new Error("Unexpected organization lookup");
}

function chooserRequest<T>(read: () => Promise<T>) {
  const headers = new Headers(Object.fromEntries(state.headers));
  headers.set("host", "localhost");
  headers.set("cookie", `sb-example-auth-token=${cookieFor(USER)}`);

  return inRequest(
    new NextRequest("http://localhost/choose-organization", { headers }),
    read,
  );
}

const { loadOrganizationChoices: loadChoices } =
  await import("../../../packages/api/src/auth/organization-choices");

const { default: AdminChooserPage } =
  await import("../../../apps/admin/app/(auth)/choose-organization/page");

const { default: MissionaryChooserPage } =
  await import("../../../apps/missionary/app/choose-organization/page");

function loadOrganizationChoices(input: Parameters<typeof loadChoices>[0]) {
  return chooserRequest(() => loadChoices(input));
}

let n = 0;

function row(
  tenantId: string,
  membershipRole: "staff" | "missionary" | "donor",
  staffRole: ActiveAssignment["staffRole"],
) {
  n += 1;

  return {
    assignmentId: `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
    userId: USER,
    tenantId,
    revision: "r",
    membershipRole,
    staffRole,
    isTenantAdmin: false,
  };
}

const P = [
  row(TA, "staff", "development"),
  row(TA, "staff", "finance"),
  row(TB, "staff", "development"),
  row(TA, "missionary", null),
  row(TB, "missionary", null),
];

const Q = [row(TA, "staff", "member_care")];

function signedIn(assignments: ReturnType<typeof row>[]) {
  state.signedIn = {
    kind: "signed_in",
    userId: USER,
    assignments,
    organizationNames: new Map([
      [TA, "Demo Mission"],
      [TB, "Second Mission"],
    ]),
  };
}

type Page = typeof AdminChooserPage;

async function streamedPart(
  Page: Page,
  params: Record<string, string>,
): Promise<ReactElement> {
  const element = Page({ searchParams: Promise.resolve(params) }) as {
    props: {
      children: {
        type: (p: unknown) => Promise<ReactElement>;
        props: unknown;
      };
    };
  };

  const choices = element.props.children;

  return await chooserRequest(() => choices.type(choices.props));
}

async function redirectOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!isRedirectError(error)) {
      throw error;
    }

    return getURLFromRedirectError(error);
  }

  throw new Error("expected a redirect");
}

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  state.headers = new Map([
    ["x-asym-name-tenant", TA],
    ["x-asym-name-generation", "7"],
  ]);
  signedIn(P);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubGlobal("fetch", provider);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
  vi.unstubAllEnvs();
});

describe("on: the staff chooser", () => {
  it("lists exactly A's ~finance and ~development, each linking /~<sub-role>/<next> (base: hrefs with A's ID)", async () => {
    await expect(
      loadOrganizationChoices({ roleClass: "staff", next: "/gifts?x=1" }),
    ).resolves.toEqual({
      kind: "ok",
      organizations: [
        {
          tenantId: TA,
          name: "Demo Mission",
          options: [
            { subRole: "finance", href: "/~finance/gifts?x=1" },
            { subRole: "development", href: "/~development/gifts?x=1" },
          ],
        },
      ],
    });
  });

  it("keeps next without the sub-role it carried, and ignores ?tenant=<B>", async () => {
    const choices = await loadOrganizationChoices({
      roleClass: "staff",
      tenantId: TB,
      next: "/~member_care/x",
    });

    expect(choices).toMatchObject({
      organizations: [
        {
          tenantId: TA,
          options: [{ href: "/~finance/x" }, { href: "/~development/x" }],
        },
      ],
    });
  });

  it.each([
    ["the name's own", `/${TA}/gifts`],
    ["another organization's", `/${TB}/gifts`],
    ["the name's own in capitals", `/${TA.toUpperCase()}/gifts`],
    ["the name's own with a sub-role", `/${TA}~finance/gifts`],
  ])(
    "builds no address with %s organization ID from next: each option leads home (base: /~finance/<id>/gifts)",
    async (_label, next) => {
      const home = await loadOrganizationChoices({ roleClass: "staff" });
      await expect(
        loadOrganizationChoices({ roleClass: "staff", next }),
      ).resolves.toEqual(home);
    },
  );

  it("sends Q home when next starts with an organization ID (base: /<A>/gifts)", async () => {
    signedIn(Q);
    await expect(
      redirectOf(streamedPart(AdminChooserPage, { next: `/${TA}/gifts` })),
    ).resolves.toBe("/");
  });

  it("sends Q, with one row, straight to next with no prefix (base: /<A>/gifts)", async () => {
    signedIn(Q);
    await expect(
      redirectOf(
        streamedPart(AdminChooserPage, { next: "/gifts", tenant: TB }),
      ),
    ).resolves.toBe("/gifts");
  });

  it("renders P's two options as links with no ID", async () => {
    render(await streamedPart(AdminChooserPage, { next: "/gifts" }));

    const hrefs = screen
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));

    expect(hrefs).toEqual([
      "/admin/~finance/gifts",
      "/admin/~development/gifts",
    ]);
  });

  it("sets no tenant on its retry address (base: ?tenant=<B>)", async () => {
    state.signedIn = { kind: "unavailable" };
    await expect(
      loadOrganizationChoices({
        roleClass: "staff",
        tenantId: TB,
        next: "/gifts",
      }),
    ).resolves.toEqual({
      kind: "unavailable",
      retryHref: "/choose-organization?next=%2Fgifts",
    });
  });
});

describe("on: the missionary chooser never lists", () => {
  it("sends P, with one missionary row in A, straight to next (base: /<A>/feed)", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    await expect(
      redirectOf(streamedPart(MissionaryChooserPage, { next: "/feed" })),
    ).resolves.toBe("/feed");
  });
});
