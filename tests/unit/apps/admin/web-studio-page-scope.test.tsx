// @vitest-environment node

import { isDeepStrictEqual } from "node:util";

import { BasePayload } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { isValidElement } from "react";
import { renderToStaticMarkup, renderToReadableStream } from "react-dom/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { WebStudioPageScope } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document";
import { WebStudioShownPage } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-shown-page";
import {
  WEB_STUDIO_SEGMENT,
  WEB_STUDIO_TENANT_COOKIE,
} from "../../../../packages/auth/web-studio";
import { DocumentScopeProvider } from "../../../../packages/database/document-scope";

import type { ReactNode } from "react";

/**
 * A client navigation inside Web Studio renders the page again but not the
 * layout, so the layout's gate alone would let a page rendered for the
 * organization another tab just chose land in a document opened for the old
 * one. Each Web Studio page therefore asks the gate on its own render and
 * renders under the scope it returns, through slice A's
 * DocumentScopeProvider, which in a document opened for another scope renders
 * nothing and reloads (document-scope.test.tsx proves that part; the
 * end-to-end suite proves the whole). AL-2675, council C1.
 *
 * Node, not jsdom: the real page modules import `@payload-config`, which
 * resolves only when Vitest transforms for the server.
 */

const WEBSITE = "00000000-0000-4000-8000-0000000000ee";

const SIBLING = "00000000-0000-4000-8000-0000000000ef";
const LINKED_DOC = "00000000-0000-4000-8000-000000000007";

const SCOPE_B = {
  webStudioSiteId: WEBSITE,
  userId: "00000000-0000-4000-8000-0000000000c1",
  tenantId: "00000000-0000-0000-0000-000000000002",
  assignmentId: "00000000-0000-4000-8000-0000000000b1",
  addressPrefix: "",
  sessionSignal: null,
};

const LIST_PREFERENCE = {
  and: [
    { key: { equals: "collection-pages" } },
    { "user.relationTo": { equals: "principal-links" } },
    { "user.value": { equals: SCOPE_B.userId } },
  ],
};

const state = vi.hoisted(() => ({
  signedIn: false,
  userReads: 0,
  studioAvailable: true,
  order: new Array<string>(),
  metadata: 0,
  selection: "",
  bookmark: "",
  linked: vi.fn<(query: unknown) => { docs: object[] }>(),
  searches: new Array<unknown>(),
}));

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  bfcacheId: "",
};

const markup = (view: ReactNode) =>
  renderToStaticMarkup(
    <AppRouterContext value={router}>{view}</AppRouterContext>,
  );

const inside = (view: ReactNode) =>
  isValidElement<{ children?: ReactNode }>(view) ? view.props.children : null;

const session = JSON.stringify({
  access_token: "scope-user",
  refresh_token: "scope-refresh",
  expires_at: 4_102_444_800,
  user: { id: SCOPE_B.userId },
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Run both Web Studio page functions in Node without a Next render pass so their gate and Payload read order can be checked.
vi.mock("next/server", () => ({ connection: async () => undefined }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Provide the catch-all document pathname to the draft render outside the Next request store.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (key: string) =>
      key === WEB_STUDIO_TENANT_COOKIE && state.selection
        ? { value: state.selection }
        : undefined,
    getAll: () =>
      state.signedIn
        ? [{ name: "__Host-sb-example-auth-token", value: session }]
        : [],
  }),
  headers: async () =>
    new Headers({
      "x-forwarded-proto": "https",
      "x-asym-web-studio-search": state.bookmark,
      "x-asym-pathname": state.bookmark
        ? "/web-studio/collections/pages"
        : "/web-studio/collections/pages/00000000-0000-4000-8000-000000000007",
      cookie: state.signedIn
        ? `__Host-sb-example-auth-token=base64-${Buffer.from(session).toString("base64url")}`
        : "",
    }),
}));

