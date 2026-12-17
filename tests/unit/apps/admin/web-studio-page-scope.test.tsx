// @vitest-environment node

import { BasePayload } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
import { WEB_STUDIO_SEGMENT } from "../../../../packages/auth/web-studio";
import { DocumentScopeProvider } from "../../../../packages/database/document-scope";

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

const SCOPE_B = {
  userId: "00000000-0000-4000-8000-0000000000c1",
  tenantId: "00000000-0000-0000-0000-000000000002",
  assignmentId: "00000000-0000-4000-8000-0000000000b1",
  addressPrefix: "",
  sessionSignal: null,
};

const state = vi.hoisted(() => ({
  signedIn: false,
  userReads: 0,
  order: new Array<string>(),
}));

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
    get: () => undefined,
    getAll: () =>
      state.signedIn
        ? [{ name: "__Host-sb-example-auth-token", value: session }]
        : [],
  }),
  headers: async () =>
    new Headers({
      "x-asym-pathname": "/web-studio/collections/pages/7",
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
    RootPage: async () => {
      state.order.push("payload");

      return <p>Payload view</p>;
    },
    generatePageMetadata: async () => ({}),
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
    getPayload: async ({ config }: Parameters<BasePayload["init"]>[0]) => {
      state.order.push("payload");
      const payload = new BasePayload();
      payload.config = await config;

      const principal = payload.config.collections.find(
        ({ slug }) => slug === payload.config.admin.user,
      );

      assert.isDefined(principal);
      payload.authStrategies = principal.auth.strategies;

      return Object.assign(payload, {
        find: async () => ({ docs: [{ id: SCOPE_B.userId, email: null }] }),
        findByID: async () => ({
          id: "7",
          _status: "draft",
          title: "Draft preview title",
          layout: [],
          content: null,
          summary: null,
        }),
      });
    },
  }),
);

const { default: CatchAllPage } =
  await import("../../../../apps/admin/app/(payload)/web-studio/[[...segments]]/page");

const { default: PreviewPage } =
  await import("../../../../apps/admin/app/(payload)/web-studio/preview/[collection]/[id]/page");

const unexpected: unknown[] = [];

beforeEach(() => {
  state.signedIn = false;
  state.order = [];
  state.userReads = 0;
  vi.stubEnv("E2E_AUTH_BYPASS", undefined);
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

        switch (operation) {
          case "GET https://example.supabase.co/auth/v1/user": {
            state.userReads += 1;

            if (state.userReads === 1) {
              state.order.push("gate");
            } else {
              assert.deepEqual(state.order, ["gate", "payload"]);
            }

            return Response.json({ id: SCOPE_B.userId });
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
        params: Promise.resolve({ segments: ["collections", "pages", "7"] }),
        searchParams: Promise.resolve({}),
      }),
    "/web-studio/collections/pages/7",
    "Payload view",
  ],
  [
    "the draft preview",
    () =>
      PreviewPage({
        params: Promise.resolve({ collection: "pages", id: "7" }),
      }),
    "/web-studio/preview/pages/7",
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
    expect(renderToStaticMarkup(element.props.children)).toContain(content);
  });
});
