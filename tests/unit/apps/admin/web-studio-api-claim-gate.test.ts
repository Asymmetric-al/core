import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "@asym/auth/web-studio";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { createWebStudioCallerResolver } from "../../../../apps/admin/src/cms/auth/supabase-strategy";
import {
  WEB_STUDIO_REFUSAL_HEADER,
  WEB_STUDIO_REFUSAL_MESSAGES,
} from "../../../../apps/admin/src/cms/auth/web-studio-refusal";
import type { WebStudioRefusal } from "../../../../apps/admin/src/cms/auth/web-studio-refusal";
import { claimedCallsOnly } from "../../../../apps/admin/src/cms/web-studio-api-route";

import { WEB_STUDIO_OPERATIONS } from "../../../../apps/admin/src/cms/web-studio-operations";

const routeHandlers = vi.hoisted(() => {
  const served = () => vi.fn(async () => new Response("served"));

  return {
    GET: served(),
    POST: served(),
    PATCH: served(),
    PUT: served(),
    DELETE: served(),
    OPTIONS: served(),
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Count dispatch to each Payload REST handler without starting Payload or connecting to its database during claim checks.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/next/dist/exports/routes.js",
  () => ({
    REST_GET: () => routeHandlers.GET,
    REST_POST: () => routeHandlers.POST,
    REST_PATCH: () => routeHandlers.PATCH,
    REST_PUT: () => routeHandlers.PUT,
    REST_DELETE: () => routeHandlers.DELETE,
    REST_OPTIONS: () => routeHandlers.OPTIONS,
  }),
);

const route =
  await import("../../../../apps/admin/app/(payload)/web-studio/api/[...slug]/route");

type Method = keyof typeof routeHandlers;

const SECRET = "unit-test-web-studio-claim-gate-secret";
const ORIGIN = "http://localhost:25411";
const USER = "00000000-0000-4000-8000-0000000000c1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";

const ROW = {
  id: "00000000-0000-4000-8000-000000000a01",
  user_id: USER,
  tenant_id: TA,
  role: "staff",
  staff_role: "development",
  is_tenant_admin: false,
  updated_at: "2026-11-27T09:00:00.000000+00:00",
};

type Endpoint = { method: Method; path: string };

const ROOT: readonly Endpoint[] = [
  { method: "GET", path: "/access" },
  { method: "GET", path: "/og" },
  ...WEB_STUDIO_OPERATIONS.filter((entry) =>
    entry.path.startsWith("/web-studio/"),
  ),
];

const COLLECTION: readonly Endpoint[] = [
  { method: "POST", path: "/:id/duplicate" },
  { method: "GET", path: "/count" },
  { method: "POST", path: "/" },
  { method: "DELETE", path: "/" },
  { method: "DELETE", path: "/:id" },
  { method: "POST", path: "/access/:id?" },
  { method: "POST", path: "/validate" },
  { method: "POST", path: "/:id/validate" },
  { method: "GET", path: "/versions" },
  { method: "GET", path: "/" },
  { method: "GET", path: "/:id" },
  { method: "GET", path: "/versions/:id" },
  { method: "POST", path: "/versions/:id" },
  { method: "POST", path: "/:id/rename" },
  { method: "PATCH", path: "/" },
  { method: "PATCH", path: "/:id" },
];

const AUTH_COLLECTION: readonly Endpoint[] = [
  { method: "POST", path: "/:id/api-key/reveal" },
  { method: "POST", path: "/forgot-password" },
  { method: "GET", path: "/init" },
  { method: "POST", path: "/login" },
  { method: "POST", path: "/logout" },
  { method: "GET", path: "/me" },
  { method: "POST", path: "/refresh-token" },
  { method: "POST", path: "/first-register" },
  { method: "POST", path: "/reset-password" },
  { method: "POST", path: "/unlock" },
  { method: "POST", path: "/verify/:id" },
];

const PREFERENCES: readonly Endpoint[] = [
  { method: "GET", path: "/:key" },
  { method: "DELETE", path: "/:key" },
  { method: "POST", path: "/:key" },
];

const payloadRoot = realpathSync(
  path.join(process.cwd(), "apps/admin/node_modules/payload"),
);

function payloadEndpoints(file: string): string[] {
  const text = readFileSync(path.join(payloadRoot, "dist", file), "utf-8");

  return [...text.matchAll(/method: '([a-z]+)',\s+path: '([^']+)'/g)].map(
    ([, method, pathname]) => {
      assert.isDefined(method);
      assert.isDefined(pathname);

      return `${method.toUpperCase()} ${pathname}`;
    },
  );
}

const named = (endpoints: readonly Endpoint[]) =>
  endpoints.map(({ method, path: pathname }) => `${method} ${pathname}`);

describe("the endpoints under Web Studio's REST route, derived from the pinned Payload and Core's config", () => {
  it("are the pinned Payload's own lists", () => {
    const pinned = z
      .object({ version: z.string() })
      .parse(
        JSON.parse(
          readFileSync(path.join(payloadRoot, "package.json"), "utf-8"),
        ),
      );

    expect(pinned.version).toBe("4.0.0-beta.9");
    expect(
      payloadEndpoints("collections/endpoints/index.js").toSorted(),
    ).toEqual(named(COLLECTION).toSorted());
    expect(payloadEndpoints("auth/endpoints/index.js").toSorted()).toEqual(
      [...named(AUTH_COLLECTION), "GET /access"].toSorted(),
    );
    expect(payloadEndpoints("preferences/config.js").toSorted()).toEqual(
      named(PREFERENCES).toSorted(),
    );
  });

  it("include Core's custom endpoints (create from template, media register/remove/answers, publish/publish result/withdraw/heads/page branch/page order/page publication, old addresses, address targets, repairs, sites, menu placements, folders read/command, page and menu history and who is editing), and no upload, orderable or global endpoint", () => {
    const config = readFileSync(
      path.join(process.cwd(), "apps/admin/payload.config.ts"),
      "utf-8",
    );

    expect(config).toMatch(
      /endpoints: \[\s*webStudioCreateFromTemplateEndpoint,\s*webStudioMediaRegisterEndpoint,\s*webStudioMediaRemoveEndpoint,\s*pictureEndpoint,\s*webStudioPublishEndpoint,\s*webStudioPublishResultEndpoint,\s*webStudioWithdrawEndpoint,\s*webStudioAddressesEndpoint,\s*webStudioAddressTargetsEndpoint,\s*webStudioRepairEndpoint,\s*webStudioHeadsEndpoint,\s*webStudioPageBranchEndpoint,\s*webStudioPrepareBranchEndpoint,\s*webStudioPageOrderEndpoint,\s*webStudioPagePublicationEndpoint,\s*webStudioSitesEndpoint,\s*webStudioMenuPlacementsEndpoint,\s*webStudioFoldersReadEndpoint,\s*webStudioFoldersCommandEndpoint,\s*pageHistoryEndpoint,\s*menuHistoryEndpoint,\s*webStudioEditingReadEndpoint,\s*webStudioTakeoverEndpoint,\s*\]/,
    );

    const media = readFileSync(
      path.join(process.cwd(), "apps/admin/src/cms/media-endpoints.ts"),
      "utf-8",
    );

    expect(media).toContain('path: "/web-studio/media/register"');
    expect(media).toContain('path: "/web-studio/media/remove"');

    const answers = readFileSync(
      path.join(process.cwd(), "apps/admin/src/cms/picture-endpoint.ts"),
      "utf-8",
    );

    expect(answers).toContain('path: "/web-studio/media/answers"');

    const publish = readFileSync(
      path.join(process.cwd(), "apps/admin/src/cms/publish-endpoints.ts"),
      "utf-8",
    );

    expect(publish).toContain('path: "/web-studio/publish"');
    expect(publish).toContain('path: "/web-studio/publish-result"');
    expect(publish).toContain('path: "/web-studio/withdraw"');
    expect(publish).toContain('path: "/web-studio/heads"');
    expect(publish).toContain('path: "/web-studio/page-branch"');
    expect(publish).toContain('path: "/web-studio/prepare-branch"');
    expect(publish).toContain('path: "/web-studio/page-publication"');

    const pageOrder = readFileSync(
      path.join(process.cwd(), "apps/admin/src/cms/page-order-endpoint.ts"),
      "utf-8",
    );

    expect(pageOrder).toContain('path: "/web-studio/page-order"');

    const addresses = readFileSync(
      path.join(process.cwd(), "apps/admin/src/cms/address-endpoints.ts"),
      "utf-8",
    );

    expect(addresses).toContain('path: "/web-studio/old-addresses"');
    expect(addresses).toContain('path: "/web-studio/address-targets"');
    expect(addresses).toContain('path: "/web-studio/repair-address"');

    const sites = readFileSync(
      path.join(process.cwd(), "apps/admin/src/cms/sites-endpoint.ts"),
      "utf-8",
    );

    expect(sites).toContain('path: "/web-studio/sites"');

    const menus = readFileSync(
      path.join(
        process.cwd(),
        "apps/admin/src/cms/menu-placements-endpoint.ts",
      ),
      "utf-8",
    );

    expect(menus).toContain('path: "/web-studio/menu-placements"');

    const folders = readFileSync(
      path.join(process.cwd(), "apps/admin/src/cms/folders/endpoints.ts"),
      "utf-8",
    );

    expect(folders).toContain('path: "/web-studio/folders"');

    const history = readFileSync(
      path.join(process.cwd(), "apps/admin/src/cms/page-history-endpoint.ts"),
      "utf-8",
    );

    expect(history).toContain('path: "/web-studio/page-history"');
    expect(history).toContain('path: "/web-studio/menu-history"');

    const calls = readFileSync(
      path.join(process.cwd(), "apps/admin/src/cms/editor-calls.ts"),
      "utf-8",
    );

    expect(calls).toContain('EDITING_PATH = "/web-studio/editing"');
    expect(config).not.toMatch(/\bglobals:/);

    const collections = readFileSync(
      path.join(process.cwd(), "apps/admin/src/cms/collections/media.ts"),
      "utf-8",
    );

    expect(collections).not.toMatch(/\bupload:/);

    const template = readFileSync(
      path.join(
        process.cwd(),
        "apps/admin/src/cms/create-from-template-endpoint.ts",
      ),
      "utf-8",
    );

    expect(template).toContain('path: "/web-studio/create-from-template"');
  });
});

function concrete(pathname: string): string {
  return pathname
    .replace(":id?", "7")
    .replace(":id", "7")
    .replace(":key", "nav");
}

const REQUESTS: readonly (readonly [
  label: string,
  method: Method,
  url: string,
])[] = [
  ...ROOT.map(
    ({ method, path: pathname }) =>
      [`root ${method} ${pathname}`, method, pathname] as const,
  ),
  ...COLLECTION.flatMap(({ method, path: pathname }) =>
    ["pages", "media"].map(
      (slug) =>
        [
          `${slug} ${method} ${pathname}`,
          method,
          `/${slug}${concrete(pathname)}`.replace(/\/$/, ""),
        ] as const,
    ),
  ),
  ...AUTH_COLLECTION.map(
    ({ method, path: pathname }) =>
      [
        `principal-links ${method} ${pathname}`,
        method,
        `/principal-links${concrete(pathname)}`,
      ] as const,
  ),
  ...PREFERENCES.map(
    ({ method, path: pathname }) =>
      [
        `payload-preferences ${method} ${pathname}`,
        method,
        `/payload-preferences${concrete(pathname)}`,
      ] as const,
  ),
  ["OPTIONS on a collection", "OPTIONS", "/pages"],
  ["OPTIONS on the root", "OPTIONS", "/access"],
];

let cookie: string;
let signedIn: boolean;

const session = JSON.stringify({
  access_token: "studio-access",
  refresh_token: "studio-refresh",
  expires_at: 4_102_444_800,
  user: { id: USER, email: "staff@example.org" },
});

const unexpected: string[] = [];

function provideSession() {
  unexpected.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      unexpected.push(input instanceof Request ? input.url : input.toString());
      const request = new Request(input, init);
      const operation = `${request.method} ${request.url}`;

      if (request.headers.get("authorization") === "Bearer studio-access") {
        if (operation === "GET https://example.supabase.co/auth/v1/user") {
          unexpected.pop();

          return signInDown
            ? new Response("upstream is down", { status: 503 })
            : Response.json({ id: USER, email: "staff@example.org" });
        }

        if (
          operation ===
          "POST https://example.supabase.co/rest/v1/rpc/current_user_assignments"
        ) {
          unexpected.pop();

          return readFails
            ? Response.json(
                { code: "57014", message: "statement timeout" },
                { status: 500 },
              )
            : Response.json([ROW]);
        }
      }

      throw new Error(operation);
    },
  );
}