function unexpectedWidget(): never {
  throw new Error("The unit render cannot mount a Payload admin widget");
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Payload widget server components import DocumentHeader CSS in Node before RootPage can render. No request adapter can load that stylesheet.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/rsc/index.js",
  () => ({
    WelcomeWidget: unexpectedWidget,
    CollectionCards: unexpectedWidget,
    CollectionQueryWidget: unexpectedWidget,
    ActivityWidget: unexpectedWidget,
  }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Lexical server fields import Payload CSS at module load. The page scope test reaches no field or editor provider.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/richtext-lexical/dist/exports/server/rsc.js",
  () => ({
    RscEntryLexicalCell: unexpectedWidget,
    RscEntryLexicalField: unexpectedWidget,
    LexicalDiffComponent: unexpectedWidget,
  }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Payload AccountView imports DocumentHeader CSS before a provider can mount. This request renders a collection page only.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/views/Account/index.js",
  () => ({
    AccountView: unexpectedWidget,
  }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The Payload dashboard registry loads DocumentHeader CSS before any server function can be intercepted by transport.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/serverFunctionRegistry.js",
  () => ({
    sharedServerFunctions: { "get-activity-widget-docs": unexpectedWidget },
  }),
);

// The catch-all page: Payload's own admin view.
// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Record the first Payload admin render after the scope check without booting the Payload admin application.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/next/dist/exports/views.js",
  () => ({
    RootPage: async ({ searchParams }: { searchParams: Promise<unknown> }) => {
      state.order.push("payload");
      state.searches.push(await searchParams);

      return <p>Payload view</p>;
    },
    generatePageMetadata: async () => {
      state.metadata += 1;

      return {};
    },
  }),
);

// The draft preview: its reads, as a signed-in editor sees them.
// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Supply the draft store at Payload initialization without opening Postgres while retaining the real request and authentication functions.
vi.mock(
  "../../../../apps/admin/node_modules/payload/dist/index.js",
  async (original) => ({
    ...(await original<
      typeof import("../../../../apps/admin/node_modules/payload/dist/index.js")
    >()),
    getPayload: async ({
      config,
      importMap,
    }: Parameters<BasePayload["init"]>[0]) => {
      assert.equal(state.order[0], "gate");

      if (importMap) {
        state.order.push("payload");
      }

      const payload = new BasePayload();
      payload.config = await config;

      const principal = payload.config.collections.find(
        ({ slug }) => slug === payload.config.admin.user,
      );

      assert.isDefined(principal);
      payload.authStrategies = principal.auth.strategies;

      return Object.assign(payload, {
        find: async (query: Parameters<BasePayload["find"]>[0]) => {
          const { collection, where } = query;

          if (["pages", "forms", "navigation"].includes(collection)) {
            return state.linked(query);
          }

          if (collection === "site-presentations") {
            assert.equal(state.order[0], "gate");

            return {
              docs: [WEBSITE, SIBLING].map((id) => ({
                id,
                createdAt: "2026-01-01",
              })),
            };
          }

          return {
            docs: isDeepStrictEqual(where, LIST_PREFERENCE)
              ? [{ id: "preference", value: { limit: 5000 } }]
              : [{ id: SCOPE_B.userId, email: null }],
          };
        },
        findByID: async () => {
          state.order.push("payload");

          return {
            id: "00000000-0000-4000-8000-000000000007",
            _status: "draft",
            title: "Draft preview title",
            tenant: SCOPE_B.tenantId,
            layout: [],
            content: null,
            summary: null,
            site: WEBSITE,
          };
        },
      });
    },
  }),
);

const { default: CatchAllPage, generateMetadata } =
  await import("../../../../apps/admin/app/(payload)/web-studio/[[...segments]]/page");

const { default: PreviewPage } =
  await import("../../../../apps/admin/app/(payload)/web-studio/preview/[collection]/[id]/page");

const unexpected: unknown[] = [];

beforeEach(() => {
  state.signedIn = false;
  state.studioAvailable = true;
  state.order = [];
  state.metadata = 0;
  state.selection = "";
  state.bookmark = "";
  state.linked.mockReset();
  state.searches = [];
  state.userReads = 0;
  vi.stubEnv("E2E_AUTH_BYPASS", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const req = new Request(input, init);

        if (req.headers.get("authorization") !== "Bearer scope-user") {
          throw new Error("Wrong session");
        }

        const operation = `${req.method} ${req.url}`;

        if (
          operation.startsWith(
            "GET https://example.supabase.co/rest/v1/site_release_heads?",
          )
        ) {
          const { searchParams } = new URL(req.url);
          assert.equal(searchParams.get("tenant_id"), `eq.${SCOPE_B.tenantId}`);
          assert.equal(searchParams.get("doc_kind"), "eq.page");
          assert.equal(
            searchParams.get("doc_id"),
            "in.(00000000-0000-4000-8000-000000000007)",
          );

          return Response.json([]);
        }

        switch (operation) {
          case "GET https://example.supabase.co/auth/v1/user": {
            state.userReads += 1;

            if (state.userReads === 1) {
              state.order.push("gate");
            } else {
              assert.equal(state.order[0], "gate");

              if (!state.studioAvailable) {
                return Response.json(
                  { message: "Temporarily unavailable" },
                  { status: 503 },
                );
              }
            }

            return Response.json({ id: SCOPE_B.userId });
          }

          case "POST https://example.supabase.co/rest/v1/rpc/web_studio_active_sites": {
            return Response.json([
              { id: WEBSITE, host: "bravo.example.org" },
              ...(state.selection || state.bookmark
                ? [{ id: SIBLING, host: "other.example.org" }]
                : []),
            ]);
          }

          case "POST https://example.supabase.co/rest/v1/rpc/current_user_assignments": {
            return Response.json([
              {
                id: SCOPE_B.assignmentId,
                user_id: SCOPE_B.userId,
                tenant_id: SCOPE_B.tenantId,
                role: "staff",
                staff_role: "development",
                is_tenant_admin: false,
                updated_at: "1",
              },
            ]);
          }

          case "POST https://example.supabase.co/rest/v1/rpc/current_user_organizations": {
            return Response.json([
              { tenant_id: SCOPE_B.tenantId, name: "Bravo Mission" },
            ]);
          }

          default: {
            throw new Error(operation);
          }
        }
      } catch (error) {
        unexpected.push(error);
        throw error;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  assert.deepEqual(unexpected.splice(0), []);
});

describe.each([
  [
    "Payload's catch-all page",
    () =>
      CatchAllPage({
        params: Promise.resolve({
          segments: [
            "collections",
            "pages",
            "00000000-0000-4000-8000-000000000007",
          ],
        }),
        searchParams: Promise.resolve({}),
      }),
    "/web-studio/collections/pages/00000000-0000-4000-8000-000000000007",
    "Payload view",
  ],
  [
    "the draft preview",
    () =>
      PreviewPage({
        params: Promise.resolve({
          collection: "pages",
          id: "00000000-0000-4000-8000-000000000007",
        }),
      }),
    "/web-studio/preview/pages/00000000-0000-4000-8000-000000000007",
    "Draft preview title",
  ],
])("%s", (_label, open, pathname, content) => {
  it("asks the gate on its own render, before any Payload read, and renders under its scope", async () => {
    await expect(open()).rejects.toMatchObject({
      digest: `NEXT_REDIRECT;replace;/login?next=${encodeURIComponent(pathname)};307;`,
    });
    expect(state.order).toEqual([]);
    expect(state.userReads).toBe(0);
    state.signedIn = true;
    const element: unknown = await open();

    expect(state.order).toEqual(["gate", "payload"]);
    expect(state.order[0]).toBe("gate");
    expect(state.userReads).toBe(pathname.includes("/preview/") ? 2 : 1);
    expect(isValidElement(element)).toBe(true);

    if (
      !isValidElement<Parameters<typeof WebStudioPageScope>[0]>(element) ||
      element.type !== WebStudioPageScope
    ) {
      throw new TypeError("Expected the Web Studio scope component");
    }

    // Web Studio's own client wrapper of DocumentScopeProvider: the segment
    // carries a function, which cannot pass from this server component
    // (council on the joined release, JC1).
    expect(element.type).toBe(WebStudioPageScope);
    expect(element.props.scope).toEqual(SCOPE_B);

    // Valid on Web Studio's pages only, as its document's scope is.
    const provider = WebStudioPageScope(element.props);

    if (
      !isValidElement<Parameters<typeof DocumentScopeProvider>[0]>(provider) ||
      provider.type !== DocumentScopeProvider
    ) {
      throw new TypeError("Expected the document scope provider");
    }

    expect(provider.type).toBe(DocumentScopeProvider);
    expect(provider.props.scope).toEqual(SCOPE_B);
    expect(provider.props.segment).toBe(WEB_STUDIO_SEGMENT);
    expect(markup(element.props.children)).toContain(content);
  });
});

describe("Web Studio page admission", () => {
  const page = (segments: string[]) => ({
    params: Promise.resolve({ segments }),
    searchParams: Promise.resolve({}),
  });

  it.each([
    "forgot",
    "reset/token",
    "create-first-user",
    "verify/token",
    "logout-inactivity",
    "unauthorized",
    "collections/pages/00000000-0000-4000-8000-000000000007/api",
    "collections/principal-links",
    "collections/media/create",
    "collections/navigation/7/versions",
    "collections/pages/unknown",
    "collections/pages/00000000-0000-4000-8000-000000000007/versions/7/extra",
    "collections/pages/00000000-0000-4000-8000-000000000007%2Fapi",
    "collections/pages//7",
    "collections/Pages",
    "collections/pages/..",
    "globals/home",
  ])("keeps %s out of the provider and its metadata", async (path) => {
    state.signedIn = true;
    const args = page(path.split("/"));
    await expect(generateMetadata(args)).resolves.toMatchObject({
      title: "Page not found",
      robots: { index: false },
    });
    await expect(CatchAllPage(args)).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    expect(state.metadata).toBe(0);
    expect(state.order).toEqual(["gate"]);
  });

  it.each([
    "",
    "account",
    "templates",
    "pages/new-from-template",
    "collections/pages",
    "collections/pages/create",
    "collections/forms/create",
    "collections/forms/00000000-0000-4000-8000-000000000007",
    "collections/navigation/create",
    "collections/media/00000000-0000-4000-8000-000000000007",
    "collections/pages/00000000-0000-4000-8000-000000000007/versions",
    "collections/pages/00000000-0000-4000-8000-000000000007/versions/00000000-0000-4000-8000-000000000008",
  ])("renders the offered view %s", async (path) => {
    state.signedIn = true;
    const args = page(path ? path.split("/") : []);
    await generateMetadata(args);
    const scoped = inside(await CatchAllPage(args));
    expect(state.metadata).toBe(1);
    const savedRowCount = path === "collections/pages" ? ["payload"] : [];

    const starterReads = [
      "",
      "templates",
      "pages/new-from-template",
      "collections/pages/create",
    ].includes(path)
      ? ["payload"]
      : [];

    expect(state.order).toEqual([
      "gate",
      ...savedRowCount,
      "payload",
      ...starterReads,
    ]);

    const shown = starterReads.length > 0 ? inside(scoped) : scoped;
    expect(isValidElement(shown) && shown.type).toBe(WebStudioShownPage);
    expect(markup(shown)).toBe("<p>Payload view</p>");
  });

  it("uses the same page title for a direct visit to a missing address", async () => {
    const { metadata } =
      await import("../../../../apps/admin/app/(payload)/web-studio/[[...segments]]/not-found");

    expect(metadata).toMatchObject({
      title: "Page not found",
      robots: { index: false },
    });
  });

  const wanted = "/web-studio/collections/pages?sort=-updatedAt&page=3";

  const enter = (redirect?: string | string[], path = "login") =>
    CatchAllPage({
      ...page([path]),
      searchParams: Promise.resolve<Record<string, string | string[]>>(
        redirect === undefined ? {} : { redirect },
      ),
    });

  it("returns a staff member to the requested list with its query after signing in", async () => {
    state.signedIn = true;
    await expect(enter(wanted)).rejects.toMatchObject({
      digest: `NEXT_REDIRECT;replace;${wanted};307;`,
    });
    expect(state.order).toEqual(["gate", "payload"]);
    expect(state.userReads).toBe(2);
  });

  it.each([
    undefined,
    "//outside.example/",
    "/web-studio/unknown",
    "/web-studio/api/pages",
    "/web-studio/login",
    "/web-studio/logout",
    "/web-studio/organization",
    [wanted, wanted],
  ])("falls back to the Studio home for %j", async (redirect) => {
    state.signedIn = true;
    await expect(enter(redirect)).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/web-studio;307;",
    });
    expect(state.order).toEqual(["gate", "payload"]);
  });

  it("keeps the existing sign-out destination", async () => {
    state.signedIn = true;
    await expect(enter(wanted, "logout")).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/web-studio;307;",
    });
    expect(state.order).toEqual(["gate"]);
  });

  it("stops the document layout before the editor on a temporary Studio read failure", async () => {
    const { default: PayloadLayout } =
      await import("../../../../apps/admin/app/(payload)/layout");

    state.signedIn = true;
    state.studioAvailable = false;

    const render = await renderToReadableStream(
      <PayloadLayout>
        <p>Private draft</p>
      </PayloadLayout>,
    );

    const screen = await new Response(render).text();
    expect(screen).toContain("Web Studio can’t open right now");
    expect(screen).toContain("Try again");
    expect(screen).toContain("Back to Mission Control");
    expect(screen).not.toContain("Private draft");
    expect(state.order).toEqual(["gate", "payload"]);
  });

  it("stops on a failed Studio read and offers another try instead of returning to the dashboard", async () => {
    state.signedIn = true;
    state.studioAvailable = false;
    const result = await enter(wanted);

    if (
      !isValidElement<Parameters<typeof WebStudioPageScope>[0]>(result) ||
      result.type !== WebStudioPageScope
    ) {
      throw new TypeError("Expected a scoped recovery screen");
    }

    const message = renderToStaticMarkup(result.props.children);
    expect(message).toContain("Web Studio can’t open right now");
    expect(message).toContain("Try again");
    expect(message).not.toContain("This account can’t open");
    expect(state.order).toEqual(["gate", "payload"]);

    state.studioAvailable = true;
    state.userReads = 0;
    state.order = [];
    await expect(enter(wanted)).rejects.toMatchObject({
      digest: `NEXT_REDIRECT;replace;${wanted};307;`,
    });
  });
});

