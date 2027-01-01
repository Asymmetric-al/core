// @vitest-environment jsdom

import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { NextRequest } from "next/server";
import {
  BasePayload,
  executeAuthStrategies,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "@asym/auth/web-studio";
import { cleanup, render, screen } from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const state = vi.hoisted(() => ({
  headers: new Headers(),
  rows: new Array<ReturnType<typeof row>>(),
  userId: "",
  userReads: 0,
  assignmentReads: 0,
  afterAdmission: new Array<ReturnType<typeof row>>(),
  findByID:
    vi.fn<
      (args: {
        user: { tenantId: string; assignmentId: string };
      }) => Promise<{ id: string; title: string; _status: string } | null>
    >(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Deliver the signed selection and verified name headers without document claims to the real preview strategy outside a Next request.
vi.mock("next/headers", () => ({
  headers: async () => state.headers,
  cookies: async () =>
    new NextRequest("https://admin.example.test", { headers: state.headers })
      .cookies,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The name-based preview calls connection before resolving its page parameters and has no Next render pass in jsdom.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: async () => undefined,
}));

const unexpected: unknown[] = [];

const WEBSITE = "00000000-0000-4000-8000-0000000000ee";

const OTHER = "00000000-0000-4000-8000-0000000000ff";
const DOCUMENT = "00000000-0000-4000-8000-000000000123";
let linkedTenant: string | undefined;

const payloadStore = {
  find: vi.fn(async ({ collection }: { collection: string }) => {
    if (collection === "site-presentations") {
      const docs = [{ id: WEBSITE, createdAt: "2026-01-01" }];

      if (linkedTenant) {
        docs.push({ id: OTHER, createdAt: "2026-01-02" });
      }

      return { docs };
    }

    return {
      docs:
        collection === "pages" && linkedTenant
          ? [{ id: DOCUMENT, site: OTHER, tenant: linkedTenant }]
          : [],
    };
  }),
  create: vi.fn(async (options: { data: object }) => ({
    id: 5,
    ...options.data,
  })),
  update: vi.fn(async (options: { id: unknown; data: object }) => ({
    id: options.id,
    ...options.data,
  })),
};

function installDraftStore() {
  vi.spyOn(BasePayload.prototype, "init").mockImplementation(
    async ({ config }) => {
      const payload = new BasePayload();
      payload.config = await config;

      const principal = payload.config.collections.find(
        ({ slug }) => slug === payload.config.admin.user,
      );

      assert.isDefined(principal);
      payload.authStrategies = principal.auth.strategies;

      return Object.assign(payload, payloadStore, { findByID: state.findByID });
    },
  );
}

const SECRET = "unit-test-preview-on-name-secret";
const DRAFT_PAGE = "9a444444-4444-4444-8444-444444444444";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const P = "00000000-0000-4000-8000-0000000000c1";
const Q = "00000000-0000-4000-8000-0000000000c2";
const R = "00000000-0000-4000-8000-0000000000c3";

function row(id: string, user: string, tenant: string, staffRole: string) {
  return {
    id,
    user_id: user,
    tenant_id: tenant,
    role: "staff",
    staff_role: staffRole,
    is_tenant_admin: false,
    updated_at: "2026-11-27T09:00:00.000000+00:00",
  };
}

const P_DEV = row("00000000-0000-4000-8000-000000000a01", P, TA, "development");
const P_FIN = row("00000000-0000-4000-8000-000000000a02", P, TA, "finance");

const Q_CARE = row(
  "00000000-0000-4000-8000-000000000a03",
  Q,
  TA,
  "member_care",
);

const R_DEV = row("00000000-0000-4000-8000-000000000b01", R, TB, "development");

async function signedInAs(
  userId: string,
  rows: ReturnType<typeof row>[],
  selected: ReturnType<typeof row>,
  siteId?: string,
) {
  state.userId = userId;
  state.rows = rows;
  state.afterAdmission = rows;
  state.userReads = 0;
  state.assignmentReads = 0;

  const cookie = await signWebStudioSelection(
    { tenantId: selected.tenant_id, assignmentId: selected.id, siteId },
    SECRET,
  );

  const session = Buffer.from(
    JSON.stringify({
      user: { id: userId, email: "staff@example.org" },
      access_token: "offline-user",
      refresh_token: "offline-refresh",
      expires_at: 4_102_444_800,
    }),
  ).toString("base64url");

  state.headers = new Headers({
    cookie: `sb=1; ${WEB_STUDIO_TENANT_COOKIE}=${cookie}; __Host-sb-example-auth-token=base64-${session}`,
    "x-forwarded-proto": "https",
    "x-asym-name-tenant": TA,
    "x-asym-name-generation": "7",
  });
}

beforeEach(() => {
  linkedTenant = undefined;
  installDraftStore();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("PAYLOAD_SECRET", SECRET);
  vi.stubEnv("E2E_AUTH_BYPASS", undefined);
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const { url, method, headers } = new Request(input, init);
        assert.equal(headers.get("authorization"), "Bearer offline-user");

        const operation = `${method} ${url}`;

        if (
          operation.startsWith(
            "GET https://example.supabase.co/rest/v1/site_release_heads?",
          )
        ) {
          const { searchParams } = new URL(url);
          assert.equal(searchParams.get("tenant_id"), `eq.${TA}`);
          assert.equal(searchParams.get("doc_kind"), "eq.page");
          assert.equal(searchParams.get("doc_id"), `in.(${DRAFT_PAGE})`);

          return Response.json([]);
        }

        switch (operation) {
          case "GET https://example.supabase.co/auth/v1/user": {
            state.userReads += 1;

            return Response.json({
              id: state.userId,
              email: "staff@example.org",
            });
          }

          case "POST https://example.supabase.co/rest/v1/rpc/web_studio_active_sites": {
            const sites = [{ id: WEBSITE, host: "alpha.example.org" }];

            if (linkedTenant) {
              sites.push({ id: OTHER, host: "other.example.org" });
            }

            return Response.json(sites);
          }

          case "POST https://example.supabase.co/rest/v1/rpc/current_user_assignments": {
            state.assignmentReads += 1;

            return Response.json(
              state.assignmentReads === 1 ? state.rows : state.afterAdmission,
            );
          }

          case "POST https://example.supabase.co/rest/v1/rpc/current_user_organizations": {
            return Response.json(
              state.rows.map(({ tenant_id }) => ({
                tenant_id,
                name: tenant_id === TA ? "Alpha Mission" : "Bravo Mission",
              })),
            );
          }

          default: {
            throw new Error(`Unexpected request: ${operation}`);
          }
        }
      } catch (error) {
        unexpected.push(error);
        throw error;
      }
    },
  );

  state.findByID.mockImplementation(
    async ({ user }: { user: { tenantId: string } }) =>
      user.tenantId === TA
        ? {
            id: DRAFT_PAGE,
            tenant: TA,
            title: "Draft of the year",
            site: WEBSITE,
            _status: "draft",
          }
        : null,
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  assert.deepEqual(unexpected.splice(0), []);
});

async function previewResponse(id: string) {
  vi.resetModules();

  const { default: PreviewPage } =
    await import("../../../../apps/admin/app/(payload)/web-studio/preview/[collection]/[id]/page");

  return await PreviewPage({
    params: Promise.resolve({ collection: "pages", id }),
  });
}

async function renderPreview() {
  return render(await previewResponse(DRAFT_PAGE));
}

describe("a preview on another website", () => {
  beforeEach(async () => {
    linkedTenant = TA;
    state.findByID.mockResolvedValue(null);
    await signedInAs(P, [P_DEV], P_DEV, WEBSITE);
  });

  it("offers the website switch and keeps the preview destination", async () => {
    await expect(previewResponse(DOCUMENT)).resolves.toMatchObject({
      props: {
        children: {
          props: {
            tenantId: TA,
            assignmentId: P_DEV.id,
            website: { id: OTHER, label: "other.example.org" },
            documentId: DOCUMENT,
            collection: "pages",
            preview: true,
          },
        },
      },
    });
  });

  it("keeps a document outside the organization indistinguishable from a missing one", async () => {
    linkedTenant = TB;
    await expect(previewResponse(DOCUMENT)).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
  });

  it.each(["preview", "collections"])(
    "redirects to the %s link within the website switch action",
    async (area) => {
      vi.resetModules();
      state.headers.set("next-action", "switch");

      const { openLinkedWebsite } =
        await import("../../../../apps/admin/app/(auth)/web-studio/organization/actions");

      const next = `/web-studio/${area}/pages/${DOCUMENT}`;
      const data = new FormData();
      data.set("tenant", TA);
      data.set("assignment", P_DEV.id);
      data.set("website", OTHER);
      data.set("next", next);

      const redirect = await openLinkedWebsite(data).catch(
        (error: unknown) => error,
      );

      assert(isRedirectError(redirect));
      expect(getURLFromRedirectError(redirect)).toBe(next);
    },
  );
});

function actedAs() {
  expect(state.userReads).toBe(2);
  expect(state.assignmentReads).toBe(2);
  const [call] = state.findByID.mock.calls;

  return call?.[0].user.assignmentId;
}

describe("on: a draft preview opens on the name's headers, which carry no claim (F2)", () => {
  it("renders the draft for Q, who has one row (base: sent to the login page)", async () => {
    await signedInAs(Q, [Q_CARE], Q_CARE);
    await renderPreview();
    expect(
      screen.getByRole("heading", { name: "Draft of the year" }),
    ).toBeTruthy();
    expect(actedAs()).toBe(Q_CARE.id);
  });

  it.each([
    ["development", P_DEV],
    ["finance", P_FIN],
  ] as const)(
    "renders the draft for P on the %s row the cookie selects (base: sent to the login page)",
    async (_label, selected) => {
      await signedInAs(P, [P_DEV, P_FIN], selected);
      await renderPreview();
      expect(
        screen.getByRole("heading", { name: "Draft of the year" }),
      ).toBeTruthy();
      expect(actedAs()).toBe(selected.id);
    },
  );

  it("gives a person of another organization nothing (guard)", async () => {
    await signedInAs(R, [R_DEV], R_DEV);
    await expect(renderPreview()).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
    expect(state.userReads).toBe(1);
    expect(state.assignmentReads).toBe(1);
    expect(state.findByID).not.toHaveBeenCalled();

    const { getPayloadClient } =
      await import("../../../../apps/admin/src/cms/get-payload");

    const auth = await executeAuthStrategies({
      headers: state.headers,
      payload: await getPayloadClient(),
    });

    expect(auth.user).toBeNull();
    expect(state.userReads).toBe(2);
    expect(state.assignmentReads).toBe(1);
    expect(state.findByID).not.toHaveBeenCalled();

    const revoked = row(
      "00000000-0000-4000-8000-000000000a04",
      R,
      TA,
      "development",
    );

    await signedInAs(R, [revoked, R_DEV], revoked);
    state.afterAdmission = [R_DEV];
    const redirect = await renderPreview().catch((error: unknown) => error);
    expect(state.userReads).toBe(2);
    expect(state.assignmentReads).toBe(2);
    expect(redirect).toBeInstanceOf(Error);
    expect(redirect).toHaveProperty(
      "digest",
      expect.stringMatching(/^NEXT_REDIRECT;replace;.*\/login\?next=/),
    );
    expect(state.findByID).not.toHaveBeenCalled();
  });
});