let readFails = false;
let signInDown = false;

beforeEach(async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("PAYLOAD_SECRET", SECRET);
  vi.stubEnv("E2E_AUTH_BYPASS", undefined);
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  signedIn = true;
  provideSession();
  readFails = false;
  signInDown = false;

  for (const handler of Object.values(routeHandlers)) {
    handler.mockClear();
  }

  cookie = `${WEB_STUDIO_TENANT_COOKIE}=${await signWebStudioSelection({ tenantId: TA, assignmentId: ROW.id }, SECRET)}`;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.join(", ")}`);
  }
});

const RIGHT = {
  "x-asym-tenant": TA,
  "x-asym-assignment": ROW.id,
  "x-asym-scope-generation": "7",
};

function requestFor(
  method: Method,
  url: string,
  extra: Record<string, string>,
) {
  return new Request(`${ORIGIN}/admin/web-studio/api${url}`, {
    method,
    headers: new Headers({
      cookie: signedIn
        ? `sb=1; sb-example-auth-token=${session}; ${cookie}`
        : `sb=1; ${cookie}`,
      origin: ORIGIN,
      "x-asym-name-tenant": TA,
      "x-asym-name-generation": "7",
      ...extra,
    }),
  });
}

function gated() {
  const handler = vi.fn(async () => new Response("served"));

  return {
    handler,
    gate: claimedCallsOnly(handler, createWebStudioCallerResolver()),
  };
}

async function expectRefusal(
  response: Response,
  refusal: WebStudioRefusal,
  status: number,
  label: string,
) {
  expect(response.status, label).toBe(status);
  expect(response.headers.get(WEB_STUDIO_REFUSAL_HEADER), label).toBe(refusal);
  expect(response.headers.get("cache-control"), label).toBe("no-store");

  const body = z
    .object({ errors: z.array(z.object({ message: z.string() })) })
    .parse(await response.json());

  const error1 = body.errors[0];
  assert.isDefined(error1);
  expect(error1.message, label).toBe(WEB_STUDIO_REFUSAL_MESSAGES[refusal]);
}

describe("on: no Web Studio REST handler runs for a call the claim check refuses (invariant 8)", () => {
  it.each(REQUESTS)(
    "%s with no claims is refused scope_mismatch and its handler never runs",
    async (label, method, url) => {
      const { handler, gate } = gated();
      await expectRefusal(
        await gate(requestFor(method, url, {}), {}),
        "scope_mismatch",
        409,
        label,
      );
      expect(handler, label).not.toHaveBeenCalled();
    },
  );

  it.each(REQUESTS)(
    "%s with a stale generation is refused scope_mismatch and its handler never runs",
    async (label, method, url) => {
      const { handler, gate } = gated();
      await expectRefusal(
        await gate(
          requestFor(method, url, { ...RIGHT, "x-asym-scope-generation": "6" }),
          {},
        ),
        "scope_mismatch",
        409,
        label,
      );
      expect(handler, label).not.toHaveBeenCalled();
    },
  );

  it.each(REQUESTS)(
    "%s naming another organization is refused scope_mismatch and its handler never runs",
    async (label, method, url) => {
      const { handler, gate } = gated();
      await expectRefusal(
        await gate(
          requestFor(method, url, { ...RIGHT, "x-asym-tenant": TB }),
          {},
        ),
        "scope_mismatch",
        409,
        label,
      );
      expect(handler, label).not.toHaveBeenCalled();
    },
  );

  it("refuses a call with no session no_session and runs no handler", async () => {
    signedIn = false;
    const { handler, gate } = gated();
    await expectRefusal(
      await gate(requestFor("GET", "/pages", RIGHT), {}),
      "no_session",
      401,
      "GET /pages",
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(["GET", "POST", "OPTIONS"] as const)(
    "answers a %s whose membership read failed 503 no-store with no refusal header, and runs no handler (#2858 item 1; base: 403 no_selection, as if the person had to choose again)",
    async (method) => {
      readFails = true;
      const { handler, gate } = gated();
      const response = await gate(requestFor(method, "/pages", RIGHT), {});
      expect(response.status).toBe(503);
      expect(response.headers.get(WEB_STUDIO_REFUSAL_HEADER)).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it.each(["GET", "POST", "OPTIONS"] as const)(
    "answers a %s while the sign-in service is down 503 no-store with no refusal header, and runs no handler (AL-1351; base: 401 no_session, as if the person had to sign in again)",
    async (method) => {
      signInDown = true;
      const { handler, gate } = gated();
      const response = await gate(requestFor(method, "/pages", RIGHT), {});
      expect(response.status).toBe(503);
      expect(response.headers.get(WEB_STUDIO_REFUSAL_HEADER)).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it("refuses a call with no name no_selection and runs no handler", async () => {
    const { handler, gate } = gated();
    const request = requestFor("GET", "/pages", RIGHT);
    request.headers.delete("x-asym-name-tenant");
    request.headers.delete("x-asym-name-generation");
    await expectRefusal(
      await gate(request, {}),
      "no_selection",
      403,
      "GET /pages",
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(REQUESTS)(
    "serves %s carrying the name's generation and the cookie's row (guard)",
    async (label, method, url) => {
      const { handler, gate } = gated();
      const response = await gate(requestFor(method, url, RIGHT), {});
      await expect(response.text(), label).resolves.toBe("served");
      expect(handler, label).toHaveBeenCalledOnce();
    },
  );

  it("passes every call to the handler with the switch off (guard)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);

    for (const [label, method, url] of REQUESTS) {
      const { handler, gate } = gated();

      const response = await gate(
        new Request(`${ORIGIN}/admin/web-studio/api${url}`, { method }),
        {},
      );

      await expect(response.text(), label).resolves.toBe("served");
      expect(handler, label).toHaveBeenCalledOnce();
    }
  });
});

async function expectAbsent(response: Response) {
  expect(response.status).toBe(404);
  expect(response.headers.get("cache-control")).toBe("no-store");
  await expect(response.json()).resolves.toEqual({
    message: "Route not found",
  });

  for (const handler of Object.values(routeHandlers)) {
    expect(handler).not.toHaveBeenCalled();
  }
}

describe("Web Studio's REST route gates every export", () => {
  const METHODS: readonly Method[] = [
    "GET",
    "POST",
    "PATCH",
    "PUT",
    "DELETE",
    "OPTIONS",
  ];

  it.each(METHODS)(
    "on: %s with no session is refused no_session and Payload's handler never runs (base: it ran)",
    async (method) => {
      const response = await route[method](
        new Request(`${ORIGIN}/admin/web-studio/api/access`, {
          method,
          headers: {
            origin: ORIGIN,
            "x-asym-name-tenant": TA,
            "x-asym-name-generation": "7",
          },
        }),
        { params: Promise.resolve({ slug: ["access"] }) },
      );

      await expectRefusal(response, "no_session", 401, method);

      for (const [name, handler] of Object.entries(routeHandlers)) {
        expect(
          handler,
          `${method}: Payload's ${name} handler`,
        ).not.toHaveBeenCalled();
      }
    },
  );

  it.each(METHODS)(
    "off: %s to the provider access endpoint is still unavailable",
    async (method) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);

      const response = await route[method](
        new Request(`${ORIGIN}/admin/web-studio/api/access`, {
          method,
          headers: { origin: ORIGIN },
        }),
        { params: Promise.resolve({ slug: ["access"] }) },
      );

      expect(response.status).toBe(404);
      await expectAbsent(response);
    },
  );
});

