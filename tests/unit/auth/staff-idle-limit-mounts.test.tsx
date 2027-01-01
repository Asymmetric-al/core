// @vitest-environment node

import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import { isValidElement, Suspense } from "react";
import type { ReactElement, ReactNode } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { resolveAsyncElement } from "../helpers/resolve-async-element";

const TENANT = "00000000-0000-0000-0000-000000000001";

const WEBSITE = "00000000-0000-4000-8000-0000000000d1";

const SCOPE = {
  userId: "00000000-0000-4000-8000-0000000000c1",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-0000000000b1",
  addressPrefix: `/${TENANT}`,
};

const DEADLINES = {
  idleEndsAt: "2026-12-06T11:00:00.000Z",
  endsAt: "2026-12-06T22:00:00.000Z",
  checkedAt: "2026-12-06T10:00:00.000Z",
};

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The missionary root imports shared font variables whose local font calls require a Next build transform absent during this layout test.
vi.mock("next/font/local", () => ({ default: () => ({ variable: "" }) }));

function unexpectedWidget(): never {
  throw new Error("The staff reporter mount must not execute Payload widgets");
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Lexical's server components load document tab CSS in Node before the staff reporter can render, independent of Payload data.
vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/richtext-lexical/dist/exports/server/rsc.js",
  () => ({
    RscEntryLexicalCell: unexpectedWidget,
    RscEntryLexicalField: unexpectedWidget,
    LexicalDiffComponent: unexpectedWidget,
  }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The import map's server widgets import tab CSS before any request or provider can isolate them.
vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/rsc/index.js",
  () => ({
    WelcomeWidget: unexpectedWidget,
    CollectionCards: unexpectedWidget,
    CollectionQueryWidget: unexpectedWidget,
    ActivityWidget: unexpectedWidget,
  }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Payload's account view loads tab CSS during import, before the mounted layout reads the session.
vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/ui/dist/views/Account/index.js",
  () => ({ AccountView: unexpectedWidget }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Payload's dashboard registry loads tab CSS in Node before the request reaches the layout, outside the transport.
vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/serverFunctionRegistry.js",
  () => ({
    sharedServerFunctions: { "get-activity-widget-docs": unexpectedWidget },
  }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The server function bundle imports Payload CSS that Node cannot load while resolving the Web Studio reporter mount.
vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/next/dist/exports/layouts.js",
  () => ({ handleServerFunctions: async () => undefined }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The embedded shell imports the Payload client barrel including document tab CSS unsupported by this Node layout runner.
vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  () => ({
    QueryPresetsWhereField: unexpectedWidget,
    CollectionFilter: unexpectedWidget,
    CollectionQuerySortField: unexpectedWidget,
    RootProviders: function RootProviders(props: { children: ReactNode }) {
      return props.children;
    },
  }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Reading Payload root data requires an initialized CMS request and collections, outside the forwarded deadline check.
vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/ui/dist/layouts/Root/getRootLayoutData.js",
  () => ({ getRootLayoutData: async () => ({}) }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The embedded layout calls getPayload and executes CMS authentication before rendering its staff reporter, which must be checked without a database.
vi.mock(
  "../../../apps/admin/node_modules/payload/dist/index.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../apps/admin/node_modules/payload/dist/index.js")
    >()),
    parseCookies: () => new Map(),
    getPayload: async () => ({ config: {} }),
    getRequestLanguage: () => "en",
    getLocalI18n: async () => ({}),
    executeAuthStrategies: async () => ({
      responseHeaders: new Headers(),
      user: null,
    }),
    createPayloadRequest: async ({
      req,
      user = null,
    }: {
      req?: { headers: Headers };
      user?: object | null;
    }) => ({
      payload: {
        config: { admin: { components: {} } },
        find: async () => ({ docs: [{ id: WEBSITE, createdAt: "" }] }),
      },
      headers: req?.headers ?? new Headers(),
      user,
      i18n: {},
    }),
    getAccessResults: async () => ({ canAccessAdmin: true }),
  }),
);

const { StaffIdleLimit } =
  await import("../../../packages/ui/components/staff-idle-limit");

const { FragmentHistory } =
  await import("../../../packages/ui/components/fragment-history");

const { AssignmentWatch } =
  await import("../../../packages/database/assignment-watch");

const { TenantDocument } =
  await import("../../../packages/auth/tenant-navigation");

const { WebStudioDocument } =
  await import("../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document");

const { StaffIdleLimitFromRequest } =
  await import("../../../packages/ui/components/staff-idle-limit-from-request");

function findElement<Props extends object>(
  node: unknown,
  type: React.JSXElementConstructor<Props>,
): ReactElement<Props> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);

      if (found) {
        return found;
      }
    }

    return null;
  }

  if (!isValidElement<Props>(node)) {
    return null;
  }

  const element = node;

  if (element.type === type) {
    return element;
  }

  for (const value of Object.values(element.props)) {
    const found = findElement(value, type);

    if (found) {
      return found;
    }
  }

  return null;
}