describe("a bookmarked list that needs a website choice", () => {
  const query = "?where%5Btitle%5D%5Bequals%5D=One%26Two&sort=a&sort=b";
  const next = encodeURIComponent(`/web-studio/collections/pages${query}`);
  const digest = `NEXT_REDIRECT;replace;/web-studio/organization?next=${next}&website=1;307;`;

  beforeEach(() => {
    state.signedIn = true;
    state.bookmark = query;
  });

  it("keeps repeated values and escaped filters on a client navigation", async () => {
    await expect(
      CatchAllPage({
        params: Promise.resolve({ segments: ["collections", "pages"] }),
        searchParams: Promise.resolve({
          "where[title][equals]": "One&Two",
          sort: ["a", "b"],
        }),
      }),
    ).rejects.toMatchObject({ digest });
  });

  it("keeps the proxy query when the document layout redirects first", async () => {
    const { default: PayloadLayout } =
      await import("../../../../apps/admin/app/(payload)/layout");

    await expect(
      renderToReadableStream(
        <PayloadLayout>
          <p>Private draft</p>
        </PayloadLayout>,
        { onError: () => undefined },
      ),
    ).rejects.toMatchObject({ digest });
  });
});

describe("Studio list filters", () => {
  it.each([
    { equals: undefined },
    { greater_than: new Date("2026-01-01T00:00:00Z") },
  ])(
    "preserves both drawer groups alongside a partly filled or dated condition %o",
    async (field) => {
      const { studioListArguments } =
        await import("../../../../apps/admin/src/cms/web-studio-list-query");

      const and = [{ title: { equals: "News" } }];
      const or = [{ slug: { equals: "today" } }];
      const query = { page: 1, where: { and, or, updatedAt: field } };
      const args = { collectionSlug: "pages", query, drawerSlug: "pages" };
      const call = { name: "render-list", args };
      const grouped = studioListArguments(call);

      expect(grouped).toStrictEqual({
        ...call,
        args: {
          ...args,
          query: {
            page: 1,
            where: { and: [...and, ...or, { updatedAt: field }] },
          },
        },
      });

      expect(studioListArguments(grouped)).toStrictEqual(grouped);
      expect(query.where).toStrictEqual({ and, or, updatedAt: field });
    },
  );

  it("keeps a scalar and repeated values beside bookmarked groups and redirects only once", async () => {
    const { groupedListQuery } =
      await import("../../../../apps/admin/src/cms/web-studio-list-query");

    const query = groupedListQuery({
      "where[and][0][title][equals]": "News",
      "where[or][0][slug][in]": ["here", "there"],
      "where[extra]": "1",
      limit: "10",
    });

    const grouped = {
      limit: "10",
      "where[and][0][title][equals]": "News",
      "where[and][1][slug][in][0]": "here",
      "where[and][1][slug][in][1]": "there",
      "where[and][2][extra]": "1",
    };

    expect(query).toBe(new URLSearchParams(grouped).toString());
    expect(groupedListQuery(grouped)).toBeNull();
  });

  it("redirects the list once so the rows, count and selection keep both groups and all other parameters", async () => {
    state.signedIn = true;
    const params = Promise.resolve({ segments: ["collections", "pages"] });

    const extra = {
      page: "2",
      sort: ["title", "-createdAt"],
      next: "//outside.example",
      limit: "25",
    };

    const searchParams = Promise.resolve({
      ...extra,
      "where[and][0][title][equals]": "Sons & daughters",
      "where[or][0][id][in][0]": "a",
      "where[or][0][id][in][1]": "b",
    });

    const query = new URLSearchParams();
    query.append("page", "2");
    query.append("sort", "title");
    query.append("sort", "-createdAt");
    query.append("next", "//outside.example");
    query.append("limit", "25");

    const grouped = {
      "where[and][0][title][equals]": "Sons & daughters",
      "where[and][1][id][in][0]": "a",
      "where[and][1][id][in][1]": "b",
    };

    for (const [key, value] of Object.entries(grouped)) {
      query.append(key, value);
    }

    await expect(CatchAllPage({ params, searchParams })).rejects.toMatchObject({
      digest: `NEXT_REDIRECT;replace;/web-studio/collections/pages?${query};307;`,
    });
    expect(state.order).toEqual(["gate"]);
    state.userReads = 0;
    await CatchAllPage({
      params,
      searchParams: Promise.resolve({ ...extra, ...grouped }),
    });
    expect(state.order).toEqual(["gate", "gate", "payload"]);
  });

  it("keeps a drawer's nested single condition alongside its group, without changing other calls", async () => {
    const { studioListArguments } =
      await import("../../../../apps/admin/src/cms/web-studio-list-query");

    const title = { title: { equals: "News" } };
    const group = { or: [{ id: { equals: "a" } }] };

    const args = {
      collectionSlug: "pages",
      query: { limit: 10, where: { and: [{ ...title, ...group }] } },
    };

    const call = { name: "render-list", args };
    const expected = { and: [title, ...group.or] };
    expect(studioListArguments(call)).toEqual({
      ...call,
      args: { ...args, query: { limit: 10, where: expected } },
    });
    const other = { ...call, name: "form-state" };
    expect(studioListArguments(other)).toBe(other);
  });
});