describe("API operations offered in Web Studio", () => {
  it.each(WEB_STUDIO_OPERATIONS)(
    "allows $method $path after checking the editor",
    async ({ method, path: address }) => {
      const concreteAddress = address
        .replace(":id", USER)
        .replace(":key", "collection-pages");

      const result = await route[method](
        requestFor(method, concreteAddress, RIGHT),
        {
          params: Promise.resolve({
            slug: concreteAddress.slice(1).split("/"),
          }),
        },
      );

      await expect(result.text()).resolves.toBe("served");
      expect(routeHandlers[method]).toHaveBeenCalledOnce();
    },
  );

  it.each([
    "/pages//",
    "/pages/",
    "/pages/%2f",
    "/pages/%2Fversions",
    "/%70ages",
    "/Pages",
    "/pages/../pages",
    "/pages/..",
    "/pages/:id",
    "/pages/versions/anything",
    "/payload-preferences/..",
    "/payload-preferences/a%2Fb",
    "/pages/count",
    "/principal-links/login",
    "/principal-links",
    "/payload-kv",
    "/graphql",
    "/og",
    "/unknown",
  ])(
    "refuses %s identically with or without a session, before dispatch",
    async (pathname) => {
      const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

      try {
        for (const sessionPresent of [false, true]) {
          vi.stubEnv("CORE_SERVE_UNDER_PATHS", sessionPresent ? "1" : "0");
          signedIn = sessionPresent;

          const result = await route.GET(
            requestFor("GET", `${pathname}?person=someone`, RIGHT),
            {
              params: Promise.resolve({ slug: pathname.slice(1).split("/") }),
            },
          );

          await expectAbsent(result);
        }

        expect(warn.mock.calls).toEqual([
          ["[web-studio] refused GET other 404"],
          ["[web-studio] refused GET other 404"],
        ]);
      } finally {
        warn.mockRestore();
      }
    },
  );

  it.each(["HEAD", "OPTIONS"] as const)(
    "does not infer %s from a listed read",
    async (method) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");

      expect.assertions(9);
      await expectAbsent(
        await route[method](
          new Request(`${ORIGIN}/web-studio/api/pages`, { method }),
          { params: Promise.resolve({ slug: ["pages"] }) },
        ),
      );
    },
  );

  it("requires the provider dispatch segments to agree with the URL", async () => {
    expect.assertions(9);
    await expectAbsent(
      await route.GET(requestFor("GET", "/pages", RIGHT), {
        params: Promise.resolve({ slug: ["principal-links"] }),
      }),
    );
  });

  it.each(["X-Payload-HTTP-Method-Override", "X-HTTP-Method-Override"])(
    "checks the read that Payload dispatches for %s",
    async (header) => {
      const headers = { ...RIGHT, [header]: "GET" };

      await expectAbsent(
        await route.POST(requestFor("POST", "/web-studio/publish", headers), {
          params: Promise.resolve({ slug: ["web-studio", "publish"] }),
        }),
      );

      const result = await route.POST(requestFor("POST", "/pages", headers), {
        params: Promise.resolve({ slug: ["pages"] }),
      });

      await expect(result.text()).resolves.toBe("served");
      expect(routeHandlers.POST).toHaveBeenCalledOnce();
    },
  );
});