const page = <p>the page</p>;

const surfaces: [string, string, () => Promise<ReactNode>][] = [
  [
    "Mission Control",
    "Mission Control",
    async () => {
      const { default: AppLayout } =
        await import("../../../apps/admin/app/(app)/layout");

      return await resolveAsyncElement(AppLayout({ children: page }));
    },
  ],
  [
    "Web Studio",
    "Mission Control",
    async () => {
      const { default: PayloadLayout } =
        await import("../../../apps/admin/app/(payload)/layout");

      return await resolveAsyncElement(<PayloadLayout>{page}</PayloadLayout>);
    },
  ],
  [
    "the missionary workspace",
    "Missionary Workspace",
    async () => {
      const { default: RootLayout } =
        await import("../../../apps/missionary/app/layout");

      const { MissionaryLayoutShell } =
        await import("../../../apps/missionary/app/_providers/missionary-layout-shell");

      const shell = findElement(
        RootLayout({ children: page }),
        MissionaryLayoutShell,
      );

      assert.isNotNull(shell);

      const rendered = renderToStaticMarkup(
        <PathnameContext.Provider value="/tasks">
          <MissionaryLayoutShell
            {...shell.props}
            workspace={<span>Workspace</span>}
          />
        </PathnameContext.Provider>,
      );

      expect(rendered).toBe("<span>Workspace</span>");

      return await resolveAsyncElement(shell.props.workspace);
    },
  ],
  [
    "the donor portal",
    (await import("@asym/config/site-client")).siteConfig.name,
    async () => {
      const { default: DonorDashboardLayout } =
        await import("../../../apps/donor/app/(dashboard)/donor-dashboard/layout");

      const boundary = findElement(
        DonorDashboardLayout({ children: page }),
        Suspense,
      );

      return await resolveAsyncElement(boundary?.props.children);
    },
  ],
];

const session = Buffer.from(
  JSON.stringify({
    access_token: "unit-session",
    refresh_token: "unit-refresh",
    expires_at: 4_102_444_800,
    user: { id: SCOPE.userId },
  }),
).toString("base64url");

const unexpected: string[] = [];
const PARTY = "00000000-0000-4000-8000-0000000000a1";
const ROOT = "https://example.supabase.co";
const headers = new Headers();