describe("a link that the editor could not open on this website", () => {
  beforeEach(async () => {
    state.signedIn = true;

    const { webStudioTenantCookie } =
      await import("../../../../apps/admin/src/cms/web-studio-tenant-cookie");

    state.selection = (
      await webStudioTenantCookie({
        tenantId: SCOPE_B.tenantId,
        assignmentId: SCOPE_B.assignmentId,
        siteId: WEBSITE,
      })
    ).value;
  });

  async function visit(slug: string, notFound: string | string[]) {
    const result = await CatchAllPage({
      params: Promise.resolve({ segments: ["collections", slug] }),
      searchParams: Promise.resolve({ notFound }),
    });

    if (!isValidElement<Parameters<typeof WebStudioPageScope>[0]>(result)) {
      throw new Error("Expected a scoped response");
    }

    expect(result.type).toBe(WebStudioPageScope);
    expect(result.props.scope).toEqual(SCOPE_B);

    return await result.props.children;
  }

  it.each(["pages", "navigation", "forms"])(
    "offers an explicit switch for a %s link on another eligible website",
    async (slug) => {
      state.linked.mockReturnValue({
        docs: [
          {
            id: LINKED_DOC,
            site: SIBLING,
            tenant: SCOPE_B.tenantId,
            title: "Private title",
          },
        ],
      });

      const screen = await visit(slug, LINKED_DOC);
      expect(state.linked).toHaveBeenCalledOnce();
      expect(state.linked.mock.calls[0]?.[0]).toMatchObject({
        collection: slug,
        overrideAccess: false,
        limit: 1,
        depth: 0,
        draft: slug === "pages",
        user: {
          id: SCOPE_B.userId,
          assignmentId: SCOPE_B.assignmentId,
        },
        where: {
          and: [
            { id: { equals: LINKED_DOC }, site: { in: [SIBLING] } },
            { tenant: { equals: SCOPE_B.tenantId } },
          ],
        },
        select: { site: true, tenant: true },
      });

      expect(state.order).toEqual(["gate"]);
      expect(screen).toMatchObject({
        props: {
          website: { id: SIBLING, label: "other.example.org" },
          collection: slug,
          documentId: LINKED_DOC,
        },
      });
      expect(JSON.stringify(screen)).not.toContain("Private title");
    },
  );

  it.each(
    [
      [],
      [{ id: LINKED_DOC, site: SIBLING, tenant: "elsewhere" }],
      [{ id: LINKED_DOC, site: "inactive", tenant: SCOPE_B.tenantId }],
      [{ id: LINKED_DOC, site: WEBSITE, tenant: SCOPE_B.tenantId }],
      [{ id: "different", site: SIBLING, tenant: SCOPE_B.tenantId }],
    ].map((docs) => ({ docs })),
  )("keeps the normal missing-document answer for $docs", async ({ docs }) => {
    state.linked.mockReturnValue({ docs });

    expect(markup(await visit("pages", LINKED_DOC))).toContain("Payload view");
    expect(state.linked).toHaveBeenCalledOnce();
  });

  it.each([
    { slug: "pages", value: "create" },
    { slug: "navigation", value: [LINKED_DOC, LINKED_DOC] },
    { slug: "media", value: LINKED_DOC },
  ])(
    "does not seek another website for $slug with $value",
    async ({ slug, value }) => {
      await visit(slug, value);
      expect(state.linked).not.toHaveBeenCalled();
    },
  );
});

describe("the rows Payload's catch-all page asks for", () => {
  it.each<
    [string, string[], Record<string, string>, string[], Record<string, string>]
  >([
    [
      "a list, after the gate, from what the person saved",
      ["collections", "pages"],
      { sort: "title" },
      ["gate", "payload", "payload"],
      { limit: "100", sort: "title" },
    ],
    [
      "a list with its own number of rows",
      ["collections", "pages"],
      { limit: "25" },
      ["gate", "payload"],
      { limit: "25" },
    ],
    [
      "the versions of a page, without what was saved for the list",
      ["collections", "pages", LINKED_DOC, "versions"],
      { limit: "0" },
      ["gate", "payload"],
      { limit: "100" },
    ],
  ])("are bounded for %s", async (_label, segments, search, order, passed) => {
    state.signedIn = true;

    await CatchAllPage({
      params: Promise.resolve({ segments }),
      searchParams: Promise.resolve(search),
    });

    expect(state.order).toEqual(order);
    expect(state.searches).toEqual([passed]);
  });
});