function sendFor(surface: string) {
  const donor = surface === "the donor portal";

  const workspaceRole =
    surface === "the missionary workspace" ? "missionary" : "staff";

  const role = donor ? "donor" : workspaceRole;

  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const endpoint = `${request.method} ${request.url}`;

    if (
      request.headers.get("apikey") === "anon-key" &&
      request.headers.get("authorization") === "Bearer unit-session"
    ) {
      if (endpoint === `GET ${ROOT}/auth/v1/user`) {
        return Response.json({ id: SCOPE.userId, email: "user@example.test" });
      }

      if (
        endpoint ===
        `GET ${ROOT}/rest/v1/profiles?select=id&user_id=eq.${SCOPE.userId}`
      ) {
        return Response.json({ id: SCOPE.userId });
      }

      if (
        endpoint === `POST ${ROOT}/rest/v1/rpc/current_user_assignments` &&
        (await request.text()) === "{}"
      ) {
        return Response.json([
          {
            id: SCOPE.assignmentId,
            user_id: SCOPE.userId,
            tenant_id: TENANT,
            role,
            staff_role: role === "staff" ? "development" : null,
            is_tenant_admin: role === "staff",
            updated_at: "2026-12-06T10:00:00.000Z",
          },
        ]);
      }

      if (
        surface === "Web Studio" &&
        endpoint === `POST ${ROOT}/rest/v1/rpc/current_user_organizations` &&
        (await request.text()) === "{}"
      ) {
        return Response.json([{ tenant_id: TENANT, name: "Alpha Mission" }]);
      }

      if (
        request.headers.get("x-asym-tenant") === TENANT &&
        request.headers.get("x-asym-assignment") === SCOPE.assignmentId
      ) {
        if (
          surface === "Web Studio" &&
          endpoint === `POST ${ROOT}/rest/v1/rpc/web_studio_active_sites` &&
          (await request.text()) === JSON.stringify({ p_tenant_id: TENANT })
        ) {
          return Response.json([{ id: WEBSITE, host: null }]);
        }

        if (
          surface === "Mission Control" &&
          endpoint ===
            `GET ${ROOT}/rest/v1/profiles?select=first_name%2Clast_name%2Cavatar_url&user_id=eq.${SCOPE.userId}`
        ) {
          return Response.json([
            {
              first_name: "Test",
              last_name: "Staff",
              avatar_url: null,
            },
          ]);
        }

        if (
          surface === "Mission Control" &&
          endpoint === `POST ${ROOT}/rest/v1/rpc/current_tenant_shell` &&
          (await request.text()) === "{}"
        ) {
          return Response.json([
            { id: TENANT, name: "Alpha Mission", slug: "alpha" },
          ]);
        }

        if (
          donor &&
          endpoint ===
            `GET ${ROOT}/rest/v1/account_links?select=party_id&tenant_id=eq.${TENANT}&user_id=eq.${SCOPE.userId}`
        ) {
          return Response.json([{ party_id: PARTY }]);
        }

        if (donor && endpoint === `POST ${ROOT}/rest/v1/rpc/donor_own_record`) {
          return Response.json([{ id: PARTY }]);
        }
      }
    }

    unexpected.push(endpoint);
    throw new Error(`Unexpected layout request: ${endpoint}`);
  };
}

function inRequest<T>(render: () => Promise<T>) {
  const request = new NextRequest("http://localhost/", { headers });
  request.cookies.set("sb-example-auth-token", `base64-${session}`);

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

  return workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, render),
  );
}

afterEach(() => {
  const results = vi.mocked(fetch).mock.settledResults;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  assert.deepEqual(unexpected.splice(0), []);
  assert.deepEqual(
    results.filter((result) => result.type !== "fulfilled"),
    [],
  );
});

test("names the organization in the donor portal of its own address, and keeps the limit there", async () => {
  stubSupabasePublicEnv();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  vi.stubEnv("DONOR_ACCOUNT_ZONE", "account.localhost:3000");
  const send = sendFor("the donor portal");

  vi.stubGlobal(
    "fetch",
    vi.fn(async (...sent: Parameters<typeof send>) =>
      new Request(...sent).url.endsWith("/rpc/resolve_donor_account_name")
        ? Response.json([{ tenant_id: TENANT, display_name: "Hope Mission" }])
        : await send(...sent),
    ),
  );
  headers.set("host", "hope.account.localhost:3000");
  headers.set("x-asym-role-class", "donor");
  headers.set("x-asym-account-tenant", TENANT);
  headers.set("x-asym-staff-deadlines", JSON.stringify(DEADLINES));

  try {
    const render = surfaces.find(([name]) => name === "the donor portal")?.[2];
    assert.isDefined(render);

    const mount = findElement(
      await inRequest(render),
      StaffIdleLimitFromRequest,
    );

    await expect(
      inRequest(() => resolveAsyncElement(mount)),
    ).resolves.toMatchObject({
      type: StaffIdleLimit,
      props: {
        deadlines: DEADLINES,
        appName: "Hope Mission",
        holdTypedWork: true,
      },
    });
  } finally {
    headers.delete("x-asym-account-tenant");
    headers.delete("x-asym-role-class");
    headers.delete("x-asym-staff-deadlines");
  }
});

describe.each(surfaces)("%s", (surface, appName, render) => {
  beforeEach(() => {
    stubSupabasePublicEnv();
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    vi.stubEnv("RESEND_API_KEY", undefined);
    vi.stubEnv(
      "PAYLOAD_DATABASE_URI",
      "postgresql://unit:unit@127.0.0.1:1/unit",
    );
    vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
    vi.stubEnv("PAYLOAD_SECRET", "unit-test-payload-secret");
    vi.stubGlobal("fetch", vi.fn(sendFor(surface)));
    headers.set("host", "localhost");
    headers.set("x-asym-pathname", `/${TENANT}/tasks`);
    headers.set("x-asym-address-prefix", SCOPE.addressPrefix);
    headers.delete("x-asym-staff-deadlines");
  });

  it(`renders the staff reporter, naming ${appName}, from the deadlines Proxy forwarded`, async () => {
    const mount = findElement(
      await inRequest(render),
      StaffIdleLimitFromRequest,
    );

    expect(mount?.props).toEqual({ appName, holdTypedWork: true });
    headers.set("x-asym-staff-deadlines", JSON.stringify(DEADLINES));
    const reporter = await inRequest(() => resolveAsyncElement(mount));

    if (!isValidElement(reporter)) {
      throw new Error("Expected the staff idle limit reporter");
    }

    expect(reporter.type).toBe(StaffIdleLimit);
    expect(reporter.props).toEqual({
      deadlines: DEADLINES,
      appName,
      holdTypedWork: true,
    });
  });

  it("watches the assignment of a staff or missionary page, whose scope names a tenant administrator, and not of a donor's (AL-2671, FR-108)", async () => {
    const tree = await inRequest(render);
    const tenant = findElement(tree, TenantDocument);
    const studio = findElement(tree, WebStudioDocument);

    const watching = new Map([
      ["Mission Control", { tenant: true, studio: false, administrator: true }],
      ["Web Studio", { tenant: false, studio: true, administrator: true }],
      [
        "the missionary workspace",
        { tenant: true, studio: false, administrator: false },
      ],
      [
        "the donor portal",
        { tenant: false, studio: false, administrator: false },
      ],
    ]);

    expect({
      tenant: tenant !== null,
      studio: findElement(studio, AssignmentWatch) !== null,
      administrator: (tenant ?? studio)?.props.scope.isTenantAdmin === true,
    }).toEqual(watching.get(surface));
  });

  it("hands links to a place on the page to the router: a staff or missionary page in its signed-in layout, a donor's in the root layout (FR-175)", async () => {
    const mount = findElement(await inRequest(render), FragmentHistory);

    expect(mount !== null).toBe(surface !== "the donor portal");
  });

  it("renders the reporter without deadlines for a session with no limit, so that typed text can still be covered (AL-2671, FR-155)", async () => {
    const mount = findElement(
      await inRequest(render),
      StaffIdleLimitFromRequest,
    );

    await expect(
      inRequest(() => resolveAsyncElement(mount)),
    ).resolves.toMatchObject({
      type: StaffIdleLimit,
      props: { deadlines: null, appName, holdTypedWork: true },
    });
  });
});
